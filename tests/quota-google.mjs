import test from "node:test"
import assert from "node:assert/strict"
import { googleQuota } from "../core/quota-google.mjs"

const token = async () => "mock-access"
const resetTime = "2030-02-01T08:00:00Z"
const read = data => googleQuota({ token, request: async () => Response.json(data) })

test("reads only Google's monthly coding allowance with the connected OpenCode plan", async () => {
  const calls = []
  const rows = await googleQuota({
    token: async id => { calls.push(id); return token() },
    request: async (url, options) => {
      calls.push([url, options.method, options.redirect, options.headers.Authorization, options.body])
      return Response.json({ remainingPercentage: 94.3, resetTime, email: "private",
        modelUsages: [{ modelId: "gemini-4-neon", usedPercentage: 100 }] })
    },
  })
  assert.deepEqual(calls, ["google-ai-plan", [
    "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota", "GET", "error", "Bearer mock-access", undefined,
  ]])
  assert.deepEqual(rows, [{ period: "monthly", left: 94.3, reset: Date.parse(resetTime),
    source: "Google AI Ultra", detail: "Shared across eligible coding apps" }])
})

test("preserves zero, missing and invalid values independently", async () => {
  const [empty] = await read({ remainingPercentage: 0, resetTime: "0" })
  assert.equal(empty.left, 0)
  assert.equal(empty.reset, null)
  const [partial] = await read({ resetTime })
  assert.equal(partial.left, null)
  assert.equal(partial.reset, Date.parse(resetTime))
  for (const remainingPercentage of [null, "100", -1, 101])
    assert.deepEqual(await read({ remainingPercentage, resetTime: "bad" }), [])
})

test("missing login, rejected answers and network errors never leak details or retry", async () => {
  let count = 0
  const request = async () => { count++; return new Response("private", { status: 401 }) }
  assert.deepEqual(await googleQuota({ token: async () => null, request }), [])
  assert.equal(count, 0)
  assert.deepEqual(await googleQuota({ token, request }), [])
  assert.equal(count, 1)
  assert.deepEqual(await googleQuota({ token, request: async () => { throw Error("private") } }), [])
  assert.deepEqual(await googleQuota({ token, request: async () => new Response("private") }), [])
})
