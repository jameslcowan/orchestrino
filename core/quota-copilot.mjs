const valid = n => Number.isFinite(n) && n >= 0
const amount = n => typeof n === "string" && /^\d+(?:\.\d+)?$/.test(n) ? Number(n) : n
const number = n => n.toLocaleString("en-US", { maximumFractionDigits: 2 })

// The same quota snapshot OpenCode reads for public GitHub accounts.
export async function copilotQuota({ token, request = fetch }) {
  try {
    const access = await token("github-copilot")
    if (!access) return []
    const response = await request("https://api.github.com/copilot_internal/user", {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(4500),
      headers: { Accept: "application/json", Authorization: "Bearer " + access },
    })
    if (!response.ok) {
      await response.body?.cancel()
      return []
    }
    const data = await response.json()
    const q = data?.quota_snapshots?.premium_interactions
    if (!q || q.unlimited) return []
    const remaining = amount(q.quota_remaining ?? q.remaining)
    const total = amount(q.entitlement)
    if (total === 0) return []
    const balance = valid(remaining) && valid(total) && total > 0 && remaining <= total
    const percent = q.percent_remaining ?? (balance ? Math.round(1000 * remaining / total) / 10 : null)
    const left = valid(percent) && percent <= 100 ? percent : null
    if (left === null) return []
    const date = data.quota_reset_date_utc ?? data.quota_reset_date
    const at = /^\d{4}-\d\d-\d\d(?:T[\d:.]+(?:Z|[+-]\d\d:\d\d))?$/.test(date) ? Date.parse(date) : NaN
    const reset = at > Date.now() ? at : null
    const unit = (data.token_based_billing ?? q.token_based_billing) ? "AI credits" : "premium requests"
    const detail = balance ? number(remaining) + " / " + number(total) + " " + unit + " left" : unit
    return [{ period: "monthly", left, reset, source: "GitHub Copilot", detail }]
  } catch { return [] }
}
