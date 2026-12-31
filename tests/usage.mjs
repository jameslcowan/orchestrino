import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

const script = new URL("../plugins/neon-requests/usage.mjs", import.meta.url).href
const secret = "private@example.test"
const run = (t, tools) => {
  // The temporary PATH prevents tests from reaching real accounts, even if a CLI is missing.
  const dir = mkdtempSync(join(tmpdir(), "neon-usage-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(dir, name), "#!" + process.execPath + "\n" + body, { mode: 0o700 })
  }
  const result = spawnSync(process.execPath, ["--input-type=module","-e",`import {snapshot} from ${JSON.stringify(script)}; console.log(await snapshot())`], {
    env: { PATH: dir, HOME: dir, TZ: "UTC" }, encoding: "utf8", timeout: 8500,
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0)
  assert.equal(result.stderr, "")
  assert.ok(!result.stdout.includes(secret) && !result.stdout.includes(dir))
  return result.stdout
}
const json = value => "console.log(" + JSON.stringify(JSON.stringify(value)) + ")"
const codex = result => `
  const assert = require("node:assert/strict")
  assert.deepEqual(process.argv.slice(2), ["app-server", "--stdio"])
  const methods = ["initialize", "initialized", "account/rateLimits/read"]
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const request = JSON.parse(line)
    assert.equal(request.method, methods.shift())
    if (request.method === "initialized") return
    console.log(JSON.stringify({method:"notification", params:{account:"${secret}"}}))
    console.log(JSON.stringify({id:request.id, result: request.method === "initialize" ? {} : ${JSON.stringify(result)}}))
  })
`

test("sums effort variants, reads only plan metadata, and formats both reset formats", t => {
  const row = { model: { providerID: "openai", id: "gpt-6" }, steps: 3,
    tokens: { input: 100, output: 50, reasoning: 30, cache: { read: 15, write: 5 } } }
  const output = run(t, {
    opencode: 'if(process.argv.slice(2).join(" ") !== "stats --days 7 --models --cost --json")process.exit(1);' +
      json({ models: [row, { ...row, model: { ...row.model, variant: "high" } }] }),
    grok: 'if(process.argv.slice(2).join(" ") !== "usage --json")process.exit(1);' +
      json({ status: "ok", period: "weekly", usedPercent: 42.5, resetsAt: "2030-01-01T00:00:00Z", plan: secret }),
    codex: codex({ rateLimitsByLimitId: { codex: {
      primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1893456000 },
      secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: null },
    } } }),
  })
  assert.match(output, /openai\/gpt-6\s+400 tokens\s+6 steps/)
  assert.match(output, /Codex 5h\s+75% left.*2030-01-01 00:00 UTC/)
  assert.match(output, /Codex 7d\s+100% left.*reset unknown/)
  assert.match(output, /Grok weekly\s+57.5% left.*2030-01-01 00:00 UTC/)
})

test("private labels, incomplete fields and native errors stay out of the report", t => {
  const output = run(t, {
    opencode: json({ models: [{ model: { providerID: secret, id: "/home/private/code" } }] }),
    codex: codex({ rateLimits: { primary: { usedPercent: null, resetsAt: "invalid" } } }),
    grok: json({ status: "failed", usedPercent: 100, error: secret }),
  })
  assert.doesNotMatch(output, /% left|\/home\/private|1970-/)
  assert.match(output, /unknown tokens\s+unknown steps/)
  assert.match(output, /Codex\s+unknown.*reset unknown/)
  assert.match(output, /Grok\s+unknown/)
})

test("missing executables, malformed JSON and silent servers degrade independently", t => {
  const output = run(t, { codex: "setInterval(() => {}, 1000)", grok: "console.error('" + secret + "'); console.log('bad')" })
  assert.match(output, /OpenCode.*\n\s+unknown/)
  assert.match(output, /Codex\s+unknown/)
  assert.match(output, /Grok\s+unknown/)
})

test("incomplete quota read fills missing plans without overwriting good data", t => {
  const output = run(t, {
    opencode: 'const read = process.argv[4] || "";' +
      'const w = left => [{period:"monthly",source:"Test",left,reset:1893456000000}];' +
      'if (read.includes(".lead.")) console.log(JSON.stringify({output:{neon:w(78),grok:[],copilot:[]}}));' +
      'if (read.includes(".bridge.")) console.log(JSON.stringify({output:{neon:w(99),grok:w(45),copilot:w(65)}}));',
  })
  assert.match(output, /Neon monthly\s+78% left/)
  assert.match(output, /Grok monthly\s+45% left/)
  assert.match(output, /Copilot monthly\s+65% left/)
})
