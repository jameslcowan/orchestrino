// Grok Build's read-only credits response. The billing cycle can differ
// from the actual shared usage window. Never use a payment date as a reset.
export async function grokQuota({ token, request = fetch }) {
  try {
    const access = await token("xai")
    if (!access) return []
    const response = await request("https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(4500),
      headers: { Accept: "application/json", Authorization: "Bearer " + access },
    })
    if (!response.ok) {
      await response.body?.cancel()
      return []
    }
    const { config } = await response.json()
    const current = config?.currentPeriod
    const period = current?.type === "USAGE_PERIOD_TYPE_WEEKLY" ? "weekly"
      : current?.type === "USAGE_PERIOD_TYPE_MONTHLY" ? "monthly" : null
    if (!period) return []
    const used = config.creditUsagePercent
    const left = Number.isFinite(used) && used >= 0 && used <= 100 ? Math.round((100 - used) * 100) / 100 : null
    const end = typeof current.end === "string" && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(current.end)
      ? Date.parse(current.end) : NaN
    const reset = end > Date.now() ? end : null
    if (left === null && reset === null) return []
    return [{ period, left, reset, source: "Grok Build",
      ...(config.isUnifiedBillingUser === true ? { detail: "Shared across Grok products" } : {}) }]
  } catch { return [] }
}
