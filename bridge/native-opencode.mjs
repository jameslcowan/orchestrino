import { isAbsolute } from "node:path"
import { createInterface } from "node:readline"
import { routes } from "./guard.mjs"
import { cli, list, preflight } from "./opencode.mjs"

const agent = "orchestrino-reader"
const tools = ["read", "glob", "grep"]

// Drop only our temporary location before removing the directory. Otherwise
// the shared service attempts to reopen a missing path on its next reload.
export async function releaseOpenCode(directory) {
  const query = "?location%5Bdirectory%5D=" + encodeURIComponent(directory)
  await cli(["api", "DELETE", "/api/debug/location" + query], AbortSignal.timeout(3000), "", directory)
}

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

// The CLI can exit before printing the final message. Recover only visible text
// from this exact isolated session. Do not re-prompt or resume the model.
export async function recoverOpenCode(session, directory, onText) {
  if (!onText || !/^ses_[A-Za-z0-9_-]+$/.test(session)) return
  const signal = AbortSignal.timeout(4000)
  const read = async suffix => JSON.parse(await cli(["api", "GET", "/api/session/" + session + suffix], signal, "", directory)).data
  const info = await read("")
  if (info?.id !== session || info.location?.directory !== directory || info.agent !== agent || info.parentID || info.fork ||
      info.model?.providerID !== routes.neon.providerID || info.model.id !== routes.neon.id) return
  const [answer] = await read("/message?type=assistant&order=desc&limit=1")
  if (answer?.type !== "assistant" || answer.agent !== agent || answer.model?.providerID !== info.model.providerID ||
      answer.model.id !== info.model.id || answer.content.some(p => p.type === "tool")) return
  const text = answer.content.filter(p => p.type === "text" && typeof p.text === "string").map(p => p.text).join("")
  if (text.trim()) onText(text)
}

export async function runOpenCode({ prompt, directory, signal, onText }) {
  if (!directory || !isAbsolute(directory) || typeof prompt !== "string" || !prompt.trim())
    throw Error("OpenCode needs a staged directory and a task.")
  signal?.throwIfAborted()
  const { providerID, id } = routes.neon
  let session
  function observe(stream) {
    createInterface({ input: stream }).on("line", line => {
      if (session) return
      try {
        const e = JSON.parse(line)
        session = e.sessionID ?? e.part?.sessionID
      } catch {}
    })
  }
  try {
    const output = await cli(["run", "--archived", "--format", "json", "--agent", agent,
      "--title", "Orchestrino · neon", "--model", providerID + "/" + id + "#medium"],
      signal, "Orchestrino read-only assignment.\n" + prompt, directory, observe)
    return finalText(output)
  } catch {
    await recoverOpenCode(session, directory, onText).catch(() => {})
    signal?.throwIfAborted()
    throw Error("OpenCode did not complete its read-only task. No retry or fallback attempted.")
  }
}
