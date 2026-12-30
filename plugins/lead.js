import { readFile } from "node:fs/promises"
import { intent } from "./neon-requests/intent.js"

// This plugin selects a real OpenCode session model. No proxy, tokens or external routing service.
const leads = new Map([
  ["neon", ["google-ai-plan", "gemini-4-neon", "oauth"]],
  ["gpt", ["openai", "gpt-6.3-astra", "oauth"]],
  ["claude", ["claude-agent", "opus", "external"]],
  ["grok", ["xai", "grok-4.7", "oauth"]],
])
const order = {
  plan: ["neon", "gpt", "claude", "grok"],
  code: ["gpt", "neon", "claude", "grok"],
  review: ["gpt", "claude", "neon", "grok"],
  design: ["claude", "neon", "gpt", "grok"],
  research: ["grok", "neon", "gpt", "claude"],
}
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

// Order is intentional. A database schema is a code task, even if the brief says "design".
const rules = [
  ["research", /\b(research|benchmark|find sources|look up|search the web|latest releases?)\b/i],
  ["review", /\b(review|audit|regression|code quality|inspect the diff)\b/i],
  ["code", /\b(database|schema|sql|index(?:es)?|migration|postgres(?:ql)?|backend|api endpoint)\b/i],
  ["design", /\b(ui|ux|css|layout|interface design|landing page|visual design|typography|wireframe|copywriting|rewrite the copy)\b/i],
  ["plan", /\b(architect(?:ure)?|plan|trade[- ]?offs?|prioritize|strategy)\b/i],
  ["code", /\b(implement|fix|debug|refactor|test|patch|compile|function|build)\b/i],
]
function classify(text, previous) {
  // Only score the user's part of an expanded command.
  const match = /^User task for \/(arena|swarm|council|audit|research|delegate) follows\.[^\n]*\n/m.exec(text)
  const command = match?.[1]
  const task = (match ? text.slice(match.index + match[0].length) : text).trim()
  if (!command && previous && /^(?:yes|no|ok(?:ay)?|continue|go ahead|do (?:it|that)|keep going|try again|why)[.!?\s]*$/i.test(task)) {
    return { category: previous.category, follow: previous.name, variant: previous.variant }
  }
  const fixed = { audit: "review", research: "research", council: "plan", arena: "plan" }[command]
  const category = fixed || rules.find(([, pattern]) => pattern.test(task))?.[0] || (command === "swarm" ? "code" : "plan")
  const hard = command === "audit" || command === "swarm" || task.length > 900 ||
    /\b(complex|multi[- ]file|production|critical|concurrency|distributed)\b/i.test(task)
  return { category, variant: hard ? "xhigh" : "medium" }
}

// An OAuth or external sign-in is observable. Account balances and overage settings are not.
async function eligible(ctx, variant, automatic, pool = [...leads.keys()]) {
  const { data } = await ctx.model.list()
  const choices = new Map()
  for (const [name, [providerID, id, method]] of leads) {
    if (!pool.includes(name)) continue
    const entry = data.find(m => m.enabled && m.providerID === providerID && m.id === id)
    if (!entry?.variants?.some(v => v.id === variant)) continue
    if (entry.settings?.apiKey || entry.settings?.authToken || entry.headers?.Authorization || entry.headers?.authorization) continue
    if (automatic && (await ctx.storage.get("until:" + providerID)) > Date.now()) continue
    const info = (await ctx.integration.get({ integrationID: providerID }).catch(() => null))?.data
    const auth = info?.connections?.[0]
    if (info?.experimental?.status || auth?.status?.status === "needs_auth") continue
    if (auth?.type === "credential" && auth.method === method) choices.set(name, { providerID, id, variant })
  }
  return choices
}

async function decide(ctx, session, state, text) {
  const { category, follow, variant } = classify(text, state.last)
  const choices = await eligible(ctx, state.effort || variant, true, state.pool)
  const ratings = await ctx.storage.get(feedbackKey(session, category)) ?? {}
  const score = name => 2 * (ratings[name] ?? 0) - order[category].indexOf(name)
  const candidates = order[category].filter(n => choices.has(n)).sort((a, b) => score(b) - score(a))
  const name = choices.has(follow) ? follow : candidates[0]
  if (!name) throw new Error("No eligible Auto lead. Check /models and /lead status.")
  let reason = "task"
  if (!choices.has(order[category][0])) reason = "availability"
  if (name !== order[category].find(n => choices.has(n))) reason = "feedback"
  if (name === follow) reason = "follow-up"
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
    const detail = last ? [last.category, last.name, last.variant, last.reason].join(" · ") : "ready"
    const status = active ? "Auto · " + detail : "Manual"
    const available = active ? await eligible(ctx, state.effort || "medium", true, state.pool) : null
    const pool = available ? " · eligible " + ([...available.keys()].join(", ") || "none") : ""
    return void await notice(ctx, sessionID, status + " · current " + (session.model?.id ?? "default") + pool)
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
  if ((!leads.has(name) && name !== "auto") || (value && !effort.includes(value))) {
    throw new Error("Use /lead auto|neon|gpt|claude|grok [low|medium|high|xhigh] or /lead status.")
  }
  const auto = name === "auto"
  const choices = await eligible(ctx, value || "medium", auto)
  const model = auto ? choices.values().next().value : choices.get(name)
  if (!model) throw new Error("No matching connected lead. Check /models.")
  await ctx.session.switchModel({ sessionID, model })
  if (!auto) return ctx.storage.remove(key)
  await ctx.storage.set(key, { model, pool: [...choices.keys()], effort: value || null, revision: Date.now() })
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
      name: "lead", description: "Auto or manual · auto, neon, gpt, claude, grok, status, good, bad, reset, off",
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
