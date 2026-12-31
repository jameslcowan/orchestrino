import { connected, defaults, readRoster, saveRoster } from "./roster.js"
import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

// The installed bridge owns the subscription checks and sample. No chat or project text.
export async function firstReview(dialog, call = async args => {
  const entry = join(homedir(), ".local/share/orchestrino/app/bridge/index.mjs")
  const proc = promisify(execFile)("node", [entry, ...args], { cwd: homedir(), timeout: 345000 })
  proc.child.stdin.end()
  return (await proc).stdout.trim()
}) {
  const title = "Orchestrino · first review"
  let info
  try { info = JSON.parse(await call(["setup", "--json"])) }
  catch { return dialog.alert({title, message: "Install the bridge with bash setup.sh --opencode, then restart OpenCode."}) }
  if (!info.request) return dialog.alert({title, message:info.message})
  if (!await dialog.confirm({title, message:info.message + "\n\nSend the sample to " + info.worker + " now?"})) return
  try {
    const message = await call(["run",info.request])
    return dialog.alert({title, message:message + "\n\nNext · /leads for your team or /limits for usage."})
  } catch {
    return dialog.alert({title, message:"The review did not complete. Check orchestrino doctor. No automatic retry."})
  }
}

export function registerMenu(ctx) {
  ctx.keymap.layer(() => ({
    mode: "global",
    commands: [{
      id: "neon.setup", title: "Walk me through Orchestrino setup", group: "Agent",
      palette: true, slash: { name: "orchestrino-setup" },
      run: () => firstReview(ctx.ui.dialog),
    }, {
      id: "neon.limits", title: "Usage and provider resets", group: "Agent",
      palette: true, slash: { name: "limits" },
      async run() {
        try {
          const { snapshot } = await import("./usage.mjs")
          const message = await snapshot({ compact: true })
          await ctx.ui.dialog.alert({ title: "Usage and resets", message })
        } catch {
          ctx.ui.toast.show({ variant: "error", message: "Usage unavailable. Try /stats." })
        }
      },
    }, {
      id: "neon.lineup", title: "Manage leads and providers", group: "Agent",
      palette: true, slash: { name: "leads", aliases: ["lineup"] },
      async run() {
        try {
          await lineup(ctx)
        } catch (error) {
          ctx.ui.toast.show({ variant: "error", title: "Leads", message: error.message || String(error) })
        }
      },
    }],
  }))
}

const key = model => `${model.providerID}/${model.id}`
const warning = "Auto may send your conversation history to eligible providers and incur fees."

async function lineup(ctx) {
  const { dialog, model, router, toast } = ctx.ui
  const roster = readRoster()
  const models = ctx.data.location.model.list(ctx.location)
  const accounts = ctx.data.location.integration.list(ctx.location)
  const available = models && accounts ? connected(models, accounts) : []
  const online = new Set(available.map(key))
  const active = model.current()
  const current = active && `${active.providerID}/${active.modelID}`
  const leads = Object.entries(roster).map(([alias, item]) => ({
    title: alias, value: "@" + alias, description: key(item),
    category: !models || !accounts ? "Loading" : online.has(key(item)) ? "Connected" : "Disconnected",
    footer: item.auto ? "Auto eligible" : "Manual",
  }))
  const choice = await dialog.select({
    title: current ? `Leads · ${current}` : "Leads",
    current: leads.find(row => row.description === current)?.value,
    options: [
      ...leads,
      { title: "Use Auto routing", value: "auto", category: "Routing" },
      { title: "Add a lead", value: "add", category: "Routing" },
      { title: "Restore default leads", value: "restore", category: "Routing" },
      { title: "Connect or disconnect a provider", value: "provider.connect", category: "OpenCode" },
      { title: "Provider limits and resets", value: "neon.limits", category: "OpenCode" },
      { title: "OpenCode Console limits", value: "usage.show", category: "OpenCode" },
      { title: "Usage statistics", value: "stats.open", category: "OpenCode" },
    ],
  })
  if (!choice) return
  if (["provider.connect", "usage.show", "stats.open", "neon.limits"].includes(choice)) return ctx.keymap.dispatch(choice)

  function save(next, message) {
    saveRoster(next, roster)
    toast.show({ variant: "success", message })
  }
  if (choice === "restore") {
    if (await dialog.confirm({ title: "Replace all leads?", message: `Custom aliases and Auto settings will be lost. ${warning}` }))
      save(defaults, "Restored default leads")
    return
  }
  let alias = choice.startsWith("@") ? choice.slice(1) : choice
  const item = choice.startsWith("@") ? roster[alias] : undefined
  const action = item ? await dialog.select({
    title: `${alias} · ${key(item)}`,
    options: [
      { title: "Use as lead", value: "use", disabled: !online.has(key(item)) },
      { title: "Change model", value: "change", footer: item.auto ? "Resets Auto" : undefined },
      { title: item.auto ? "Exclude from Auto" : "Include in Auto", value: "toggle" },
      { title: "Remove alias", value: "remove" },
    ],
  }) : choice
  if (!action) return
  if (action === "use" || action === "auto") {
    const route = router.current()
    if (route.type !== "session")
      return dialog.alert({ title: "Choose a lead", message: `Say “Switch to ${alias}” in the prompt or open a session first.` })
    await ctx.client.session.command({ sessionID: route.sessionID, name: "lead", text: alias })
    return
  }
  if (action === "toggle") {
    if (!item.auto && !await dialog.confirm({ title: `Include ${alias} in Auto?`, message: warning })) return
    return save({ ...roster, [alias]: { ...item, auto: !item.auto } }, `${alias} · ${item.auto ? "Auto off" : "Re-enable Auto to include this lead"}`)
  }
  if (action === "remove") {
    if (!await dialog.confirm({ title: `Remove ${alias}?`, message: "The provider will stay connected." })) return
    const next = { ...roster }
    delete next[alias]
    return save(next, `Removed ${alias}`)
  }
  if (!available.length)
    return dialog.alert({ title: "No models available", message: "Check /connect or reopen /leads after models load." })
  const picked = await dialog.select({
    title: choice === "add" ? "Choose a connected model" : `Change model for ${alias}`,
    current: item ? key(item) : undefined,
    options: available.map(m => ({ title: m.id, category: m.providerID, value: key(m), description: m.name })),
  })
  if (!picked || (item && key(item) === picked)) return
  if (!item) {
    alias = (await dialog.prompt({ title: "Name this lead", placeholder: "2–24 letters, digits or hyphens" }))?.trim().toLowerCase()
    if (!alias) return
    if (alias === "auto" || Object.hasOwn(roster, alias)) throw new Error("Choose an unused alias.")
  }
  const { providerID, id } = available.find(m => key(m) === picked)
  save({ ...roster, [alias]: { providerID, id, auto: false } }, `Saved ${alias} · Auto off`)
}
