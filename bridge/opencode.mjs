import { execFile } from "node:child_process"
import { mkdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { setTimeout as wait } from "node:timers/promises"
import { join } from "node:path"
import { checkRoute, routes } from "./guard.mjs"
import { claudeLogin } from "./login.mjs"

const agent = "orchestrino-worker"
// Do not inherit per-repository prompts, plugins, credentials or permissions.
const directory = join(homedir(), ".local", "share", "orchestrino", "briefs")

function cli(args, signal, prompt = "") {
  return new Promise((resolve, reject) => {
    const child = execFile("opencode", args, {
      cwd: directory, signal, timeout: prompt ? 150000 : 12000, maxBuffer: 8 << 20,
    }, (error, output) => {
      if (error) reject(Error("OpenCode request failed or timed out. Check the local service, authentication and limits. No fallback."))
      else resolve(output)
    })
    child.stdin.on("error", () => {})
    child.stdin.end(prompt)
  })
}

async function list(resource, signal) {
  const url = "/api/" + resource + "?location%5Bdirectory%5D=" + encodeURIComponent(directory)
  const output = await cli(["api", "GET", url], signal)
  try {
    const { data, location } = JSON.parse(output)
    if (location.directory === realpathSync(directory) && Array.isArray(data)) return data
  } catch {}
  throw Error("Unverified OpenCode " + resource + " catalog.")
}

export async function preflight(names, signal) {
  if (Object.keys(process.env).some(k => process.env[k] && /^OPENCODE_(SERVER|CONFIG)/.test(k)))
    throw Error("Refusing OpenCode server or configuration overrides.")
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  // A cold service can report an empty catalog during plugin registration.
  let agents, commands
  for (const delay of [0, 600, 1200, 1800]) {
    if (delay) await wait(delay, undefined, { signal })
    ;[agents, commands] = await Promise.all(["agent", "command"].map(r => list(r, signal)))
    if (agents.some(a => a.id === agent) && commands.some(c => c.name === "orchestrino-check")) break
  }
  const worker = agents.find(a => a.id === agent)
  if (!commands.some(c => c.name === "orchestrino-check") || worker?.mode !== "primary" ||
      worker.model || !worker.permissions?.some(p => p.action === "*" && p.resource === "*" && p.effect === "deny"))
    throw Error("Missing Orchestrino worker or guard. Reinstall the bridge and reload OpenCode.")
  if (agents.some(a => a.id === "compaction" && a.model))
    throw Error("Disable the custom OpenCode compaction model before using Orchestrino.")
  const [providers, models, integrations, login] = await Promise.all([
    ...["provider", "model", "integration"].map(r => list(r, signal)),
    names.includes("claude") ? claudeLogin() : null,
  ])
  const blocked = []
  for (const name of names) {
    try { checkRoute(name, { models, providers, integrations }, process.env, login) }
    catch { blocked.push(name) }
  }
  return blocked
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
