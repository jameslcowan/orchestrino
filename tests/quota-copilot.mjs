import assert from "node:assert/strict"
import test from "node:test"
import { copilotQuota } from "../core/quota-copilot.mjs"

function mock(t, response, status = 0) {
  const { premium, ...data } = response
  return copilotQuota({
    token: async id => { assert.equal(id, "github-copilot"); return "test-only" },
    request: async (url, opts) => {
      assert.equal(url, "https://api.github.com/copilot_internal/user")
      assert.equal(opts.redirect, "error")
      assert.equal(opts.method, "GET")
      return Response.json({ ...data, quota_snapshots: { premium_interactions: premium } },
        { status: status ? 401 : 200 })
    }
  })
}

test("GitHub Copilot reports fractional AI credits and an exact UTC reset without leaking account data", async t => {
  const rows = await mock(t, { quota_reset_date_utc: "2099-01-01T04:00:00Z", quota_reset_date: "2099-01-01",
    login: "private@example.test", premium: { percent_remaining: 98.2, entitlement: 7000,
      quota_remaining: 6874.8, remaining: 6874, token_based_billing: true } })
  assert.deepEqual(rows, [{ period: "monthly", left: 98.2, reset: Date.UTC(2099,0,1,4),
    source: "GitHub Copilot", detail: "6,874.8 / 7,000 AI credits left" }])
})

test("legacy Copilot request counts can be exhausted and date-only resets are UTC", async t => {
  const rows = await mock(t, { quota_reset_date: "2099-01-01", premium: { entitlement: "300", remaining: "0" } })
  assert.deepEqual(rows, [{ period: "monthly", left: 0, reset: Date.UTC(2099,0,1),
    source: "GitHub Copilot", detail: "0 / 300 premium requests left" }])
})

test("Copilot does not invent a new reset from stale metadata", async t => {
  const rows = await mock(t, { quota_reset_date_utc: "2020-01-01T00:00:00Z", premium: { percent_remaining: 45 } })
  const [quota] = rows
  assert.equal(quota.reset, null)
  assert.equal(quota.left, 45)
})

for (const [name, premium, status] of [
  ["failed request", { percent_remaining: 50 }, 1], ["missing snapshot", null],
  ["unallocated allowance", { entitlement: "0", percent_remaining: 100 }],
  ["invalid percentage", { percent_remaining: 120 }], ["unlimited", { unlimited: true, percent_remaining: 100 }],
]) test("Copilot discards an unusable balance · " + name, async t => {
  const rows = await mock(t, { premium }, status)
  assert.deepEqual(rows, [])
})
