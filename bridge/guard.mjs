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

function requireSafe(ok) {
  if (!ok) throw new Error("Cannot verify a subscription-only route. Check the active sign-in and provider settings.")
}

function one(list, match) {
  requireSafe(Array.isArray(list))
  const matches = list.filter(match)
  requireSafe(matches.length === 1)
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

export function checkRoute(name, catalog, env, claudeStatus) {
  requireSafe(typeof name === "string" && Object.hasOwn(routes, name) && record(env))
  const { providerID, id } = routes[name]
  const provider = one(catalog?.providers, p => p?.id === providerID)
  const model = one(catalog?.models, m => m?.providerID === providerID && m.id === id)
  const login = one(catalog?.integrations, i => i?.id === providerID)
  requireSafe(!Object.keys(env).some(key => env[key] && overrides[name].test(key)))
  requireSafe(!login.experimental?.status && Array.isArray(login.connections) && login.connections.length > 0)
  const method = name === "claude" ? "external" : "oauth"
  requireSafe(login.connections.every(c => c?.type === "credential" && c.method === method && !c.status))
  if (name === "claude") {
    requireSafe(claudeStatus?.loggedIn === true && claudeStatus.authMethod === "claude.ai" &&
      claudeStatus.apiProvider === "firstParty" && ["max", "pro", "team", "enterprise"].includes(claudeStatus.subscriptionType))
  }

  const [pkg, url] = endpoints[name]
  requireSafe(provider.activation === "auto" && (provider.integrationID ?? providerID) === providerID)
  requireSafe(provider.package === pkg && model.package === (name === "copilot" ? "@opencode/ai/providers/openai-compatible-responses" : pkg))
  requireSafe(model.enabled === true && model.status === "active" && model.modelID === id)
  if (["neon", "gpt", "claude"].includes(name)) requireSafe(Array.isArray(model.cost) && !model.cost.length)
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
  requireSafe(Array.isArray(model.variants) && model.variants.length > 0)
  for (const v of model.variants) {
    requireSafe(allowed.delete(v?.id))
    overlay(v, undefined, true)
  }
  const defaultID = model.experimental?.defaultVariant
  if (defaultID !== undefined) one(model.variants, v => v.id === defaultID)
  return { providerID, id }
}
