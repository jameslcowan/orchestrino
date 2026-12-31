import { homedir } from "node:os"
import { execFile, spawn } from "node:child_process"
import { createInterface } from "node:readline"

import { claudeQuota } from "./quota-claude.mjs"

const timeout = 4500
function parse(text) {
  try { return JSON.parse(text) } catch { return null }
}

// Never echo subprocess diagnostics, account metadata or raw protocol frames.
function readJson(program, args, deadline = timeout) {
  return new Promise(resolve => {
    const child = execFile(program, args, { timeout: deadline, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, cwd: homedir(), windowsHide: true },
      (error, stdout) => resolve(error ? null : parse(stdout)))
    child.stdin.on("error", () => {})
    child.stdin.end()
  })
}

function codexLimits() {
  return new Promise(resolve => {
    const child = spawn("codex", ["app-server", "--stdio"], { stdio: ["pipe", "pipe", "ignore"], cwd: homedir(), windowsHide: true })
    const lines = createInterface({ input: child.stdout })
    const timer = setTimeout(() => finish(null), timeout)
    let done = false
    function finish(result) {
      if (done) return
      done = true
      clearTimeout(timer)
      lines.close()
      child.stdin.destroy()
      child.stdout.destroy()
      child.kill()
      child.unref()
      resolve(result)
    }
    const unavailable = () => finish(null)
    child.once("error", unavailable)
    child.once("close", unavailable)
    child.stdin.once("error", unavailable)
    lines.once("error", unavailable)
    const send = message => child.stdin.write(JSON.stringify(message) + "\n")
    let ready = false
    lines.on("line", line => {
      const reply = parse(line)
      if (!reply || reply.method || reply.id !== (ready ? 2 : 1)) return
      if (reply.error || !reply.result) return unavailable()
      if (ready) return finish(reply.result.rateLimitsByLimitId?.codex ?? reply.result.rateLimits)
      ready = true
      send({ method: "initialized" })
      send({ id: 2, method: "account/rateLimits/read" })
    })
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "neon_usage", version: "1.0.0" } } })
  })
}

const valid = n => Number.isFinite(n) && n >= 0
const number = n => valid(n) ? n.toLocaleString("en-US") : "unknown"
const label = s => typeof s === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(s) ? s : "(custom)"

function total(t) {
  const tokens = [t?.input, t?.output, t?.reasoning, t?.cache?.read, t?.cache?.write]
  return tokens.every(valid) ? tokens.reduce((a, b) => a + b, 0) : NaN
}

function breakdown(stats) {
  if (!Array.isArray(stats?.models)) return null
  const totals = new Map()
  for (const row of stats.models) {
    const key = label(row?.model?.providerID) + "/" + label(row?.model?.id)
    const sum = totals.get(key) ?? { tokens: 0, steps: 0 }
    sum.tokens += total(row?.tokens)
    sum.steps += valid(row?.steps) ? row.steps : NaN
    totals.set(key, sum)
  }
  return totals
}

function activity(totals) {
  if (!totals) return ["  unknown"]
  if (!totals.size) return ["  No recorded activity"]
  const width = Math.max(...Array.from(totals.keys(), key => key.length))
  return Array.from(totals, ([key, sum]) =>
    "  " + key.padEnd(width) + "  " + number(sum.tokens).padStart(12) + " tokens  " + number(sum.steps).padStart(6) + (sum.steps === 1 ? " step" : " steps"))
}

function windowLabel(minutes) {
  if (!valid(minutes) || !minutes) return ""
  if (minutes % 1440 === 0) return minutes / 1440 + "d"
  return minutes % 60 ? minutes + "m" : minutes / 60 + "h"
}

function quota(period, limit) {
  const used = limit?.usedPercent
  const reset = limit?.resetsAt
  const when = new Date(valid(reset) && reset > 0 ? reset * 1000 : typeof reset === "string" ? Date.parse(reset) : NaN)
  return { period, left: valid(used) && used <= 100 ? Math.max(0, 100 - used) : null, reset: when.getTime() || null }
}

function describe(name, { period, left, reset }, compact) {
  const remaining = valid(left) ? number(left) + "% left" : "unknown"
  const stamp = reset ? new Date(reset).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "unknown"
  const heading = [name, period].filter(Boolean).join(" ")
  if (compact) return "  " + heading.padEnd(17) + remaining + "\n                   Reset " + stamp
  return "  " + heading.padEnd(17) + remaining + "  ·  reset " + stamp
}

async function grokWindows() {
  const data = await readJson("grok", ["usage", "--json"])
  if (data?.status !== "ok" || data.partialFailure) return []
  const period = ["weekly", "monthly"].includes(data.period) ? data.period : ""
  return [{ ...quota(period, data), source: "Grok CLI" }]
}

// Both installers expose the same read-only method. A server callback obtains
// account data, the client receives percentages and reset times only.
export async function connectedPlans() {
  const plans = { neon: [], grok: [], copilot: [] }
  for (const plugin of ["lead", "bridge"]) {
    const url = "/api/rpc/orchestrino." + plugin + ".limits/read"
    const reply = await readJson("opencode", ["api", "POST", url, "--data", '{"input":{}}'], 7500)
    const limits = reply?.output
    if (!limits) continue
    // A cold plugin can return empty arrays before logins finish loading.
    // Keep good readings and fill only gaps from the other local plugin.
    for (const id of Object.keys(plans))
      if (!plans[id].length && Array.isArray(limits[id])) plans[id] = limits[id]
    if (Object.values(plans).every(rows => rows.length)) break
  }
  return plans
}

export async function usageData() {
  const [stats, codex, claude, plans] = await Promise.all([
    readJson("opencode", ["stats", "--days", "7", "--models", "--cost", "--json"]),
    codexLimits(), claudeQuota(), connectedPlans(),
  ])
  const windows = [codex?.primary, codex?.secondary].filter(Boolean)
  return {
    tokens: total(stats?.tokens), steps: valid(stats?.steps) ? stats.steps : null, models: breakdown(stats),
    gpt: windows.map(w => ({ ...quota(windowLabel(w.windowDurationMins), w), source: "Codex CLI" })),
    neon: plans.neon, claude, grok: plans.grok.length ? plans.grok : await grokWindows(), copilot: plans.copilot,
  }
}

const accounts = [
  ["neon", "Neon", "check Google AI Ultra in OpenCode"],
  ["gpt", "Codex", "try /status in Codex"],
  ["claude", "Claude", "try /usage in Claude Code"],
  ["grok", "Grok", "check xAI in OpenCode or /usage in Grok"],
  ["copilot", "Copilot", "check Copilot in OpenCode"],
]

export async function snapshot({ compact = false } = {}) {
  const stats = await usageData()
  const rows = ["Subscription limits · resets in UTC"]
  for (const [id, label, help] of accounts) {
    const windows = stats[id]
    if (!windows.length) rows.push("  " + label.padEnd(17) + "unknown · " + help)
    for (const limit of windows) {
      rows.push(describe(label, limit, compact))
      if (limit.detail && !compact) rows.push("                   " + limit.detail)
    }
    if (windows.length && !compact) rows.push("                   Source · " + windows[0].source)
  }
  rows.push("Codex and Claude use their native CLI accounts.", "", "OpenCode · last 7 days · includes cached tokens")
  if (compact) rows.push("  " + number(stats.tokens) + " tokens · " + number(stats.steps) + " steps · /stats")
  else rows.push(...activity(stats.models))
  return rows.join("\n")
}
