import { execFile } from "node:child_process"
import { homedir } from "node:os"

// Claude Code's experimental SDKControlGetUsageRequest. Send only a control
// frame, never a prompt. Leave authentication to Claude Code and skip its
// optional scan of seven days of local transcripts.
const query = { type: "control_request", request_id: "limits",
  request: { subtype: "get_usage", skip_behaviors: true } }
const flags = ["-p", "--safe-mode", "--no-session-persistence", "--strict-mcp-config",
  "--setting-sources", "", "--tools", "", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
const valid = n => Number.isFinite(n) && n >= 0 && n <= 100

function windows(data) {
  const limits = data?.rate_limits
  if (!limits || data.rate_limits_available !== true || !data.subscription_type) return []
  const rows = []
  function add(period, w) {
    if (!w || rows.some(row => row.period === period)) return
    // The rounded field is authoritative for a hard limit, even when
    // utilization_precise is just below 100.
    const used = w.utilization === 100 || !valid(w.utilization_precise) ? w.utilization : w.utilization_precise
    const left = valid(used) ? Math.round((100 - used) * 10) / 10 : null
    const stamp = typeof w.resets_at === "string" && /^\d{4}-\d\d-\d\dT/.test(w.resets_at)
      ? Date.parse(w.resets_at) : null
    const reset = stamp > 0 ? stamp : null
    if (left !== null || reset !== null) rows.push({ period, left, reset, source: "Claude Code" })
  }
  add("5h", limits.five_hour)
  add("7d", limits.seven_day)
  add("Opus 7d", limits.seven_day_opus)
  add("Sonnet 7d", limits.seven_day_sonnet)
  add("OAuth apps 7d", limits.seven_day_oauth_apps)
  if (Array.isArray(limits.model_scoped)) for (const model of limits.model_scoped) {
    if (["Fable", "Haiku", "Opus", "Sonnet"].includes(model?.display_name))
      add(model.display_name + " 7d", model)
  }
  return rows
}

export async function claudeQuota() {
  return new Promise(resolve => {
    const options = { cwd: homedir(), timeout: 4500, killSignal: "SIGKILL", maxBuffer: 512 * 1024, windowsHide: true }
    const child = execFile("claude", flags, options, (error, stdout) => {
      if (!error) for (const line of stdout.split("\n")) {
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        const r = msg?.response
        if (msg?.type === "control_response" && r?.request_id === query.request_id && r.subtype === "success")
          return resolve(windows(r.response))
      }
      resolve([])
    })
    child.stdin.on("error", () => resolve([]))
    child.stdin.end(JSON.stringify(query) + "\n")
  }).catch(() => [])
}
