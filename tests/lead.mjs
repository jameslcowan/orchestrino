import assert from "node:assert/strict"
import test from "node:test"
import { cp, mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../plugins/lead.js"
import { intent } from "../plugins/neon-requests/intent.js"
import tui from "../plugins/neon-requests/tui.js"

const routes = [
  ["google-ai-plan", "gemini-4-neon"], ["openai", "gpt-6.3-astra"],
  ["claude-agent", "opus"], ["xai", "grok-4.7"],
]

async function setup(adapter = plugin) {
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
      switchAgent: async ({ agent, sessionID }) => { assert.equal(sessionID, session.id); session.agent = agent },
      switchModel: async ({ model, sessionID }) => { assert.equal(sessionID, session.id); session.model = model },
      hook: (name, f) => { hooks[name] = f },
      synthetic: async item => { assert.equal(item.resume, false); notices.push(item.description) },
    },
  }
  await adapter.setup(ctx)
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

test("recognize submitted speech with filler, aliases, punctuation and effort", () => {
  for (const [phrase, lead] of [
    ["Okay, could you please switch the lead to Claude?", "claude"],
    ["Switch to G. P. T., extra high.", "gpt xhigh"],
    ["Make G.P.T. our lead.", "gpt"],
    ["Would you put ChatGPT in charge?", "gpt"],
    ["I’d like Codex to take the lead.", "gpt"],
    ["Let’s have Gemini take over as the lead.", "neon"],
    ["Let Grok lead from now on.", "grok"],
    ["Use Opus as my orchestrator, high effort.", "claude high"],
    ["Turn on auto routing.", "auto"],
    ["Can you have Claude take the lead on this?", "claude"],
    ["Please switch to auto.", "auto"],
  ]) assert.deepEqual(intent(phrase), { lead }, phrase)
})

test("swarm and arena can use the current lead or an explicit one in either order", () => {
  for (const [phrase, workflow, task, lead] of [
    ["Run a swarm to fix ./Login.js.", "swarm", "fix ./Login.js."],
    ["Let's put this through an arena.", "arena", ""],
    ["Spin up a swarm on this.", "swarm", "this."],
    ["Arena: Compare A & B", "arena", "Compare A & B"],
    ["Have Grok lead an arena on this.", "arena", "this.", "grok"],
    ["Use Neon as the lead for a swarm to fix this.", "swarm", "fix this.", "neon"],
    ["Have Claude run a swarm to fix auth.", "swarm", "fix auth.", "claude"],
    ["Can we run an arena with Claude as the lead to choose a database?", "arena", "choose a database?", "claude"],
    ["Start a swarm led by GPT to check UX.", "swarm", "check UX.", "gpt"],
    ["Make Claude the lead and then run a swarm to fix this.", "swarm", "fix this.", "claude"],
  ]) assert.deepEqual(intent(phrase), { workflow, task, ...(lead && { lead }) }, phrase)
})

test("leave questions, instructions as data, negations and ambiguous choices alone", () => {
  for (const text of [
    "What does swarm do?", "How do I switch to Claude?", "Do we need an arena?",
    "Could you explain how to run a swarm?", "I don't want to switch to Grok.",
    "Don't use Claude as lead.", "If we switch to GPT, what happens?", "Can I run a swarm?",
    "Please document 'Run a swarm to fix this'.", "Switch to GPT if that works.",
    "Run a swarm or an arena?", "An arena is useful.", "Swarm intelligence", "Use Claude for the example.",
    "Switch to GPT-99.", "Switch to Claude.md", "Swarm?", "Switch to Unknown.", "/swarm fix it", "‘Make Neon the lead.’",
    "```\nSwitch to Claude.\n```", "Explain this:\nRun a swarm.", "I want a different lead.",
  ]) assert.equal(intent(text), undefined, text)
})

test("terminal transforms only standalone switches and passes Enter to normal submission", () => {
  let render, run
  const input = { focused: true, extmarks: { getAll: () => [] }, setText(text) { this.plainText = text } }
  const props = { mode: "normal" }
  const ctx = {
    renderer: { currentFocusedEditor: input },
    ui: { slot: claim => { render = claim.render } },
    keymap: { layer: factory => { run = factory().commands[0].run }, commands: () => [{ id: "prompt.submit" }] },
  }
  tui.setup(ctx)
  render(props)
  const enter = text => {
    input.plainText = text
    assert.equal(run(), false)
    return input.plainText
  }
  const phrase = "Switch to G. P. T., extra high."
  assert.equal(enter(phrase), "/lead gpt xhigh")
  for (const text of ["Have Claude lead a swarm to fix it.", "Run an arena.", "Hi!", "/lead auto"]) {
    assert.equal(enter(text), text)
  }
  props.mode = "shell"
  assert.equal(enter(phrase), phrase)
  props.mode = "normal"
  ctx.keymap.commands = () => []
  assert.equal(enter(phrase), phrase)
  ctx.keymap.commands = () => [{ id: "prompt.submit" }]
  input.extmarks.getAll = () => [{}]
  assert.equal(enter(phrase), phrase)
})

test("one turn reuses the workflow, preserves task bytes and attachments, and overrides Auto", async () => {
  const { session, hooks, values, lead } = await setup()
  await lead("auto")
  const task = "fix ./A.ts and preserve ’, $&, $ARGUMENTS.\nSwitch to GPT."
  const files = [{ name: "A.ts" }]
  const prompt = { text: "Have Claude lead a swarm to " + task, files }
  await hooks.prompt({ sessionID: "s", prompt })
  assert.equal(session.model.providerID, "claude-agent")
  assert.equal(session.agent, "neon-build")
  assert.equal(values.has("auto:s"), false)
  const md = await readFile(new URL("../commands/swarm.md", import.meta.url), "utf8")
  assert.equal(prompt.text, md.split("---\n").at(-1).trim().replace("$ARGUMENTS", () => task))
  assert.equal(prompt.files, files)
  const arena = { text: "Can we run an arena on the API design?" }
  await hooks.prompt({ sessionID: "s", prompt: arena })
  assert.equal(session.agent, "neon-panel")
  assert.equal(session.model.providerID, "claude-agent")
  assert.match(arena.text, /User task for \/arena follows\..*\nthe API design\?$/)
})

test("other clients, task routing, unavailable leads and idle guards", async () => {
  const { session, hooks, models, children } = await setup()
  const submit = async (text, delivery) => {
    const prompt = { text }
    await hooks.prompt({ sessionID: "s", prompt, delivery })
    return prompt.text
  }
  const request = "Have Claude lead a swarm to fix it."
  session.parentID = "s2"
  assert.equal(await submit(request), request)
  delete session.parentID
  assert.equal(await submit(request, "queue"), request)
  children.push({ time: { busy: 2 } })
  assert.equal(await submit(request), request)
  children.pop()
  assert.equal(session.model, undefined)
  assert.equal(session.agent, undefined)
  await submit("Switch to Claude.")
  assert.equal(session.model.providerID, "claude-agent")
  assert.equal(await submit("Switch to Neon and check the database."), "check the database.")
  assert.equal(session.model.providerID, "google-ai-plan")
  models[2].enabled = false
  await assert.rejects(submit(request), /No matching connected lead/)
  assert.equal(session.agent, undefined)
  await submit("Turn on auto routing and run a swarm to fix the schema.")
  assert.equal(session.model.providerID, "openai")
  assert.equal(session.agent, "neon-build")
})

test("Copilot can lead by request without entering the default Auto pool", async () => {
  const { models, accounts, lead, prompt, values, session } = await setup()
  models.push({ ...models[1], providerID: "github-copilot", id: "gpt-5.3-codex" })
  accounts.push({ type: "credential", method: "oauth" })
  await lead("auto")
  assert.equal(Object.hasOwn(values.get("auto:s").pool, "copilot"), false)
  assert.equal(await prompt("Make Copilot the lead."), "github-copilot")
  assert.equal(session.model.id, "gpt-5.3-codex")
  assert.equal(values.has("auto:s"), false)
  models.at(-1).headers = { AUTHORIZATION: "key" }
  await assert.rejects(lead("copilot"))
})

test("alias changes, removals and explicit Auto opt-in in an isolated install", async t => {
  const temp = await mkdtemp(join(tmpdir(), "lead-test-"))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const base = pathToFileURL(temp + "/")
  for (const dir of ["core", "plugins"]) {
    await cp(new URL("../" + dir, import.meta.url), new URL(dir, base), { recursive: true })
  }
  const { readRoster, saveRoster } = await import(new URL("plugins/neon-requests/roster.js", base))
  const { default: adapter } = await import(new URL("plugins/lead.js", base))
  const { lead, prompt, session, models, accounts, values } = await setup(adapter)
  const orig = readRoster()
  const alpha = { providerID: "extra", id: "v1", auto: false }
  const manual = { ...orig, alpha }
  saveRoster(manual, orig)
  assert.equal((await stat(new URL("opencode-leads.json", base))).mode & 0o777, 0o600)
  assert.throws(() => saveRoster(orig, orig), /changed/)
  assert.throws(() => saveRoster({ auto: alpha }, manual), /unique/)
  assert.throws(() => saveRoster({ alpha: { ...alpha, apiKey: "key" } }, manual), /Invalid/)
  models.push({ ...alpha, enabled: true, variants: [] })
  accounts.push({ type: "credential", method: "oauth" })
  assert.equal(await prompt("Switch to Alpha."), "extra")
  assert.equal(session.model.variant, undefined)
  await assert.rejects(lead("alpha high"))
  await lead("auto")
  assert.equal(values.get("auto:s").pool.alpha, undefined)
  const enabled = { alpha: { ...alpha, auto: true } }
  saveRoster(enabled, manual)
  await assert.rejects(prompt("Fix this"), /No eligible/)
  await lead("auto")
  assert.equal(await prompt("Fix this"), "extra")
  const changed = { alpha: { ...orig.claude } }
  saveRoster(changed, enabled)
  await assert.rejects(prompt("Fix it"), /No eligible/)
  await lead("alpha")
  assert.equal(session.model.providerID, "claude-agent")
  saveRoster(orig, changed)
  await assert.rejects(lead("alpha"))
  assert.equal(accounts[2].method, "external")
})
