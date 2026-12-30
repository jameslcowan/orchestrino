import assert from "node:assert/strict"
import { createECDH, randomBytes } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { notifications } from "../board/notifications.mjs"

function fixture(t) {
  const db = new DatabaseSync(":memory:")
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE devices(id TEXT PRIMARY KEY, expires INTEGER)")
  const pair = db.prepare("INSERT INTO devices VALUES (?, ?)")
  for (const id of ["phone", "tablet"]) pair.run(id, Date.now() + 60_000)
  t.after(() => db.close())
  return db
}

function subscription(endpoint = "https://web.push.apple.com/device-01") {
  return { endpoint, keys: { p256dh: createECDH("prime256v1").generateKeys("base64url"), auth: randomBytes(16).toString("base64url") } }
}

test("push keys survive restart and only paired devices receive the opaque review id", async t => {
  const db = fixture(t)
  const calls = []
  const deliver = async (sub, message, options) => calls.push({ endpoint: sub.endpoint, message, ttl: options.TTL })
  const first = notifications(db, deliver)
  const sub = subscription()
  first.subscribe("phone", sub)
  const next = notifications(db, deliver)
  assert.equal(next.publicKey, first.publicKey)
  assert.equal(next.privateKey, undefined)
  assert.equal(next.has("phone"), true)
  assert.equal(await next.send("PRIVATE task content"), 0)
  assert.equal(await next.send("run-42"), 1)
  assert.deepEqual(calls, [{ endpoint: sub.endpoint, message: '{"run":"run-42"}', ttl: 3600 }])
  db.prepare("DELETE FROM devices WHERE id=?").run("phone")
  assert.equal(next.has("phone"), false)
  assert.equal(await next.send("after-revoke"), 0)
  assert.throws(() => next.subscribe("phone", sub), { status: 401 })
  next.subscribe("tablet", sub)
  db.exec("UPDATE devices SET expires=1")
  assert.equal(await next.send("after-expiry"), 0)
  assert.equal(calls.length, 1)
})

test("reject arbitrary destinations and malformed keys before any push", async t => {
  const db = fixture(t)
  let sends = 0
  const push = notifications(db, async () => sends++)
  for (const endpoint of ["https://127.0.0.1/local", "https://web.push.apple.com:8999/foo",
    "https://web.push.apple.com@localhost/a", "https://web.push.apple.com.evil.example/device",
    "http://updates.push.services.mozilla.com/wpush/v2/test", "https://fcm.googleapis.com/v1/private"]) {
    assert.throws(() => push.subscribe("phone", subscription(endpoint)), { status: 400 })
  }
  const invalid = subscription()
  invalid.keys.p256dh = "_".repeat(87)
  assert.throws(() => push.subscribe("phone", invalid), { status: 400 })
  assert.equal(await push.send("run-1"), 0)
  assert.equal(sends, 0)
})

test("unsubscribe and gone endpoints stop alerts without disrupting other devices", async t => {
  const db = fixture(t)
  const push = notifications(db, async ({ endpoint }) => {
    if (endpoint.includes("mozilla.com")) throw Object.assign(Error("private endpoint"), { statusCode: 410 })
  })
  push.subscribe("phone", subscription("https://fcm.googleapis.com/fcm/send/X:device"))
  push.subscribe("tablet", subscription("https://updates.push.services.mozilla.com/wpush/v2/sub"))
  assert.equal(await push.send("run-1"), 1)
  assert.equal(push.has("tablet"), false)
  assert.equal(push.has("phone"), true)
  push.unsubscribe("phone")
  assert.equal(await push.send("run-2"), 0)
})
