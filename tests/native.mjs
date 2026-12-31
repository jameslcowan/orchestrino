import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { nativePlan, nativeSwarm } from "../bridge/native.mjs"
import { deadline } from "../bridge/results.mjs"

const home = mkdtempSync(join(tmpdir(), "native-tests-"))
process.env.HOME = home
test.after(() => rmSync(home, { recursive: true, force: true }))
const signal = () => new AbortController().signal
const plan = nativePlan("Run a native swarm to check this function")
const worker = { name: "one", check: async () => {}, run: async () => "first result" }

test("dictation recognizes explicit harnesses in either order, independent of model aliases", () => {
  for (const lead of ["Run a native swarm", "Have Codex lead a swarm with Claude Code and OpenCode",
    "Okay, run a swarm with Open Code, and Claude Code", "Please run a native swarm with Claude Code plus OpenCode"])
    assert.deepEqual(nativePlan(lead + " to check this function"), plan)
  assert.equal(plan.task, "check this function")
  assert.equal(nativePlan("Preview a native swarm. Review this.").preview, true)
  for (const text of ["Run an arena with all five to compare Claude Code and OpenCode",
    "Run a swarm with Claude and Neon to review", "Run a swarm to compare Claude Code and OpenCode",
    "Can I dictate a native swarm?", "How do I run a native swarm to review?"])
    assert.equal(nativePlan(text), undefined)
  for (const text of ["Run a native swarm", "Run a native swarm with Claude to check",
    "Run a swarm with OpenCode and Open Code to review", "Run a swarm with Claude Code and OpenCode minus Neon to review",
    "Run a swarm with Claude Code and Grok Build and Grok to check", "Run a native swarm to assess this without Claude Code",
    "Run a native swarm to " + "x".repeat(8000)])
    assert.throws(() => nativePlan(text), /Try/)
})

test("native preview, cancellation and either failed subscription check make zero dispatches", async () => {
  let calls = 0
  const stub = { ...worker, run() { calls++ } }
  const failed = { ...stub, check() { throw Error("blocked") } }
  for (const team of [[stub, failed], [failed, stub]])
    await assert.rejects(nativeSwarm(plan, {}, signal(), team), /blocked/)
  await assert.rejects(nativeSwarm(plan, {}, AbortSignal.abort(), [stub]), { name: "AbortError" })
  assert.match(await nativeSwarm(plan, { dryRun: true }, signal(), [stub]), /no model calls/)
  assert.match(await nativeSwarm({ ...plan, preview: true }, {}, signal(), [stub]), /no model calls/)
  assert.equal(calls, 0)
})

test("preview counts verified workers and UTF-8 bytes without disclosing the brief", async () => {
  const all = nativePlan("Use all available harnesses to review secret-task", "private-context")
  const files = [{ path: "internal.txt", text: "private-data" }, { path: "hidden.txt", text: "é" }]
  let calls = 0
  const ready = { ...worker, check(_, directory) {
    assert.equal(existsSync(join(directory, "inputs")), false)
  }, run() { calls++ } }
  const blocked = { ...ready, name: "two", check() { throw Error("subscription required") } }
  const text = await nativeSwarm(all, { files, dryRun: true }, signal(), [ready, blocked])
  assert.match(text, /Planned Orchestrino calls · 1 · one read-only assignment per worker · host leads without extra calls/)
  assert.match(text, /context included · excerpts 2 \(14 bytes\)/)
  assert.match(text, /No API-key fallback for built-ins/)
  assert.match(text, /Unavailable · two · subscription required/)
  assert.doesNotMatch(text, /internal|hidden|private|secret-task/)
  assert.equal(calls, 0)
})

test("concurrent workers see selected excerpts, return in named order, and leave no snapshot", async () => {
  const pending = Promise.withResolvers()
  const files = [{ path: "src/main.js", text: "example content" }]
  let snapshot
  const first = { ...worker, check(_, directory) {
    assert.equal(existsSync(join(directory, "inputs")), false)
  }, async run({ prompt, directory }) {
    snapshot = directory
    assert.match(prompt, /inputs\/src\/main.js/)
    assert.doesNotMatch(prompt, /example content/)
    assert.equal(readFileSync(join(directory, "inputs/src/main.js"), "utf8"), files[0].text)
    return pending.promise
  } }
  const second = { ...worker, name: "two", async run({ directory }) {
    assert.equal(directory, snapshot)
    pending.resolve("first report")
    return "second report"
  } }
  const report = await nativeSwarm(plan, { files }, signal(), [first, second])
  assert.match(report, /one\nfirst report.*two\nsecond report/s)
  assert.equal(existsSync(snapshot), false)
})

test("invalid names, configs, private files and oversized snapshots fail before any checks", async () => {
  let calls = 0
  const stub = { ...worker, check() { calls++ } }
  const file = { path: "a.js", text: "test" }
  for (const files of [
    ...["/etc/passwd", "../file", "src/.claude/config", "x/.env", "auth.json", "x/auth.pem", "CLAUDE.md",
        "a//b", "src/AGENTS.md", "opencode.jsonc"].map(path => [{ ...file, path }]),
    [file, file], [file, { path: "a.js/child", text: "test" }], [null], [{ ...file, text: "x".repeat(131073) }], [Object.assign({}, file, { key: "bad" })],
  ]) for (const dryRun of [true, false]) await assert.rejects(nativeSwarm(plan, { files, dryRun }, signal(), [stub]))
  assert.equal(calls, 0)
})

test("dictated plural swarms, explicit harness selection and model selection stay distinct", () => {
  assert.deepEqual(nativePlan("Utilize the swarms to check this function"), plan)
  assert.equal(nativePlan("Run a swarm with all five to compare agents"), undefined)
  assert.deepEqual(nativePlan("Run a native swarm with Codex, GitHub Copilot, Grok Build and Antigravity to check").chosen,
    ["codex", "copilot", "grok", "antigravity"])
  assert.deepEqual(nativePlan("Run a native swarm with agy to inspect").chosen, ["antigravity"])
  const all = nativePlan("Use all available harnesses minus OpenCode and Grok to review")
  assert.equal(all.chosen, "all")
  assert.deepEqual(all.excluded, ["opencode", "grok"])
})

test("a failed worker leaves its sibling running and preserves drafts privately without a retry", async () => {
  let calls = 0
  const first = { ...worker, async run({signal}) {
    calls++
    await new Promise(r => setImmediate(r))
    signal.throwIfAborted()
    return "useful answer"
  } }
  const failed = { ...worker, name: "two", run({onText}) {
    calls++
    onText("draft")
    throw Error("private diagnostic")
  } }
  const result = await nativeSwarm(plan, { label: "Review", timeoutSeconds: 600 }, signal(), [first, failed])
  assert.match(result, /partial.*useful answer.*Incomplete draft.*draft/s)
  assert.equal(calls, 2)
  const path = join(home, ".local/share/orchestrino/runs", result.match(/[a-f0-9-]{36}/)[0] + ".json")
  const saved = readFileSync(path, "utf8")
  assert.doesNotMatch(saved, /check this function|private diagnostic/)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const run = JSON.parse(saved)
  assert.equal(run.deadlineAt - run.createdAt, 600000)
  assert.equal(run.workers[1].partial, true)
  await assert.rejects(nativeSwarm(plan, {}, signal(), [{...worker, run: () => ""}]), /No fallback/)
  assert.equal(deadline(), 300000)
  for (const bad of [0, -2, 1801, 15.3, "100"]) assert.throws(() => deadline(bad))
})

test("all skips unavailable clients, unknown named clients fail closed, trusted custom drivers take stdin", async () => {
  const all = nativePlan("Use every harness to check")
  const blocked = {name: "blocked", check() { throw Error("sign in") }}
  assert.match(await nativeSwarm(all, {}, signal(), [blocked, worker]), /Unavailable · blocked · sign in.*first result/s)
  const dir = join(home, ".config/orchestrino/harnesses")
  mkdirSync(dir, {recursive:true, mode:0o700})
  writeFileSync(join(dir, "example"), '#!/bin/sh\ncase "$1" in\ncheck) echo \'{"subscription":true,"readOnly":true,"apiFallback":false}\' ;;\nrun) grep -q "test phrase" && echo ran ;;\nesac\n', {mode: 0o700})
  writeFileSync(join(dir, "broken"), "#!/bin/sh\necho '{}'\n", {mode: 0o700})
  const custom = name => nativeSwarm(nativePlan("Run a native swarm with " + name + " to test phrase"), {}, signal())
  assert.match(await custom("example"), /## example\nran/)
  await assert.rejects(custom("missing"), /Unknown native harness/)
  await assert.rejects(custom("broken"), /confirm read-only/)
})

test("deadline keeps a fast answer and labels the interrupted worker without waiting in real time", async t => {
  const timer = new AbortController()
  const real = AbortSignal.timeout
  t.mock.method(AbortSignal, "timeout", ms => ms === 10000 ? timer.signal : real(ms))
  const slow = { name: "slow", check: worker.check, run({ signal }) {
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {once:true})
      setImmediate(() => timer.abort())
    })
  }}
  const out = await nativeSwarm(plan, { timeoutSeconds: 10 }, signal(), [worker, slow])
  assert.match(out, /partial.*first result.*slow · Timed out after 10s/s)
})

test("release the exact staged location before deletion even when its preflight fails", async () => {
  let released
  const reader = {...worker, check: async () => { throw Error("blocked") },
    release(directory) { if (existsSync(directory)) released = directory }}
  await assert.rejects(nativeSwarm(plan, {}, signal(), [reader]), /blocked/)
  assert.ok(released)
  assert.equal(existsSync(released), false)
})
