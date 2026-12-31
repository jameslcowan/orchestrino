#!/usr/bin/env node
import { join, delimiter, dirname } from "node:path"
import { homedir } from "node:os"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import { spawn } from "node:child_process"
import { serve } from "./mcp.mjs"
import { routes, report } from "./guard.mjs"
import { teamCommand } from "../core/preferences.mjs"
import { plan, runTeam } from "./team.mjs"
import { preflight, run } from "./opencode.mjs"
import { nativePlan, nativeSwarm } from "./native.mjs"
import { onboarding } from "./onboarding.mjs"

process.env.PATH = [join(homedir(), ".local", "bin"), process.env.PATH, join(homedir(), ".grok", "bin")].filter(Boolean).join(delimiter)

export async function handle(name, args, signal) {
  if (name === "orchestrino_status" && args.walkthrough)
    return onboarding("walkthrough", [], signal)
  if (name === "orchestrino_status" && args.native)
    return nativeSwarm({ chosen: "all" }, { inventory: true }, signal)
  if (name === "orchestrino_team") {
    const message = teamCommand(args.request)
    if (!message) throw Error("Use an explicit team command. Try ‘Show my teams’.")
    return message
  }
  if (name === "orchestrino_run") {
    const native = nativePlan(args.request, args.context)
    if (native) return nativeSwarm(native, args, signal)
    if (args.files !== undefined || args.timeoutSeconds !== undefined || args.label !== undefined)
      throw Error("Use “Run a native swarm to …” with source excerpts, a label or a worker timeout.")
  }
  const task = name === "orchestrino_run" && plan(args.request, args.context)
  const names = task ? [...new Set([task.lead, ...task.workers])] : Object.keys(routes)
  const blocked = await preflight(names, signal)
  if (!task) return report(blocked) + "\nSee the board for quotas. Check paid overages separately. No API-key fallback."
  if (blocked.size) throw Error("No calls made. " + task.reason + "\n" + report(blocked, [...blocked.keys()]))
  if (args.dryRun || task.preview) return "Preview · " + task.workflow + " · lead " + task.lead +
    " · workers " + task.workers.join(", ") +
    " · " + task.workers.length + " workers + 1 lead" +
    (task.workers.includes(task.lead) ? " (" + task.lead + " twice)" : "") + " · no model calls\n" + task.reason
  return runTeam(task, run, signal)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()

async function main() {
  const [command, ...text] = process.argv.slice(2)
  if (command === "mcp") {
    // Preserve existing client registrations. A checkout never overrides an installed tool.
    const app = join(homedir(), ".local/share/orchestrino/app")
    const binary = join(app, "orchestrino")
    if (import.meta.dirname !== join(app,"bridge") || !existsSync(binary)) return serve(handle)
    const env = { ...process.env, PATH:dirname(process.execPath) + delimiter + process.env.PATH }
    const child = spawn(binary, ["mcp"], {stdio:"inherit",env})
    for (const sig of ["SIGINT","SIGTERM","SIGHUP"]) process.once(sig, () => child.kill(sig))
    child.once("error", () => { process.exitCode = 1 })
    child.once("exit", code => { process.exitCode = code ?? 1 })
  }
  else if (["status", "harnesses", "preview", "run", "team", "setup", "doctor", "connect"].includes(command)) {
    try {
      const name = { status: "orchestrino_status", harnesses: "orchestrino_status", team: "orchestrino_team" }[command] || "orchestrino_run"
      if (command === "team") text.unshift("/team")
      const stop = new AbortController()
      for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(name, () => stop.abort())
      const result = ["setup", "doctor", "connect"].includes(command)
        ? await onboarding(command, text, stop.signal)
        : await handle(name, { request: text.join(" "), dryRun: command === "preview", native: command === "harnesses" }, stop.signal)
      if (result) console.log(result)
    } catch (err) {
      console.error(err.message)
      process.exitCode = 1
    }
  } else {
    console.error('Usage: node bridge/index.mjs setup | doctor | connect [client] | mcp | team [options] | status | harnesses | preview "request" | run "request"')
    process.exitCode = 2
  }
}
