#!/usr/bin/env node
import { join, delimiter } from "node:path"
import { homedir } from "node:os"
import { serve } from "./mcp.mjs"
import { routes } from "./guard.mjs"
import { plan, runTeam } from "./team.mjs"
import { preflight, run } from "./opencode.mjs"

process.env.PATH = [join(homedir(), ".local", "bin"), process.env.PATH].filter(Boolean).join(delimiter)

async function handle(name, args, signal) {
  const task = name === "orchestrino_run" && plan(args.request, args.context)
  const names = task ? [...new Set([task.lead, ...task.workers])] : Object.keys(routes)
  const blocked = await preflight(names, signal)
  if (!task) return names.map(n => n + " · " + (blocked.includes(n) ? "blocked" : "subscription sign-in verified")).join("\n") +
    "\nPlan balances and paid overage settings are not visible. No API-key fallback."
  if (blocked.length) throw Error("No calls made. Unverified subscription for " + blocked.join(", ") + ". Check /connect and remove key overrides.")
  if (args.dryRun || task.preview) return "Preview · " + task.workflow + " · lead " + task.lead +
    " · workers " + task.workers.join(", ") + " · no model calls"
  return runTeam(task, run, signal)
}

const [command, ...text] = process.argv.slice(2)
if (command === "mcp") serve(handle)
else if (["status", "preview", "run"].includes(command)) {
  try {
    const name = command === "status" ? "orchestrino_status" : "orchestrino_run"
    console.log(await handle(name, { request: text.join(" "), dryRun: command === "preview" }, new AbortController().signal))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
} else {
  console.error('Usage: node bridge/index.mjs mcp | status | preview "request" | run "request"')
  process.exitCode = 2
}
