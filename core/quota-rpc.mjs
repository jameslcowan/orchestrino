import { copilotQuota } from "./quota-copilot.mjs"
import { googleQuota } from "./quota-google.mjs"
import { grokQuota } from "./quota-grok.mjs"

// Resolve inside OpenCode. Its own connection manager handles expiring logins.
// No caller-specified provider, URL or headers. Only quota summaries leave it.
export async function registerQuotas(ctx, scope) {
  const connections = ctx.integration?.connection
  if (!ctx.rpc?.register || !connections) return
  async function token(id) {
    if (!["google-ai-plan", "xai", "github-copilot"].includes(id)) return null
    const login = await connections.active(id)
    if (login?.type !== "credential" || login.method !== "oauth" || login.status) return null
    const value = await connections.resolve(login)
    if (value?.type !== "oauth" || value.methodID !== (id === "google-ai-plan" ? "google" : "device") ||
        value.metadata?.enterpriseUrl || !Number.isFinite(value.expires) ||
        (value.expires <= Date.now() && !(id === "github-copilot" && value.expires === 0))) return null
    return typeof value.access === "string" && /^[\x21-\x7E]+$/.test(value.access) ? value.access : null
  }
  const read = { input: { type: "object", additionalProperties: false }, output: { type: "object" } }
  await ctx.rpc.register({ id: "orchestrino." + scope + ".limits", events: {}, methods: { read } }, {
    async read() {
      const [neon, grok, copilot] = await Promise.all([googleQuota({token}), grokQuota({token}), copilotQuota({token})])
      return { neon, grok, copilot }
    },
  })
}
