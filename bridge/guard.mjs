// OpenCode 2.6.7. Pin the actual transport as well as the model picker entry.
export const routes = {
  neon: { providerID: "google-ai-plan", id: "gemini-4-neon" },
  gpt: { providerID: "openai", id: "gpt-6.3-astra" },
  claude: { providerID: "claude-agent", id: "opus" },
  grok: { providerID: "xai", id: "grok-4.7" },
  copilot: { providerID: "github-copilot", id: "gpt-5.3-codex" },
}
const responses = "@opencode/ai/providers/openai/responses"
const codex = "https://chatgpt.com/backend-api/codex"
const endpoints = {
  neon: ["@opencode/ai/providers/google/interactions", "https://generativelanguage.googleapis.com/v1beta"],
  gpt: [responses, "https://api.openai.com/v1"],
  claude: ["aisdk:@opencode/claude-agent", undefined],
  grok: ["@opencode/ai/providers/xai", "https://api.x.ai/v1"],
  copilot: [responses, "https://api.githubcopilot.com"],
}
const overrides = {
  neon: /^(GOOGLE_(GENERATIVE_AI_|GENAI_|GEMINI_)?(API_KEY|BASE_URL|USE_VERTEXAI)|GOOGLE_APPLICATION_CREDENTIALS|GEMINI_(API_KEY|BASE_URL|API_BASE))$/i,
  gpt: /^(OPENAI_|CHATGPT_|CODEX_(API_KEY|BASE_URL))/i,
  claude: /^(ANTHROPIC_|CLAUDE_(API_KEY|CONFIG_DIR|CODE_(USE_|OAUTH_TOKEN|EXTRA_BODY))|OPENCODE_CLAUDE_PATH)/i,
  grok: /^(XAI_|GROK_)/i,
  copilot: /^(COPILOT_|GITHUB_COPILOT_|GH_TOKEN$|GITHUB_TOKEN$)/i,
}

// Only these fixed messages may cross the bridge. Never echo catalog fields,
// environment keys, native login details or an unexpected exception.
const fixes = {
  catalog: "Unrecognized route data. Run opencode reload and check the supported OpenCode version.",
  env: "Provider environment override detected. Unset provider key and configuration variables for this client, then restart it.",
  login: "Missing, ambiguous or expired sign-in. Reconnect the subscription in /connect.",
  method: "Unexpected sign-in method. Use /connect to keep only subscription logins for this provider.",
  claude: "Claude Code subscription unverified. Run claude auth login with a supported Claude account.",
  provider: "Missing or custom provider. Restore the built-in OpenCode provider and reload.",
  model: "Required model missing, disabled or ambiguous. Check /models and enable the built-in model.",
  price: "Unexpected model pricing data. Check that /connect uses the subscription and verify the model in /models.",
  settings: "Unsupported endpoint or settings. Restore the provider and model defaults and reload OpenCode.",
  variant: "Missing or unsupported effort option. Restore the model's default variants and reload OpenCode.",
}

class RouteError extends Error {}
function requireSafe(ok, issue = "settings") {
  if (!ok) throw new RouteError("Cannot verify a subscription-only route.", { cause: issue })
}

function one(list, match, issue) {
  requireSafe(Array.isArray(list), "catalog")
  const matches = list.filter(match)
  requireSafe(matches.length === 1, issue)
  return matches[0]
}

const record = value => value !== null && typeof value === "object" && !Array.isArray(value)
const only = (obj, keys) => obj === undefined || (record(obj) && Object.keys(obj).every(k => keys.includes(k)))

// Provider, model and variant overlays all reach the request. Allow only known
// settings, including the built-in headers on the older Codex sign-in.
function overlay(item, url, variant = false, legacy = false) {
  requireSafe(item.experimental?.identity === undefined && item.canonical === undefined && only(item.body, []))
  requireSafe(only(item.headers, legacy ? ["originator", "x-codex-beta-features", "chatgpt-account-id"] : []))
  const s = item.settings
  requireSafe(only(s, variant ? ["thinkingLevel", "thinkingSummaries", "reasoningEffort", "reasoningSummary", "include", "effort"]
    : url ? ["baseURL", "headerTimeout", "chunkTimeout", "transport", "compaction", "encoding", "thinkingSummaries"] : []))
  requireSafe(s?.baseURL === url && only(s?.compaction, ["type"]))
}

const isClaudePlan = status => status?.loggedIn === true && status.authMethod === "claude.ai" &&
  status.apiProvider === "firstParty" && ["max", "pro", "team", "enterprise"].includes(status.subscriptionType)

export function checkClaude(env, status) {
  if (Object.keys(env).some(key => env[key] && overrides.claude.test(key))) throw Error(fixes.env)
  if (!isClaudePlan(status)) throw Error(fixes.claude)
}

export function checkRoute(name, catalog, env, claudeStatus) {
  requireSafe(typeof name === "string" && Object.hasOwn(routes, name) && record(env), "catalog")
  const { providerID, id } = routes[name]
  requireSafe(!Object.keys(env).some(key => env[key] && overrides[name].test(key)), "env")
  const login = one(catalog?.integrations, i => i?.id === providerID, "login")
  requireSafe(!login.experimental?.status && Array.isArray(login.connections) && login.connections.length > 0 &&
    login.connections.every(c => c && !c.status), "login")
  const method = name === "claude" ? "external" : "oauth"
  requireSafe(login.connections.every(c => c.type === "credential" && c.method === method), "method")
  if (name === "claude") requireSafe(isClaudePlan(claudeStatus), "claude")

  const [pkg, url] = endpoints[name]
  const provider = one(catalog?.providers, p => p?.id === providerID, "provider")
  const model = one(catalog?.models, m => m?.providerID === providerID && m.id === id, "model")
  requireSafe(provider.activation === "auto" && (provider.integrationID ?? providerID) === providerID, "provider")
  requireSafe(provider.package === pkg && model.package === (name === "copilot" ? "@opencode/ai/providers/openai-compatible-responses" : pkg), "provider")
  requireSafe(model.enabled === true && model.status === "active" && model.modelID === id, "model")
  if (["neon", "gpt", "claude"].includes(name)) requireSafe(Array.isArray(model.cost) && !model.cost.length, "price")
  // ChatGPT token sharing uses the API origin with OAuth and summary compaction.
  const legacy = name === "gpt" && provider.settings?.baseURL === codex
  if (name === "gpt" && !legacy) requireSafe(provider.settings?.compaction?.type === "summary" && provider.settings?.transport === "http")
  overlay(provider, legacy ? codex : url, false, legacy)
  const target = model.settings?.baseURL
  if (name === "copilot") requireSafe([url, "https://api.individual.githubcopilot.com"].includes(target))
  else requireSafe(target === url || (legacy && target === codex))
  overlay(model, target)

  const allowed = new Set(["low", "medium", "high", "xhigh"])
  if (name === "gpt" || name === "claude") allowed.add("max")
  if (name === "gpt") allowed.add("persistent")
  requireSafe(Array.isArray(model.variants) && model.variants.length > 0, "variant")
  for (const v of model.variants) {
    requireSafe(allowed.delete(v?.id), "variant")
    overlay(v, undefined, true)
  }
  const defaultID = model.experimental?.defaultVariant
  if (defaultID !== undefined) one(model.variants, v => v.id === defaultID, "variant")
  return { providerID, id }
}

export function diagnostics(names, catalog, env, claudeStatus) {
  const blocked = new Map()
  for (const name of names) {
    try { checkRoute(name, catalog, env, claudeStatus) }
    catch (error) {
      blocked.set(name, error instanceof RouteError ? fixes[error.cause] ?? fixes.catalog : fixes.catalog)
    }
  }
  return blocked
}

export function report(blocked, names = Object.keys(routes)) {
  return names.map(name => name + " · " + (blocked.has(name)
    ? "blocked · " + blocked.get(name)
    : "subscription sign-in verified")).join("\n")
}
