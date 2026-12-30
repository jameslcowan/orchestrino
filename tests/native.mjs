import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { nativePlan, nativeSwarm } from "../bridge/native.mjs"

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
    "Run a swarm with Claude Code and Grok to check", "Run a native swarm to assess this without Claude Code",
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

test("concurrent workers see selected excerpts, return in named order, and leave no snapshot", async () => {
  const pending = Promise.withResolvers()
  const files = [{ path: "src/main.js", text: "example content" }]
  let snapshot
  const first = { ...worker, async run({ prompt, directory }) {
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
    [file, file], [null], [{ ...file, text: "x".repeat(131073) }], [Object.assign({}, file, { key: "bad" })],
  ]) await assert.rejects(nativeSwarm(plan, { files }, signal(), [stub]))
  assert.equal(calls, 0)
})

test("a failed worker cancels its sibling, without retry, partial success or fallback", async () => {
  let directory, aborted = false, calls = 0
  const first = { ...worker, run(input) {
    calls++
    directory = input.directory
    return new Promise(resolve => input.signal.addEventListener("abort", () => { aborted = true; resolve("late") }))
  } }
  const failed = { ...worker, run() { calls++; return "" } }
  await assert.rejects(nativeSwarm(plan, {}, signal(), [first, failed]), /No fallback/)
  assert.equal(calls, 2)
  assert.equal(aborted, true)
  assert.equal(existsSync(directory), false)
})
