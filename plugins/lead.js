import { classify, choose } from "../core/routing.mjs"
import { readFile } from "node:fs/promises"
import { intent } from "./neon-requests/intent.js"
import { connected, defaults, readRoster } from "./neon-requests/roster.js"

const effort = ["low", "medium", "high", "xhigh"]
const modeKey = id => "auto:" + id
const feedbackKey = (session, task) => "rating:" +
  (session.projectID && session.projectID !== "global" ? session.projectID : session.id) + ":" + task
const busy = session => (session.time?.busy ?? 0) > (session.time?.idle ?? 0)
async function running(ctx, session) {
  if (busy(session)) return true
  let cursor
  do {
    const page = await ctx.session.list(cursor ? { cursor } : { parentID: session.id })
    if (page.data.some(busy)) return true
    cursor = page.cursor?.next
  } while (cursor)
  return false
}
const same = (a, b) => a?.id === b?.id && a?.providerID === b?.providerID && a?.variant === b?.variant

function words(text) {
  return text.toLowerCase().replace(/[.,!?:;…。，！？]/gu, " ").trim()
    .replace(/\s+/g, " ").replace(/\bg p t\b/g, "gpt").replace(/\b(?:extra|x) high\b/g, "xhigh").split(" ")
}

// Old sessions stored just the names. New ones pin each provider and model as well.
function inPool(name, route, pool) {
  if (!pool) return true
  const saved = Array.isArray(pool) ? pool.includes(name) && defaults[name] : pool[name]
  return saved?.providerID === route.providerID && saved.id === route.id
}

async function eligible(ctx, variant, automatic, pool, explicit = false) {
  const routes = Object.entries(readRoster()).filter(([name, route]) =>
    (!automatic || route.auto) && inPool(name, route, pool))
  const providers = [...new Set(routes.map(([, entry]) => entry.providerID))]
  const integrations = await Promise.all(providers.map(async integrationID => {
    const info = (await ctx.integration.get({ integrationID }).catch(() => null))?.data
    if (info) return { ...info, id: integrationID }
  }))
  const models = connected((await ctx.model.list()).data, integrations)
  const choices = new Map()
  for (const [name, { providerID, id }] of routes) {
    const model = models.find(m => m.providerID === providerID && m.id === id)
    if (!model || automatic && (await ctx.storage.get("until:" + providerID)) > Date.now()) continue
    const supported = model.variants?.some(v => v.id === variant)
    if (explicit && !supported) continue
    choices.set(name, { providerID, id, ...(supported && { variant }) })
  }
  return choices
}

async function decide(ctx, session, state, text) {
  // Only score the user's part of an expanded command.
  const match = /^User task for \/(arena|swarm|council|audit|research|delegate) follows\.[^\n]*\n/m.exec(text)
  const command = match?.[1]
  const task = (match ? text.slice(match.index + match[0].length) : text).trim()
  const { category, follow, variant } = classify(task, state.last, command)
  const choices = await eligible(ctx, state.effort || variant, true, state.pool, !!state.effort)
  const ratings = await ctx.storage.get(feedbackKey(session, category)) ?? {}
  const result = choose({ category, follow }, choices.keys(), ratings)
  if (!result) throw new Error("No eligible Auto lead. Check /leads and /lead status.")
  const { name, reason } = result
  return { name, category, reason, variant: choices.get(name).variant, model: choices.get(name) }
}

const notice = (ctx, sessionID, description) => ctx.session.synthetic({
  sessionID, description, text: "Local routing controls used. No action required.", resume: false,
})

async function command(ctx, { sessionID, prompt }) {
  const [name, value, extra] = words(prompt.text)
  const session = await ctx.session.get({ sessionID })
  if (session.parentID || await running(ctx, session)) throw new Error("Use /lead between tasks in the main session.")
  const key = modeKey(sessionID)
  const state = await ctx.storage.get(key)
  if (extra) throw new Error("Submit the lead command separately from your task.")
  if (!value && (name === "status" || !name)) {
    const last = state?.last
    const active = state && same(state.model, session.model)
    const detail = last ? [last.category, last.name, last.variant || "default", last.reason].join(" · ") : "ready"
    const status = active ? "Auto · " + detail : "Manual"
    const available = active ? await eligible(ctx, state.effort || "medium", true, state.pool, !!state.effort) : null
    const pool = available ? " · eligible " + ([...available.keys()].join(", ") || "none") : ""
    return void await notice(ctx, sessionID, status + " · current " + (session.model ? session.model.providerID + "/" + session.model.id : "default") + pool)
  }
  if (!value && name === "off") {
    await ctx.storage.remove(key)
    return void await notice(ctx, sessionID, "Auto off · keeping the selected model")
  }
  if (!value && ["good", "bad", "reset"].includes(name)) {
    const last = state?.last
    if (!last || !same(last.model, session.model)) throw new Error("Run a task with /lead auto first.")
    const target = feedbackKey(session, last.category)
    if (name === "reset") {
      await ctx.storage.remove(target)
    } else {
      if (session.outcome !== "succeeded") throw new Error("Only completed answers can be rated.")
      if (last.rated) throw new Error("Already rated this task.")
      const ratings = await ctx.storage.get(target) ?? {}
      const score = (ratings[last.name] ?? 0) + (name === "good" ? 1 : -1)
      ratings[last.name] = Math.max(-3, Math.min(3, score))
      last.rated = true
      await ctx.storage.set(key, state)
      await ctx.storage.set(target, ratings)
    }
    return void await notice(ctx, sessionID, [last.category, last.name, name, "saved locally"].join(" · "))
  }
  if ((!Object.hasOwn(readRoster(), name) && name !== "auto") || (value && !effort.includes(value))) {
    throw new Error("Open /leads for leads. Use /lead <name> [low|medium|high|xhigh] or /lead status.")
  }
  const auto = name === "auto"
  const choices = await eligible(ctx, value || "medium", auto, undefined, !!value)
  const model = auto ? choices.values().next().value : choices.get(name)
  if (!model) throw new Error("No matching connected lead. Check /leads, sign-in and effort level.")
  await ctx.session.switchModel({ sessionID, model })
  if (!auto) return ctx.storage.remove(key)
  await ctx.storage.set(key, { model, pool: Object.fromEntries(choices), effort: value || null, revision: Date.now() })
  await notice(ctx, sessionID, "Auto on · leads can see history · " + [...choices.keys()].join(", ") + " · /lead off to stop")
}

// Expand the same installed instructions as the slash commands, in this turn.
// Calling session.command here would submit a second prompt.
async function workflow(name, task) {
  const agent = name === "swarm" ? "neon-build" : "neon-panel"
  const markdown = await readFile(new URL("../commands/" + name + ".md", import.meta.url), "utf8")
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(markdown)
  if (!match || !match[1].split(/\r?\n/).includes("agent: " + agent) || !match[2].includes("$ARGUMENTS")) {
    throw new Error("Check the installed /" + name + " template.")
  }
  return { agent, text: match[2].trim().replace("$ARGUMENTS", () => task) }
}

export default {
  id: "opencode-neon.lead",
  async setup(ctx) {
    await ctx.command.transform(editor => editor.add({
      name: "lead", description: "Auto or manual · auto, <name>, status, good, bad, reset, off",
      execute: input => command(ctx, input),
    }))
    await ctx.session.hook("prompt", async ({ sessionID, prompt, delivery }) => {
      const key = modeKey(sessionID)
      if (delivery === "queue") return
      const request = intent(prompt.text || "")
      let state = await ctx.storage.get(key)
      if (!state && !request) return
      let session = await ctx.session.get({ sessionID })
      if (session.parentID || await running(ctx, session)) return
      if (request) {
        const action = request.workflow && await workflow(request.workflow, request.task)
        if (request.lead) {
          await command(ctx, { sessionID, prompt: { text: request.lead } })
          if (request.task === undefined) {
            // Clients without the terminal shortcut still submit one normal turn.
            prompt.text = "The lead setting is now " + request.lead + ". Acknowledge briefly without tools."
            return
          }
          session = await ctx.session.get({ sessionID })
          state = await ctx.storage.get(key)
        }
        if (action && session.agent !== action.agent) await ctx.session.switchAgent({ sessionID, agent: action.agent })
        prompt.text = action ? action.text : request.task
      }
      if (!state) return
      // A new explicit /models selection takes precedence over Auto.
      if (!same(session.model, state.model)) return ctx.storage.remove(key)
      const last = await decide(ctx, session, state, prompt.text || "")
      // Respect a manual change made while the catalog was loading.
      const current = await ctx.session.get({ sessionID })
      if (busy(current) || !same(current.model, state.model)) return
      if ((await ctx.storage.get(key))?.revision !== state.revision) return
      if (!same(last.model, session.model)) await ctx.session.switchModel({ sessionID, model: last.model })
      await ctx.storage.set(key, { ...state, model: last.model, last, revision: Date.now() })
    })
    await ctx.session.hook("retry", async ({ sessionID, model, error }) => {
      if (![402, 429].includes(error.status) || !await ctx.storage.get(modeKey(sessionID))) return
      const fallback = error.status === 402 ? 3600000 : 60000
      const wait = Math.min(86400000, Math.max(1000, error.retryAfterMs || fallback))
      const key = "until:" + model.providerID
      await ctx.storage.set(key, Math.max(await ctx.storage.get(key) || 0, Date.now() + wait))
    })
  },
}
