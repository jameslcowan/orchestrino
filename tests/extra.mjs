import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { extra } from "../bridge/extra.mjs"

const plan = { isUnifiedBillingUser: true, creditUsagePercent: 20, prepaidBalance: { val: 0 } }
const billing = changes => JSON.stringify({ config: { ...plan, ...changes }, subscription_tier: "SuperGrok Plus" })

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "orchestrino-native-"))
  const before = process.env
  const oldHome = before.HOME
  before.HOME = dir
  process.env = { HOME: dir, PATH: dir, PRIVATE: "SECRET" }
  t.after(() => {
    process.env = before
    if (oldHome === undefined) delete before.HOME
    else before.HOME = oldHome
    rmSync(dir, { recursive: true, force: true })
  })
  const put = (file, value) => writeFileSync(join(dir, file), value)
  const mock = () => {
    const fs = require("node:fs")
    const assert = require("node:assert/strict")
    const args = process.argv.slice(2)
    const option = name => args[args.indexOf(name) + 1]
    const get = file => fs.readFileSync(__dirname + "/" + file, "utf8")
    assert.equal(process.env.PRIVATE, undefined)
    assert.equal(process.cwd(), __dirname)
    assert.ok(!args.join(" ").includes("SECRET"))
    console.error("SECRET")
    if (process.argv[1].endsWith("grok")) {
      assert.equal(process.env.GROK_DISABLE_API_KEY_AUTH, "1")
      assert.notEqual(process.env.HOME, __dirname)
      assert.equal(process.env.GROK_AUTH_PATH, __dirname + "/.grok/auth.json")
      if (args[0] === "inspect" || args[0] === "models") return console.log(get(args[0]))
      if (args[0] === "agent") {
        assert.deepEqual(args, ["agent", "--no-leader", "stdio"])
        const methods = ["initialize", "_x.ai/billing", "_x.ai/auto-topup-rule"]
        return require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
          const { id, method } = JSON.parse(line)
          assert.equal(method, methods[id - 1])
          const result = id === 1 ? { protocolVersion: 1 } : JSON.parse(get(id === 2 ? "billing" : "topup"))
          console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
        })
      }
      assert.equal(option("--reasoning-effort"), "medium")
      assert.equal(option("--deny"), "*")
      assert.equal(option("--tools"), "read_file")
      assert.equal(option("--disallowed-tools"), "read_file,Agent")
      assert.equal(option("--permission-mode"), "dontAsk")
      assert.ok(args.includes("--no-subagents"))
    } else {
      const settings = JSON.parse(option("--settings"))
      assert.equal(settings.modelProvider, "")
      assert.equal(settings.useG1Credits, false)
      assert.equal(settings.toolPermission, "strict")
      assert.ok(args.includes("--no-server"))
      if (args.includes("login")) return console.log(get("login"))
      if (args.includes("usage")) return console.log(get("quota"))
      if (args.includes("models")) return console.log("gemini-4-neon-medium\tGemini Neon (Medium)")
      assert.equal(option("--model"), "gemini-4-neon-medium")
      assert.equal(option("--mode"), "plan")
      assert.ok(args.includes("--disable-slash-commands"))
    }
    const raw = fs.readFileSync(0, "utf8")
    const text = args.includes("-p") ? raw : JSON.parse(raw).message.content
    assert.match(text, /SECRET/)
    assert.match(text, /inline excerpt/)
    fs.appendFileSync(__dirname + "/calls", "run ")
    console.log(get("output"))
  }
  for (const name of ["grok", "agy"])
    writeFileSync(join(dir, name), "#!" + process.execPath + "\n(" + mock + ")()", { mode: 0o700 })
  put("calls", "")
  put("quota", JSON.stringify({ status: "SUCCESS", command: { data: { groups: [
    { name: "Gemini Models", buckets: [{ remaining_fraction: 0.5 }] },
  ] } } }))
  put("login", "Signed in as SECRET (Google OAuth).")
  put("inspect", JSON.stringify({ loginPolicy: { apiKeyAuthDisabled: true }, hooks: [], plugins: [], mcpServers: [] }))
  put("models", "You are logged in with grok.com.")
  put("billing", billing())
  put("topup", "{}")
  return { put, calls: () => readFileSync(join(dir, "calls"), "utf8"),
    job: { directory: dir, prompt: "SECRET", files: [{ path: "a.md", text: "inline excerpt" }] } }
}

const [grok, agy] = extra
test("invalid Grok effort is rejected before dispatch", async t => {
  const { job, calls } = fixture(t)
  process.env.ORCHESTRINO_GROK_EFFORT = "wrong"
  await assert.rejects(grok.run(job), /ORCHESTRINO_GROK_EFFORT/)
  assert.equal(calls(), "")
})

test("native Grok and Antigravity receive only a read-only brief and report cumulative text", async t => {
  const { job, put, calls } = fixture(t)
  for (const peer of extra) {
    const events = peer === grok ? [{ type: "text", data: "a" }, { type: "text", data: "b" },
      { type: "end", stopReason: "end_turn" }] : [{ event: "step_update", step_update: { step_type: "agent_response", text_delta: "a" } },
      { event: "step_update", step_update: { step_type: "agent_response", text_delta: "b" } },
      { event: "result", result: { status: "SUCCESS", response: "ab" } }]
    put("output", events.map(e => JSON.stringify(e)).join("\n"))
    const steps = []
    assert.equal(await peer.run({ ...job, onText: text => steps.push(text) }), "ab")
    assert.deepEqual(steps, ["a", "ab"])
    assert.equal(await peer.run(job), "ab")
  }
  assert.equal(calls(), "run ".repeat(4))
})

test("recheck at dispatch blocks keys, paid overages, login changes and cancellation without a turn", async t => {
  const { job, put, calls } = fixture(t)
  for (const peer of extra) await peer.check(undefined, job.directory)
  put("quota", JSON.stringify({ status: "ERROR" }))
  await assert.rejects(agy.run(job), /remaining Gemini/)
  put("login", "Signed in as SECRET (API Key).")
  await assert.rejects(agy.run(job), /subscription unverified/)
  for (const config of [{ onDemandCap: { val: 10 } }, { prepaidBalance: { val: 3 } }, { prepaidBalance: null }]) {
    put("billing", billing(config))
    await assert.rejects(grok.run(job), /pay-as-you-go/)
  }
  put("billing", billing({ creditUsagePercent: 100 }))
  await assert.rejects(grok.run(job), /remaining plan/)
  put("billing", billing())
  for (const rule of [{ rule: { enabled: true } }, { raw: "SECRET" }]) {
    put("topup", JSON.stringify(rule))
    await assert.rejects(grok.run(job), /auto top-up/)
  }
  put("topup", "{}")
  put("models", "You are using XAI_API_KEY.")
  await assert.rejects(grok.run(job), /subscription unverified/)
  put("models", "You are logged in with grok.com.")
  put("inspect", JSON.stringify({ loginPolicy: { apiKeyAuthDisabled: false } }))
  await assert.rejects(grok.run(job), /subscription unverified/)
  process.env.GEMINI_API_KEY = process.env.XAI_API_KEY = "SECRET"
  for (const peer of extra) {
    await assert.rejects(peer.run(job), /override detected/)
    await assert.rejects(peer.run({ ...job, signal: AbortSignal.abort() }), { name: "AbortError" })
  }
  assert.equal(calls(), "")
})

test("native turns reject incomplete output and tool use without leaking diagnostics", async t => {
  const { job, put } = fixture(t)
  for (const [peer, data] of [[grok, { type: "text", data: "SECRET" }], [grok, { type: "tool_call" }],
    [agy, { event: "result", result: { status: "ERROR", response: "SECRET" } }], [agy, "SECRET"]]) {
    put("output", JSON.stringify(data))
    await assert.rejects(peer.run(job), err => /No fallback/.test(err.message) && !err.message.includes("SECRET"))
  }
})
