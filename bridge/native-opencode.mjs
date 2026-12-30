import { isAbsolute } from "node:path"
import { routes } from "./guard.mjs"
import { cli, list, preflight } from "./opencode.mjs"

const agent = "orchestrino-reader"
const tools = ["read", "glob", "grep"]

export async function preflightOpenCode(signal, directory) {
  const blocked = await preflight(["neon"], signal, directory)
  if (blocked.size) throw Error("OpenCode · " + blocked.get("neon"))
  const readers = (await list("agent", signal, directory)).filter(a => a.id === agent)
  const reader = readers[0]
  // OpenCode prepends its default rules. Only the three file tools may be
  // enabled after our blanket deny, even if user settings add more rules.
  const rules = Array.isArray(reader?.permissions) ? reader.permissions : []
  const deny = rules.findLastIndex(p => p?.action === "*" && p.resource === "*" && p.effect === "deny")
  const enabled = rules.slice(deny + 1).filter(p => p?.effect !== "deny")
  if (readers.length !== 1 || reader.mode !== "primary" || reader.model || reader.steps !== 12 ||
      deny < 0 || enabled.length !== tools.length || !tools.every(action =>
        enabled.some(p => p?.action === action && p.resource === "*" && p.effect === "allow")) ||
      Object.values(reader.request ?? {}).some(v => Object.keys(v ?? {}).length))
    throw Error("Missing or modified Orchestrino reader. Reinstall the bridge and reload OpenCode.")
}

// Never relay tool output, intermediate commentary or errors to the lead.
function finalText(output) {
  let text = ""
  let done = false
  for (const line of output.split("\n")) {
    if (!line.trim()) continue
    const { type, part } = JSON.parse(line)
    if (done) throw Error()
    if (type === "step_start") text = ""
    else if (type === "text" && typeof part?.text === "string") text += part.text
    else if (type === "tool_use" && tools.includes(part?.tool) && part.state?.status === "completed") continue
    else if (type === "step_finish" && part?.reason === "tool-calls") text = ""
    else if (type === "step_finish" && part?.reason === "stop") done = true
    else throw Error()
  }
  if (!done || !text.trim()) throw Error()
  return text.trim()
}

export async function runOpenCode({ prompt, directory, signal }) {
  if (!directory || !isAbsolute(directory) || typeof prompt !== "string" || !prompt.trim())
    throw Error("OpenCode needs a staged directory and a task.")
  signal?.throwIfAborted()
  const { providerID, id } = routes.neon
  try {
    const output = await cli(["run", "--archived", "--format", "json", "--agent", agent,
      "--title", "Orchestrino · neon", "--model", providerID + "/" + id + "#medium"],
      signal, "Orchestrino read-only assignment.\n" + prompt, directory)
    return finalText(output)
  } catch {
    signal?.throwIfAborted()
    throw Error("OpenCode did not complete its read-only task. No retry or fallback attempted.")
  }
}
