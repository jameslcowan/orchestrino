import { execFile } from "node:child_process"
import { mkdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { setTimeout as wait } from "node:timers/promises"
import { join } from "node:path"
import { diagnostics, routes } from "./guard.mjs"
import { claudeLogin } from "./login.mjs"
import { deadline } from "./results.mjs"

const agent = "orchestrino-worker"
// Do not inherit per-repository prompts, plugins, credentials or permissions.
const directory = join(homedir(), ".local", "share", "orchestrino", "briefs")

export function cli(args, signal, prompt = "", cwd = directory, observe) {
  return new Promise((resolve, reject) => {
    // The OpenCode service can receive the client's environment. Staged readers
    // need CLI discovery and service paths only, never arbitrary host secrets.
    const env = cwd === directory ? process.env : Object.fromEntries(
      Object.entries(process.env).filter(([k]) => /^(HOME|PATH|LANG|XDG_(CONFIG|CACHE|DATA|STATE|RUNTIME)_(HOME|DIR))$/.test(k)))
    const child = execFile("opencode", args, {
      cwd, env, signal, timeout: !prompt ? 12000 : cwd === directory ? deadline() : 0, maxBuffer: 8 << 20,
    }, (error, output) => {
      if (error?.code === "ENOENT") reject(Error("OpenCode unavailable. Check that opencode is on the client's PATH."))
      else if (error) reject(Error("OpenCode request failed or timed out. Run opencode reload and check the local service."))
      else resolve(output)
    })
    observe?.(child.stdout)
    child.stdin.on("error", () => {})
    child.stdin.end(prompt)
  })
}

export async function list(resource, signal, cwd = directory) {
  const url = "/api/" + resource + "?location%5Bdirectory%5D=" + encodeURIComponent(cwd)
  const output = await cli(["api", "GET", url], signal, "", cwd)
  try {
    const { data, location } = JSON.parse(output)
    if (location.directory === realpathSync(cwd) && Array.isArray(data) && data.every(Boolean)) return data
  } catch {}
  throw Error("Unverified OpenCode " + resource + " catalog. Run opencode reload and check the supported OpenCode version.")
}

export async function preflight(names, signal, cwd = directory) {
  if (Object.keys(process.env).some(k => process.env[k] && /^OPENCODE_(SERVER|CONFIG)/.test(k)))
    throw Error("OpenCode override detected. Clear OPENCODE_SERVER* and OPENCODE_CONFIG* in the client environment and restart it.")
  try { if (cwd === directory) mkdirSync(directory, { recursive: true, mode: 0o700 }) }
  catch { throw Error("Cannot open the private worker directory. Check permissions under ~/.local/share/orchestrino.") }
  // A cold service can report an empty catalog during plugin registration.
  let agents, commands
  for (const delay of [0, 600, 1200, 1800]) {
    if (delay) await wait(delay, undefined, { signal })
    ;[agents, commands] = await Promise.all(["agent", "command"].map(r => list(r, signal, cwd)))
    if (agents.some(a => a.id === agent) && commands.some(c => c.name === "orchestrino-check")) break
  }
  const worker = agents.find(a => a.id === agent)
  if (!commands.some(c => c.name === "orchestrino-check") || worker?.mode !== "primary" ||
      worker.model || !Array.isArray(worker.permissions) || !worker.permissions.every(Boolean) ||
      !worker.permissions.some(p => p.action === "*" && p.resource === "*" && p.effect === "deny"))
    throw Error("Missing Orchestrino worker or guard. Reinstall the bridge and reload OpenCode.")
  if (agents.some(a => a.id === "compaction" && a.model))
    throw Error("Disable the custom OpenCode compaction model before using Orchestrino.")
  // On reload, commands can appear before any accounts. Re-read only catalog
  // metadata once in that case. Never retry a model request or a rejected login.
  const catalog = () => Promise.all(["provider", "model", "integration"].map(r => list(r, signal, cwd)))
  const [initial, login] = await Promise.all([catalog(), names.includes("claude") ? claudeLogin() : null])
  const ready = initial[2].some(i => i.connections?.length)
  if (!ready) await wait(1000, undefined, { signal })
  const [providers, models, integrations] = ready ? initial : await catalog()
  return diagnostics(names, { models, providers, integrations }, process.env, login)
}

export function result(output) {
  let text = ""
  let finished = false
  for (const line of output.split("\n")) {
    if (!line.trim()) continue
    const event = JSON.parse(line)
    if (finished) throw Error("Unexpected extra step.")
    if (event.type === "text" && typeof event.part?.text === "string") text += event.part.text
    else if (event.type === "step_finish") {
      if (event.part?.reason !== "stop") throw Error("Unexpected termination.")
      finished = true
    }
    else if (event.type === "tool_use" || event.type === "error") throw Error("Worker failed.")
  }
  if (!finished || !text.trim()) throw Error("Incomplete response.")
  return text.trim()
}

export async function run(name, prompt, signal, effort) {
  const { providerID, id } = routes[name]
  const model = providerID + "/" + id + (effort ? "#" + effort : "#medium")
  try {
    return result(await cli(["run", "--archived", "--format", "json", "--agent", agent,
      "--title", "Orchestrino · " + name, "--model", model], signal, prompt))
  } catch {
    throw Error(name + " did not complete. Check the archived OpenCode session. Stopped without retry or fallback.")
  }
}
