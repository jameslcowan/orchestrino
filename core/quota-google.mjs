// Google AI Ultra shares one monthly allowance across eligible coding apps.
// Antigravity's 5h/weekly limits and per-model usage shares are separate metrics.
const endpoint = "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota"

export async function googleQuota({ token, request = fetch }) {
  try {
    const access = await token("google-ai-plan")
    if (!access) return []
    const response = await request(endpoint, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(4500),
      headers: { Accept: "application/json", Authorization: "Bearer " + access },
    })
    if (!response.ok) {
      await response.body?.cancel()
      return []
    }
    const { remainingPercentage: value, resetTime } = await response.json()
    const left = Number.isFinite(value) && value >= 0 && value <= 100 ? value : null
    const time = typeof resetTime === "string" && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(resetTime)
      ? Date.parse(resetTime) : null
    const reset = time > 0 ? time : null
    if (left === null && reset === null) return []
    return [{ period: "monthly", left, reset, source: "Google AI Ultra", detail: "Shared across eligible coding apps" }]
  } catch {
    return []
  }
}
