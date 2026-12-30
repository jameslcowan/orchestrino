import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { preflightClaude, runClaude } from "../bridge/claude.mjs"

const login = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }
const success = { type: "result", subtype: "success", is_error: false, result: " findings " }

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "claude-worker-"))
  const env = process.env
  process.env = { HOME: dir, PATH: dir, OTHER_PRIVATE_TOKEN: "PRIVATE" }
  t.after(() => {
    process.env = env
    rmSync(dir, { recursive: true, force: true })
  })
  const calls = join(dir, "calls")
  writeFileSync(calls, "")
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
    const fs = require("node:fs")
    const args = process.argv.slice(2)
    const auth = args.includes("auth")
    fs.appendFileSync(__dirname + "/calls", auth ? "auth " : "run ")
    console.error("PRIVATE")
    const assert = require("node:assert/strict")
    assert.equal(process.env.OTHER_PRIVATE_TOKEN, undefined)
    assert.equal(process.env.CLAUDE_CODE_MAX_RETRIES, "0")
    for (const flag of ["--restricted", "--safe-mode", "--strict-mcp-config", "--disable-slash-commands"])
      assert.ok(args.includes(flag))
    assert.ok(!args.includes("--bare"))
    if (!auth) {
      assert.equal(process.cwd(), __dirname)
      assert.ok(args.includes("-p") && args.includes("--no-session-persistence"))
      assert.equal(args[args.indexOf("--tools")+1], "Read,Grep,Glob")
      assert.equal(args[args.indexOf("--permission-prompts")+1], "none")
      assert.equal(args[args.indexOf("--model")+1], "opus")
      assert.ok(!args.includes("PRIVATE"))
      assert.equal(fs.readFileSync(0, "utf8"), "PRIVATE")
    }
    console.log(fs.readFileSync(__dirname + (auth ? "/auth" : "/result"), "utf8"))
  `, { mode: 0o700 })
  const auth = info => writeFileSync(join(dir, "auth"), JSON.stringify(info))
  auth(login)
  return { calls: () => readFileSync(calls, "utf8"), auth,
    run(data = success, signal) {
      writeFileSync(join(dir, "result"), JSON.stringify(data))
      return runClaude({ prompt: "PRIVATE", directory: dir, signal })
    } }
}

test("Claude uses its own read-only loop and returns only the final answer", async t => {
  const mock = fixture(t)
  await preflightClaude()
  assert.equal(mock.calls(), "auth ")
  assert.equal(await mock.run(), "findings")
  assert.equal(mock.calls(), "auth auth run ")
})

test("Claude rechecks subscription login, rejects overrides and honors cancellation before dispatch", async t => {
  const mock = fixture(t)
  await preflightClaude()
  mock.auth({ ...login, authMethod: "apiKey" })
  await assert.rejects(mock.run(), /subscription unverified/)
  mock.auth(login)
  process.env.ANTHROPIC_API_KEY = "PRIVATE"
  await assert.rejects(mock.run(), /override detected/)
  await assert.rejects(mock.run(success, AbortSignal.abort()), { name: "AbortError" })
  assert.doesNotMatch(mock.calls(), /run/)
})

test("Claude refuses incomplete, denied and API-error results without exposing diagnostics", async t => {
  const mock = fixture(t)
  for (const patch of [{ is_error: true }, { subtype: "error_max_turns" }, { permission_denials: [{}] }, { result: " " }])
    await assert.rejects(mock.run({ ...success, result: "PRIVATE", ...patch }), e =>
      /No retry/.test(e.message) && !e.message.includes("PRIVATE"))
  assert.equal(mock.calls(), "auth run ".repeat(4))
})
