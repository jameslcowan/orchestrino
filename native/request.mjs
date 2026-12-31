import { nativePlan } from "../bridge/harnesses.mjs"
import { opening } from "../core/intent.mjs"

// Keep model teams on their existing route. Only an explicit native workflow
// or a roster of CLIs can turn a leading name into a harness selection.
export function requestPlan({ request, context, nativeLead }) {
  if (typeof request !== "string" || request.length > 8000) throw Error("Use a short swarm or arena request.")
  let text = request.trim().replace(opening, "")
  const prefix = /^(preview|dry[ -]run)\s+/i
  const preview = prefix.test(text)
  text = text.replace(prefix, "")
  const leader = /^(?:have|let|use)\s+([a-z][a-z0-9 -]{0,39}?)\s+(?:as\s+(?:the\s+)?)?lead\s+(?=(?:(?:a|the|an) )?(?:native )?\/?(?:swarm|arena)\b)/i.exec(text)
  if (leader) text = text.slice(leader[0].length)
  const head = /^((?:(?:run|start|launch|kick off|spin up|use|utili[sz]e) )?)(?:(?:a|the|an) )?(native )?\/?(arena|swarm)\b/i
  const match = head.exec(text)
  const arena = match?.[3].toLowerCase() === "arena"
  if (arena) text = text.replace(head,"$1$2swarm")
  const plan = nativePlan(text, context)
  if (!plan) {
    if (nativeLead !== undefined || match?.[2]) throw Error("Specify a native swarm or native arena with a task.")
    return null
  }
  const spoken = leader?.[1].toLowerCase().replace(/\s+/g,"-")
  const lead = ({claudecode:"claude-code","open-code":"opencode","grok-build":"grok",
    "google-antigravity":"antigravity","anti-gravity":"antigravity",agy:"antigravity",
    "github-copilot":"copilot","co-pilot":"copilot"})[spoken] ?? spoken
  if (nativeLead !== undefined && (typeof nativeLead !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(nativeLead)
      || lead && lead !== nativeLead)) throw Error("Invalid or conflicting native lead.")
  return { ...plan, preview:preview || plan.preview, workflow:arena ? "arena" : "swarm", lead:lead ?? nativeLead }
}
