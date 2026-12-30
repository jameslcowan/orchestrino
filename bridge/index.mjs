#!/usr/bin/env node
import { join, delimiter } from "node:path"
import { homedir } from "node:os"
import { serve } from "./mcp.mjs"
import { routes } from "./guard.mjs"
import { teamCommand } from "../core/preferences.mjs"
import { plan, runTeam } from "./team.mjs"
import { preflight, run } from "./opencode.mjs"

process.env.PATH = [join(homedir(), ".local", "bin"), process.env.PATH].filter(Boolean).join(delimiter)

async function handle(name, args, signal) {
  if (name === "orchestrino_team") {
    const message = teamCommand(args.request)
    if (!message) throw Error("Use an explicit team command. Try ‘Show my teams’.")
    return message
  }
  const task = name === "orchestrino_run" && plan(args.request, args.context)
  const names = task ? [...new Set([task.lead, ...task.workers])] : Object.keys(routes)
  const blocked = await preflight(names, signal)
  if (!task) return names.map(n => n + " · " + (blocked.includes(n) ? "blocked" : "subscription sign-in verified")).join("\n") +
    "\nPlan balances and paid overage settings are not visible. No API-key fallback."
  if (blocked.length) throw Error("No calls made. Unverified subscription for " + blocked.join(", ") + ". Check /connect and remove key overrides.")
  if (args.dryRun || task.preview) return "Preview · " + task.workflow + " · lead " + task.lead +
    " · workers " + task.workers.join(", ") +
    (task.excluded.length ? " · excluded " + task.excluded.join(", ") : "") +
    " · " + task.workers.length + " workers + 1 lead" +
    (task.workers.includes(task.lead) ? " (" + task.lead + " twice)" : "") + " · no model calls"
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
