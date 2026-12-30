#!/usr/bin/env node
import { join, delimiter } from "node:path"
import { homedir } from "node:os"
import { serve } from "./mcp.mjs"
import { routes, report } from "./guard.mjs"
import { teamCommand } from "../core/preferences.mjs"
import { plan, runTeam } from "./team.mjs"
import { preflight, run } from "./opencode.mjs"
import { nativePlan, nativeSwarm } from "./native.mjs"

process.env.PATH = [join(homedir(), ".local", "bin"), process.env.PATH].filter(Boolean).join(delimiter)

async function handle(name, args, signal) {
  if (name === "orchestrino_team") {
    const message = teamCommand(args.request)
    if (!message) throw Error("Use an explicit team command. Try ‘Show my teams’.")
    return message
  }
  if (name === "orchestrino_run") {
    const native = nativePlan(args.request, args.context)
    if (native) return nativeSwarm(native, args, signal)
    if (args.files !== undefined) throw Error("Source excerpts require a native swarm.")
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

const [command, ...text] = process.argv.slice(2)
if (command === "mcp") serve(handle)
else if (["status", "preview", "run", "team"].includes(command)) {
  try {
    const name = { status: "orchestrino_status", team: "orchestrino_team" }[command] || "orchestrino_run"
    if (command === "team") text.unshift("/team")
    console.log(await handle(name, { request: text.join(" "), dryRun: command === "preview" }, new AbortController().signal))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
} else {
  console.error('Usage: node bridge/index.mjs mcp | team [options] | status | preview "request" | run "request"')
  process.exitCode = 2
}
