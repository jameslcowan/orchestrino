import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { request } from "node:http"
import { board, recent } from "../board/server.mjs"

test("the board only serves local assets and same-origin reads, with no task or run endpoint", async t => {
  let calls = 0
  const server = board(async () => ({ calls: ++calls }))
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const get = (path, headers = {}, method = "GET") => new Promise((resolve, reject) => {
    request({ method, hostname: "127.0.0.1", port: server.address().port, path, headers }, response => {
      let data = ""
      response.on("data", chunk => { data += chunk })
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, data }))
    }).on("error", reject).end()
  })
  const header = { "x-orchestrino": "board" }
  assert.equal((await get("/")).status, 200)
  for (const file of ["/overview", "/../bridge/guard.mjs", "/run", "/tasks", "/.git/config"])
    assert.equal((await get(file)).status, 404)
  for (const extra of [{ host: "example.org" }, { origin: "https://example.org" }, { "sec-fetch-site": "cross-site" }])
    assert.equal((await get("/overview", { ...header, ...extra })).status, 403)
  assert.equal((await get("/overview", header, "POST")).status, 403)
  assert.equal(calls, 0)
  const response = await get("/overview", header)
  assert.equal(response.headers["cache-control"], "no-store")
  assert.deepEqual(JSON.parse(response.data), { calls: 1 })
})

test("recent uses only session metadata, filters roles and handles missing history without creating it", async t => {
  const dir = mkdtempSync(join(tmpdir(), "orchestrino-board-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "test.db")
  assert.equal(await recent(file), null)
  assert.equal(existsSync(file), false)
  if (!process.getBuiltinModule("node:sqlite")) return t.skip("Requires node:sqlite")
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE session_v2 (agent, model, time_busy, time_idle, idle_outcome,
    tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, title);
    INSERT INTO session_v2 VALUES
      ('orchestrino-worker','{"providerID":"openai","private":"SECRET"}',100,110,'succeeded',2,3,2,1,0,'SECRET'),
      ('neon-panel','{"providerID":"SECRET"}',200,NULL,'SECRET',0,0,0,0,0,'SECRET'),
      ('build','{}',500,510,'failed',1,2,3,4,5,'SECRET');`)
  db.close()
  assert.deepEqual(await recent(file), [
    { role: "Panel", name: "other", tokens: 0, state: "running", start: 200 },
    { role: "Bridge", name: "gpt", tokens: 8, state: "succeeded", start: 100 },
  ])
})
