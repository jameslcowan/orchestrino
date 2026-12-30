import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

const moduleURL = new URL("../plugins/neon-requests/quota-claude.mjs", import.meta.url)
const reset = "2030-01-01T03:00:00.000000+03:00"
const secret = "private@example.test"
function collect(t, data, subtype = "success") {
  const dir = mkdtempSync(join(tmpdir(), "claude-quota-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mock = `#!${process.execPath}
    const assert = require("node:assert/strict")
    assert.ok(process.argv.includes("--safe-mode") && process.argv.includes("--no-session-persistence"))
    const query = JSON.parse(require("node:fs").readFileSync(0,"utf8"))
    assert.equal(query.type, "control_request")
    assert.deepEqual(query.request, {subtype:"get_usage",skip_behaviors:true})
    console.error("${secret}")
    console.log("diagnostic noise")
    console.log(JSON.stringify({type:"system",name:"${secret}"}))
    console.log(JSON.stringify({type:"control_response",response:{
      request_id:query.request_id,subtype:"${subtype}",response:${JSON.stringify(data)},error:"${secret}"}}))
  `
  writeFileSync(join(dir, "claude"), mock, { mode: 0o700 })
  const output = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { claudeQuota } from "${moduleURL}"; console.log(JSON.stringify(await claudeQuota()))`],
  { env: { PATH: dir, HOME: dir }, encoding: "utf8", timeout: 6500 })
  assert.equal(output.status, 0)
  assert.equal(output.stderr, "")
  assert.ok(!output.stdout.includes(secret))
  return JSON.parse(output.stdout)
}

test("Claude requests only plan usage, handles precise percentages and keeps a hard limit at zero", t => {
  const rows = collect(t, { subscription_type: "max", rate_limits_available: true, rate_limits: {
    five_hour: { utilization: 41, utilization_precise: 41.2, resets_at: reset },
    seven_day: { utilization: 100, utilization_precise: 99.9, resets_at: reset },
    seven_day_opus: { utilization: 0, resets_at: null },
    model_scoped: [{ display_name: "Fable", utilization: 6 }, { display_name: "Opus", utilization: 25 },
      { display_name: secret, utilization: 13 }],
    extra_usage: { used_credits: 123 },
  } })
  assert.deepEqual(rows, [
    { period: "5h", left: 58.8, reset: 1893456000000, source: "Claude Code" },
    { period: "7d", left: 0, reset: 1893456000000, source: "Claude Code" },
    { period: "Opus 7d", left: 100, reset: null, source: "Claude Code" },
    { period: "Fable 7d", left: 94, reset: null, source: "Claude Code" },
  ])
})

test("Claude omits unavailable and invalid numbers and ignores control errors", t => {
  const data = { subscription_type: "max", rate_limits_available: true, rate_limits: {
    five_hour: { utilization: null, resets_at: reset }, seven_day: { utilization: 125, resets_at: "0" },
  } }
  assert.deepEqual(collect(t, data), [{ period: "5h", left: null, reset: 1893456000000, source: "Claude Code" }])
  assert.deepEqual(collect(t, { ...data, rate_limits_available: false }), [])
  assert.deepEqual(collect(t, data, "error"), [])
})
