import { registerQuotas } from "../core/quota-rpc.mjs"
import { checkRoute, diagnostics, report, routes } from "./guard.mjs"
import { claudeLogin } from "./login.mjs"

const worker = "orchestrino-worker"
const reader = "orchestrino-reader"
const guarded = agent => agent === worker || agent === reader

export default {
  id: "orchestrino.guard",
  async setup(ctx) {
    await registerQuotas(ctx, "bridge")
    // The client checks this command is registered before submitting any brief.
    await ctx.command.transform(editor => editor.add({
      name: "orchestrino-check", description: "Check the five Orchestrino subscription routes and show fixes",
      execute: async ({ sessionID }) => {
        let description
        try {
          const [models, providers, integrations, login] = await Promise.all([
            ctx.model.list(), ctx.provider.list(), ctx.integration.list(), claudeLogin(),
          ])
          const catalog = { models: models.data, providers: providers.data, integrations: integrations.data }
          description = report(diagnostics(Object.keys(routes), catalog, process.env, login))
        } catch {
          description = "OpenCode catalog unavailable. Run opencode reload and check /connect."
        }
        await ctx.session.synthetic({ sessionID, description, text: "Local route checks complete.", resume: false })
      },
    }))
    await ctx.session.hook("context", event => {
      if (event.agent === worker) event.tools = {}
      if (event.agent === reader) event.tools = Object.fromEntries(
        Object.entries(event.tools ?? {}).filter(([name]) => ["read", "glob", "grep"].includes(name)))
    })
    await ctx.session.hook("retry", event => {
      if (guarded(event.agent)) event.decision = { retry: false }
    })
    // Repeat authorization inside the process that actually resolves the request.
    // An invalid cross-provider override stops OpenCode before model resolution.
    await ctx.session.hook("experimental.model.resolve", async event => {
      if (!guarded(event.agent) && event.kind !== "compaction") return
      try {
        const info = await ctx.session.get({ sessionID: event.sessionID })
        if (!guarded(event.agent) && !guarded(info.agent)) return
        const name = /^Orchestrino · (neon|claude|gpt|grok|copilot)$/.exec(info.title)?.[1]
        if (!name || event.kind !== "primary" || info.parentID) throw Error()
        if ((info.agent === reader || event.agent === reader) && name !== "neon") throw Error()
        const [models, providers, integrations, login] = await Promise.all([
          ctx.model.list(), ctx.provider.list(), ctx.integration.list(),
          name === "claude" ? claudeLogin() : null,
        ])
        const { providerID, id } = checkRoute(name, {
          models: models.data, providers: providers.data, integrations: integrations.data,
        }, process.env, login)
        if (providerID !== event.model.providerID || id !== event.model.id) throw Error()
      } catch {
        event.model = { providerID: "orchestrino-blocked", id: "subscription-required" }
      }
    })
  },
}
