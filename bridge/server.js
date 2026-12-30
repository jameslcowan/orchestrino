import { checkRoute } from "./guard.mjs"
import { claudeLogin } from "./login.mjs"

const worker = "orchestrino-worker"

export default {
  id: "orchestrino.guard",
  async setup(ctx) {
    // The client checks this command is registered before submitting any brief.
    await ctx.command.transform(editor => editor.add({
      name: "orchestrino-check", description: "Confirm the Orchestrino worker guard is loaded",
      execute: async ({ sessionID }) => {
        await ctx.session.synthetic({ sessionID, description: "Orchestrino guard loaded",
          text: "Worker billing guard installed.", resume: false })
      },
    }))
    await ctx.session.hook("context", event => {
      if (event.agent === worker) event.tools = {}
    })
    await ctx.session.hook("retry", event => {
      if (event.agent === worker) event.decision = { retry: false }
    })
    // Repeat authorization inside the process that actually resolves the request.
    // An invalid cross-provider override stops OpenCode before model resolution.
    await ctx.session.hook("experimental.model.resolve", async event => {
      if (event.agent !== worker && event.kind !== "compaction") return
      try {
        const info = await ctx.session.get({ sessionID: event.sessionID })
        if (event.agent !== worker && info.agent !== worker) return
        const name = /^Orchestrino · (neon|claude|gpt|grok|copilot)$/.exec(info.title)?.[1]
        if (!name || event.kind !== "primary" || info.parentID) throw Error()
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
