import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"

// Private to this OpenCode installation. Never look up model choices in a project's files.
const settings = new URL("../../opencode-leads.json", import.meta.url)
export const defaults = {
  neon: { providerID: "google-ai-plan", id: "gemini-4-neon", auto: true },
  gpt: { providerID: "openai", id: "gpt-6.3-astra", auto: true },
  claude: { providerID: "claude-agent", id: "opus", auto: true },
  grok: { providerID: "xai", id: "grok-4.7", auto: true },
  copilot: { providerID: "github-copilot", id: "gpt-5.3-codex", auto: false },
}
const reserved = new Set(["auto", "automatic", "off", "status", "good", "bad", "reset", "opus", "gemini", "codex", "chatgpt", "constructor", "prototype", "co-pilot", "githubcopilot", "chat-gpt"])
const identifier = value => typeof value === "string" && /^[a-z0-9_][a-z0-9_.:@/+~-]{0,199}$/i.test(value)

function checked(roster) {
  if (!roster || Array.isArray(roster) || typeof roster !== "object") throw new Error("Invalid lead settings")
  for (const [name, model] of Object.entries(roster)) {
    if (!/^[a-z][a-z0-9-]{1,23}$/.test(name) || reserved.has(name)) {
      throw new Error("Choose a unique lowercase name of 2–24 letters, digits or hyphens.")
    }
    if (!identifier(model?.providerID) || !identifier(model.id) || typeof model.auto !== "boolean" ||
        Object.keys(model).length !== 3) throw new Error("Invalid model selection for " + name)
  }
  return roster
}

export function readRoster(url = settings) {
  try {
    return checked(JSON.parse(readFileSync(url, "utf8")))
  } catch (err) {
    if (err.code === "ENOENT") return structuredClone(defaults)
    throw new Error("Check opencode-leads.json. " + (err instanceof SyntaxError ? "Invalid JSON" : err.message))
  }
}

export function saveRoster(next, previous, url = settings) {
  checked(next)
  const temp = new URL("." + randomUUID() + ".tmp", url)
  writeFileSync(temp, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 })
  try {
    if (JSON.stringify(readRoster(url)) !== JSON.stringify(previous)) throw new Error("Leads changed. Reopen /leads.")
    renameSync(temp, url)
  } catch (err) {
    unlinkSync(temp)
    throw err
  }
}

// Recheck the active sign-in before each switch. Login method cannot guarantee a zero bill.
export function connected(models, integrations) {
  const active = new Set()
  for (const info of integrations) {
    const auth = info?.connections?.[0]
    if (info?.experimental?.status || auth?.type !== "credential" || auth.status?.status === "needs_auth") continue
    if (["oauth", "external"].includes(auth.method)) active.add(info.id)
  }
  return models.filter(m => m.enabled && active.has(m.providerID) &&
    !m.settings?.apiKey && !m.settings?.authToken && !Object.keys(m.headers ?? {}).some(
      key => /^(?:authorization|x-api-key|api-key)$/i.test(key)))
}
