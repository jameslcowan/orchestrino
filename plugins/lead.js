// Only inspect login metadata. OpenCode owns the session and the provider connection.
const leads = new Map([
  ["neon", ["google-ai-plan", "gemini-4-neon", "oauth"]],
  ["gpt", ["openai", "gpt-6.3-astra", "oauth"]],
  ["claude", ["claude-agent", "opus", "external"]],
  ["grok", ["xai", "grok-4.7", "oauth"]],
])

export default {
  id: "opencode-neon.lead",
  async setup(ctx) {
    await ctx.command.transform(editor => {
      editor.add({
        name: "lead",
        description: "Switch lead · /lead neon|gpt|claude|grok [effort] · /models for the picker",
        async execute({ sessionID, prompt }) {
          const [name, variant = "medium", extra] = prompt.text.trim().toLowerCase().split(/\s+/)
          const route = leads.get(name)
          if (!route || extra || !["low", "medium", "high", "xhigh"].includes(variant)) {
            throw new Error("Use /lead neon|gpt|claude|grok [low|medium|high|xhigh] or open /models.")
          }
          const [providerID, id, method] = route
          const auth = await ctx.integration.connection.active(providerID)
          if (auth?.type !== "credential" || auth.method !== method) {
            throw new Error(`Connect ${providerID} with its ${method} login first.`)
          }
          const catalog = (await ctx.model.list()).data
          const model = catalog.find(m => m.enabled && m.providerID === providerID && m.id === id)
          if (!model?.variants?.some(v => v.id === variant)) {
            throw new Error(`Unavailable model or effort ${providerID}/${id}#${variant}. Check /models.`)
          }
          await ctx.session.switchModel({ sessionID, model: { providerID, id, variant } })
        },
      })
    })
  },
}
