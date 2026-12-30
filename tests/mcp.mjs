import test from "node:test"
import assert from "node:assert/strict"
import { PassThrough } from "node:stream"
import { setImmediate } from "node:timers/promises"
import { serve } from "../bridge/mcp.mjs"

function client(t, handler = () => "ok") {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages = []
  const calls = []
  output.on("data", chunk => messages.push(JSON.parse(chunk.toString())))
  t.after(serve((...args) => {
    calls.push(args)
    return handler(...args)
  }, input, output))
  const send = (id, method, params) => input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\r\n")
  const call = (id, args, name = "orchestrino_run") => send(id, "tools/call", { name, arguments: args })
  function init(protocolVersion = "2025-11-25") {
    send(0, "initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } })
    send(undefined, "notifications/initialized")
    return messages.shift()
  }
  return { input, output, messages, calls, send, call, init }
}

test("legacy handshake, tool discovery and ping", t => {
  const { init, send, messages } = client(t)
  const hello = init("2025-06-18")
  assert.equal(hello.id, 0)
  assert.equal(hello.result.protocolVersion, "2025-06-18")
  assert.deepEqual(hello.result.capabilities, { tools: {} })
  send(1, "tools/list")
  send("ping", "ping")
  const [run, status, team] = messages[0].result.tools
  assert.deepEqual([run.name, status.name, team.name], ["orchestrino_run", "orchestrino_status", "orchestrino_team"])
  assert.deepEqual(run.inputSchema.required, ["request"])
  assert.deepEqual(messages[1], { jsonrpc: "2.0", id: "ping", result: {} })
})

test("modern discovery and version errors are stateless", t => {
  const { send, messages } = client(t)
  const meta = version => ({ _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } })
  send(1, "server/discover", meta("2026-07-28"))
  send(2, "tools/list", meta("unknown"))
  send(3, "tools/list", meta("2026-07-28"))
  assert.equal(messages[0].result.supportedVersions[0], "2026-07-28")
  assert.equal(messages[1].error.code, -32022)
  assert.equal(messages[2].result.resultType, "complete")
  assert.equal(messages[2].result.tools.length, 3)
})

test("verbatim requests and safe handler errors each produce one response", async t => {
  const { init, call, calls, messages } = client(t, name => {
    if (name === "orchestrino_status") throw new Error("Provider offline")
    return "Preview\nready"
  })
  init()
  const args = { request: " Have Neon lead a swarm with all five.\nFix the tests. ", context: "Node 22", dryRun: true }
  call(1, args)
  call(2, undefined, "orchestrino_status")
  await setImmediate()
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [["orchestrino_run", args], ["orchestrino_status", {}]])
  assert.deepEqual(messages.find(m => m.id === 1).result.content, [{ type: "text", text: "Preview\nready" }])
  assert.deepEqual(messages.find(m => m.id === 2).result, { content: [{ type: "text", text: "Provider offline" }], isError: true })
})

test("native swarm file excerpts pass intact and path strings cannot replace files", async t => {
  const { init, call, calls, messages } = client(t)
  init()
  const request = "Run a native swarm to review"
  const args = { request, files: [{ path: "src/main.ts", text: "const answer = 42" }] }
  call(1, args)
  call(2, { request, files: "/some/local/file" })
  await setImmediate()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0][1], args)
  assert.equal(messages.find(m => m.id === 2).result.isError, true)
})

test("malformed input, notifications and invalid calls never reach the handler", t => {
  const { init, call, calls, input, messages, send } = client(t)
  assert.equal(init("unknown").result.protocolVersion, "2025-11-25")
  input.write("{\nnull\n")
  send(1, "unknown")
  call(2, {}, "undefined_tool")
  call(undefined, { request: "Run a swarm" })
  assert.deepEqual(messages.map(m => m.error.code), [-32700, -32600, -32601, -32602])
  const request = "swarm"
  for (const args of [null, [], {}, { request: " " }, { request: 42 }, { request, context: [] }, { request, dryRun: "true" }, { request, messages: [] }])
    call(messages.length, args)
  call(99, { request }, "orchestrino_status")
  assert.equal(messages.length, 13)
  assert.ok(messages.slice(4).every(m => m.result.isError))
  assert.equal(calls.length, 0)
})

test("ping stays responsive, cancellation targets one request and EOF aborts the rest", async t => {
  const { init, call, calls, input, messages, send } = client(t, (_, args, signal) =>
    new Promise((resolve, reject) => signal.addEventListener("abort", () => args.dryRun ? resolve("late") : reject(signal.reason))))
  init()
  call(1, { request: "swarm", dryRun: true })
  call(2, { request: "arena" })
  send(3, "ping")
  send(undefined, "notifications/cancelled", { requestId: 1 })
  assert.deepEqual(calls.map(call => call[2].aborted), [true, false])
  input.end()
  await setImmediate()
  assert.equal(calls[1][2].aborted, true)
  assert.deepEqual(messages.map(m => m.id), [3])
})
