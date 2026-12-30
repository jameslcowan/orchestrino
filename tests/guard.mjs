import test from "node:test"
import assert from "node:assert/strict"
import { checkRoute, routes } from "../bridge/guard.mjs"
import { defaults } from "../plugins/neon-requests/roster.js"

const claude = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }
const providers = {
  neon: ["@opencode/ai/providers/google/interactions", "https://generativelanguage.googleapis.com/v1beta", "GEMINI_API_KEY"],
  gpt: ["@opencode/ai/providers/openai/responses", "https://api.openai.com/v1", "OPENAI_API_KEY"],
  claude: ["aisdk:@opencode/claude-agent", undefined, "ANTHROPIC_AUTH_TOKEN"],
  grok: ["@opencode/ai/providers/xai", "https://api.x.ai/v1", "XAI_API_KEY"],
  copilot: ["@opencode/ai/providers/openai/responses", "https://api.githubcopilot.com", "COPILOT_GITHUB_TOKEN"],
}
function fixture(name) {
  const { providerID, id } = defaults[name]
  const [pkg, baseURL] = providers[name]
  const provider = { id: providerID, activation: "auto", package: pkg }
  const model = { providerID, id, modelID: id, enabled: true, status: "active", package: pkg, cost: [],
    variants: [{ id: "medium", settings: { effort: "medium" } }], experimental: { defaultVariant: "medium" } }
  const login = { id: providerID, connections: [{ type: "credential", method: name === "claude" ? "external" : "oauth" }] }
  if (baseURL) {
    provider.integrationID = providerID
    provider.settings = { baseURL }
    model.settings = { baseURL }
  }
  if (name === "gpt") Object.assign(provider.settings, { transport: "http", compaction: { type: "summary" } })
  if (name === "grok" || name === "copilot") model.cost.push({ input: 1 })
  if (name === "copilot") {
    model.package = "@opencode/ai/providers/openai-compatible-responses"
    model.settings.baseURL = "https://api.individual.githubcopilot.com"
  }
  return { models: [model], integrations: [login], providers: [provider] }
}
const denied = (name, catalog, env = {}, status = claude) =>
  assert.throws(() => checkRoute(name, catalog, env, status), error =>
    error.message.startsWith("Cannot verify") && !error.message.includes("PRIVATE"))

test("the fixed subscription routes match the defaults and ignore unrelated providers", () => {
  assert.deepEqual(Object.keys(routes), Object.keys(defaults))
  const all = Object.keys(routes).map(fixture)
  const catalog = Object.fromEntries(Object.keys(all[0]).map(key => [key, all.flatMap(f => f[key])]))
  for (const [name, { providerID, id }] of Object.entries(defaults)) {
    assert.deepEqual(checkRoute(name, catalog, { GH_PAGER: "cat" }, claude), { providerID, id })
    denied(name, catalog, { [providers[name][2]]: "PRIVATE" })
  }
  for (const name of ["constructor", "__proto__", "auto", "PRIVATE", null]) denied(name, catalog)
})

test("fail closed on missing, ambiguous or redirected sign-ins and models", () => {
  for (const change of [
    c => c.providers.pop(),
    c => c.models.push(c.models[0]),
    c => c.integrations.pop(),
    c => { c.integrations[0].experimental = { status: "needs_auth" } },
    c => { c.integrations[0].connections[0].status = { status: "needs_auth" } },
    c => { c.integrations[0].connections[0].method = "external" },
    c => c.integrations[0].connections.unshift({ type: "credential", method: "key" }),
    c => c.integrations[0].connections.push({ type: "env", method: "oauth" }),
    c => { c.providers[0].experimental = { identity: "PRIVATE" } },
    c => { c.providers[0].integrationID = "PRIVATE" },
    c => { c.providers[0].package = "PRIVATE" },
    c => { c.models[0].package = "PRIVATE" },
    c => { c.models[0].modelID = "PRIVATE" },
    c => { c.models[0].enabled = false },
    c => { c.models[0].cost = [{ input: 1 }] },
    c => { c.models[0].experimental.defaultVariant = "PRIVATE" },
    c => c.models[0].variants.push({ id: "PRIVATE" }),
    c => c.models[0].variants.push({ id: "medium" }),
  ]) {
    const catalog = fixture("gpt")
    change(catalog)
    denied("gpt", catalog)
  }
})

test("no custom endpoint, credential header, body or setting at any overlay level", () => {
  for (const level of ["provider", "model", "variant"]) {
    for (const patch of [
      { headers: { AUTHORIZATION: "PRIVATE" } }, { body: { model: "PRIVATE" } },
      ...["baseURL", "apiKey", "authToken", "headers", "configDir"].map(key => ({ settings: { [key]: "PRIVATE" } })),
    ]) {
      const catalog = fixture("neon")
      const model = catalog.models[0]
      const item = { provider: catalog.providers[0], model, variant: model.variants[0] }[level]
      if (patch.settings) Object.assign(item.settings, patch.settings)
      else Object.assign(item, patch)
      denied("neon", catalog)
    }
  }
})

test("external Claude requires a matching native subscription", () => {
  const catalog = fixture("claude")
  for (const override of [{ loggedIn: false }, { authMethod: "apiKey" }, { apiProvider: "bedrock" }, { subscriptionType: null }]) {
    denied("claude", catalog, {}, { ...claude, ...override })
  }
  denied("claude", catalog, {}, null)
  for (const key of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CONFIG_DIR", "OPENCODE_CLAUDE_PATH"]) {
    denied("claude", catalog, { [key]: "PRIVATE" })
  }
})

test("older Codex OAuth allows its built-in headers only", () => {
  const catalog = fixture("gpt")
  const provider = catalog.providers[0]
  provider.settings = { baseURL: "https://chatgpt.com/backend-api/codex", transport: "websocket", encoding: "zstd" }
  provider.headers = { originator: "opencode", "chatgpt-account-id": "PRIVATE" }
  assert.deepEqual(checkRoute("gpt", catalog, {}), routes.gpt)
  provider.headers["x-api-key"] = "PRIVATE"
  denied("gpt", catalog)
})

test("service isolates workers, rechecks auth, and blocks custom compaction in worker sessions", async () => {
  const guard = (await import("../bridge/server.js")).default
  const catalog = fixture("gpt")
  const hooks = {}
  const worker = "orchestrino-worker"
  const session = { title: "Orchestrino · gpt", agent: worker }
  const list = data => ({ list: async () => ({ data }) })
  await guard.setup({
    command: { transform: fn => fn({ add() {} }) },
    session: { hook: (k, fn) => { hooks[k] = fn }, get: async () => session },
    model: list(catalog.models), provider: list(catalog.providers), integration: list(catalog.integrations),
  })
  const event = { agent: worker, tools: { shell: {} } }
  hooks.context(event)
  hooks.retry(event)
  assert.deepEqual(event.tools, {})
  assert.equal(event.decision.retry, false)
  const resolve = async (kind, agent, model) => {
    const event = { kind, agent, model }
    await hooks["experimental.model.resolve"](event)
    return event.model.providerID
  }
  const blocked = "orchestrino-blocked"
  assert.equal(await resolve("primary", worker, routes.grok), blocked)
  assert.equal(await resolve("compaction", "compaction", routes.gpt), blocked)
  catalog.integrations[0].connections[0].method = "key"
  assert.equal(await resolve("primary", worker, routes.gpt), blocked)
  session.agent = "build"
  assert.equal(await resolve("compaction", "compaction", routes.gpt), "openai")
  assert.equal(await resolve("primary", "build", routes.gpt), "openai")
})

test("worker output must terminate normally without tools or extra steps", async () => {
  const { result } = await import("../bridge/opencode.mjs")
  const text = JSON.stringify({ type: "text", part: { text: "ok" } })
  const stop = JSON.stringify({ type: "step_finish", part: { reason: "stop" } })
  assert.equal(result([text, stop].join("\n")), "ok")
  for (const seq of [[text], [stop], [text, stop, text], [text, stop.replace("stop", "length")],
    [text, '{"type":"tool_use"}', stop], [text, '{"type":"error"}', stop]]) {
    assert.throws(() => result(seq.join("\n")))
  }
})
