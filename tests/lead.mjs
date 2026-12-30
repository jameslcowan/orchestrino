import assert from "node:assert/strict"
import test from "node:test"
import { readFile } from "node:fs/promises"
import plugin from "../plugins/lead.js"

const routes = [
  ["google-ai-plan", "gemini-4-neon"], ["openai", "gpt-6.3-astra"],
  ["claude-agent", "opus"], ["xai", "grok-4.7"],
]

async function setup() {
  const models = routes.map(([providerID, id]) => ({ providerID, id, enabled: true,
    variants: ["low", "medium", "high", "xhigh"].map(id => ({ id })) }))
  const values = new Map(), hooks = {}, notices = []
  const session = { id: "s", projectID: "one", time: {}, outcome: "succeeded" }
  const children = []
  const accounts = models.map(m => ({ type: "credential", method: m.id === "opus" ? "external" : "oauth" }))
  let command
  const ctx = {
    command: { transform: register => register({ add: cmd => { command = cmd } }) },
    integration: { get: async ({ integrationID }) => ({ data: {
      connections: [accounts[models.findIndex(m => m.providerID === integrationID)]],
    } }) },
    model: { list: async () => ({ data: models }) },
    storage: {
      get: async k => structuredClone(values.get(k)),
      set: async (k,v) => values.set(k, structuredClone(v)),
      remove: async k => values.delete(k),
    },
    session: {
      get: async () => structuredClone(session),
      list: async () => ({ data: children }),
      switchModel: async ({ model, sessionID }) => { assert.equal(sessionID, session.id); session.model = model },
      hook: (name, f) => { hooks[name] = f },
      synthetic: async item => { assert.equal(item.resume, false); notices.push(item.description) },
    },
  }
  await plugin.setup(ctx)
  assert.equal(command.name, "lead")
  const lead = text => command.execute({ sessionID: session.id, prompt: { text } })
  const prompt = async (text, delivery = "steer") => {
    await hooks.prompt({ sessionID: session.id, prompt: { text }, delivery })
    return session.model?.providerID
  }
  return { ctx, session, children, accounts, models, lead, prompt, values, hooks, notices }
}

test("manual switching accepts dictated punctuation and rejects arbitrary options", async () => {
  const { lead, session, prompt } = await setup()
  await lead("G. P. T., extra high.")
  assert.deepEqual(session.model, { providerID: "openai", id: "gpt-6.3-astra", variant: "xhigh" })
  for (const bad of ["invalid", "neon max", "claude high extra", "gpt && echo test"]) await assert.rejects(lead(bad))
  await lead("Auto.")
  await lead("Claude, High!")
  assert.equal(await prompt("SQL query"), "claude-agent")
})

test("Auto specializes, preserves a follow-up, and never persists task text", async () => {
  const { lead, prompt, values, notices } = await setup()
  await lead("auto")
  assert.equal(await prompt("Design database schema for UNPUBLISHED"), "openai")
  assert.equal(await prompt("Go ahead."), "openai")
  assert.equal(await prompt("Fix CSS on the landing page"), "claude-agent")
  assert.equal(await prompt("Research pricing"), "xai")
  assert.equal(await prompt("Sketch an architecture"), "google-ai-plan")
  await lead("status")
  assert.match(notices.at(-1), /plan.*neon/)
  assert.doesNotMatch(JSON.stringify([...values]), /UNPUBLISHED/)
  await lead("off")
  assert.equal(await prompt("fix CSS"), "google-ai-plan")
})

test("each installed workflow classifies the task instead of its boilerplate", async () => {
  const { lead, prompt, session } = await setup()
  await lead("auto")
  const expect = { arena: "google-ai-plan", council: "google-ai-plan", swarm: "claude-agent",
    delegate: "claude-agent", research: "xai", audit: "openai" }
  for (const [name, provider] of Object.entries(expect)) {
    const md = await readFile(new URL("../commands/" + name + ".md", import.meta.url), "utf8")
    assert.equal(await prompt(md.replace("$ARGUMENTS", "Improve this UI layout")), provider, name)
    assert.equal(session.model.variant, ["swarm", "audit"].includes(name) ? "xhigh" : "medium")
  }
  await lead("auto low")
  await prompt("Fix a complex production migration")
  assert.equal(session.model.variant, "low")
})

test("feedback applies once, affects the same project and category, and resets", async () => {
  const { lead, prompt, session } = await setup()
  await lead("auto")
  await prompt("SQL")
  await lead("bad")
  await assert.rejects(lead("bad"))
  assert.equal(await prompt("SQL"), "google-ai-plan")
  await lead("good")
  await lead("reset")
  assert.equal(await prompt("SQL"), "openai")
  await lead("bad")
  session.id = "different"
  assert.equal(await prompt("CSS"), "openai")
  await lead("auto")
  assert.equal(await prompt("SQL"), "google-ai-plan")
  session.projectID = "two"
  assert.equal(await prompt("SQL"), "openai")
  session.outcome = "interrupted"
  await assert.rejects(lead("good"))
})

test("reject key, missing, needs-auth and disabled routes, freeze the opt-in pool", async () => {
  const { accounts, models, lead, prompt } = await setup()
  accounts[0] = { type: "env" }
  accounts[1].method = "key"
  accounts[2].status = { status: "needs_auth" }
  models[3].enabled = false
  for (const name of ["auto", "gpt", "neon", "claude", "grok"]) await assert.rejects(lead(name))
  models[3].enabled = true
  await lead("auto")
  accounts[1].method = "oauth"
  assert.equal(await prompt("SQL"), "xai")
  accounts[3] = undefined
  await assert.rejects(prompt("SQL"))
  models[1].settings = { apiKey: "example" }
  await assert.rejects(lead("gpt"))
})

test("observed rate limits affect the next task, never replay a request", async () => {
  const { lead, session, hooks, prompt, values } = await setup()
  await lead("auto")
  assert.equal(await prompt("SQL"), "openai")
  await hooks.retry({ sessionID: session.id, model: session.model, error: { status: 429, retryAfterMs: 45000 } })
  assert.equal(session.model.providerID, "openai")
  assert.equal(await prompt("SQL"), "google-ai-plan")
  values.set("until:openai", Date.now() - 1)
  assert.equal(await prompt("SQL"), "openai")
})

test("no routing inside child, busy, queued or manually overridden sessions", async () => {
  const { session, prompt, lead, children } = await setup()
  await lead("auto")
  session.parentID = "parent"
  assert.equal(await prompt("SQL"), "google-ai-plan")
  delete session.parentID
  session.time.busy = 8
  assert.equal(await prompt("SQL"), "google-ai-plan")
  await assert.rejects(lead("gpt"))
  session.time.idle = 12
  children.push({ time: { busy: 40, idle: 10 } })
  assert.equal(await prompt("SQL"), "google-ai-plan")
  await assert.rejects(lead("gpt"))
  children.length = 0
  assert.equal(await prompt("SQL", "queue"), "google-ai-plan")
  session.model = { providerID: "xai", id: "grok-4.7", variant: "high" }
  assert.equal(await prompt("SQL"), "xai")
  assert.equal(await prompt("CSS"), "xai")
})
