import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { preflightOpenCode, runOpenCode } from "../bridge/native-opencode.mjs"

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "opencode-reader-"))
  const env = process.env
  process.env = { HOME: directory, PATH: directory }
  t.after(() => {
    process.env = env
    rmSync(directory, { recursive: true, force: true })
  })
  writeFileSync(join(directory, "opencode"), `#!${process.execPath}
    const fs = require("node:fs"), assert = require("node:assert/strict")
    const args = process.argv.slice(2)
    assert.equal(process.cwd(), __dirname)
    if (args[0] === "api") {
      const url = new URL(args[2], "http://local")
      assert.equal(url.searchParams.get("location[directory]"), __dirname)
      const data = JSON.parse(fs.readFileSync("catalog"))[url.pathname.slice(5)]
      console.log(JSON.stringify({ location: {directory: __dirname}, data }))
    } else {
      assert.deepEqual(args, ["run","--archived","--format","json","--agent","orchestrino-reader",
        "--title","Orchestrino · neon","--model","google-ai-plan/gemini-4-neon#medium"])
      assert.match(fs.readFileSync(0, "utf8"), /^Orchestrino .*\\nRun a swarm/)
      console.log(fs.readFileSync("result", "utf8"))
    }
  `, { mode: 0o700 })
  return {
    check(catalog) {
      writeFileSync(join(directory, "catalog"), JSON.stringify(catalog))
      return preflightOpenCode(new AbortController().signal, directory)
    },
    run(events, signal) {
      writeFileSync(join(directory, "result"), events.map(e => JSON.stringify(e)).join("\n"))
      return runOpenCode({ directory, prompt: "Run a swarm", signal })
    },
  }
}

test("reader requires a verified Neon subscription and strict staged file permissions", async t => {
  const { check } = fixture(t)
  const providerID = "google-ai-plan", id = "gemini-4-neon"
  const provider = { id: providerID, activation: "auto", package: "@opencode/ai/providers/google/interactions",
    settings: { baseURL: "https://generativelanguage.googleapis.com/v1beta" } }
  const deny = { action: "*", resource: "*", effect: "deny" }
  const allow = action => ({ action, resource: "*", effect: "allow" })
  const worker = { id: "orchestrino-worker", mode: "primary", permissions: [deny] }
  const reader = { ...worker, id: "orchestrino-reader", steps: 12,
    permissions: [allow("*"), deny, allow("read"), allow("grep"), allow("glob")] }
  const connection = { type: "credential", method: "oauth" }
  const catalog = {
    command: [{ name: "orchestrino-check" }], agent: [worker, reader], provider: [provider],
    integration: [{ id: providerID, connections: [connection] }],
    model: [{ ...provider, providerID, id, modelID: id, enabled: true, status: "active", cost: [], variants: [{ id: "medium" }] }],
  }
  await check(catalog)
  reader.permissions.push(allow("external_directory"))
  await assert.rejects(check(catalog), /reader/)
  reader.permissions.pop()
  connection.method = "api"
  await assert.rejects(check(catalog), /sign-in/)
})

const start = { type: "step_start" }
const text = text => ({ type: "text", part: { text } })
const tool = (tool, status = "completed") => ({ type: "tool_use", part: { tool, state: { status, output: "PRIVATE" } } })
const end = reason => ({ type: "step_finish", part: { reason } })

test("native opencode returns only the final step after read tools", async t => {
  const { run } = fixture(t)
  assert.equal(await run([start, text("draft"), tool("glob"), tool("grep"), tool("read"), end("tool-calls"),
    start, text("fin"), text("al"), end("stop")]), "final")
})

test("native opencode stops on failed tools, unapproved actions, retries and incomplete steps", async t => {
  const { run } = fixture(t)
  for (const event of [tool("read", "error"), tool("shell"), tool("subagent"), { type: "retry" }, end("length"), end("stop")])
    await assert.rejects(run([start, event, text("PRIVATE"), end("stop")]), /No retry or fallback/)
  await assert.rejects(run([start, text("partial")]), /No retry or fallback/)
  await assert.rejects(run([], AbortSignal.abort()), { name: "AbortError" })
})
