import { nativePlan } from "../bridge/harnesses.mjs"
import { opening } from "../core/intent.mjs"
import { sampleRequest } from "../bridge/onboarding.mjs"

const builtins = ["claude-code","opencode","codex","copilot","grok","antigravity"]

// Keep model teams on their existing route. Only an explicit native workflow
// or a roster of CLIs can turn a leading name into a harness selection.
export function requestPlan({ request, context, nativeLead, files }) {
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
  const six = /^((?:(?:run|start|launch|use|utili[sz]e) )?(?:(?:a |the )?(?:native )?\/?swarm (?:with |using |via |across )?)?)all (?:six|6)(?: (?:native )?(?:harnesses|clients|clis))?\b/i
  const exact = six.test(text)
  if (exact) text = text.replace(six,"$1all harnesses")
  const plan = nativePlan(text, context)
  if (!plan) {
    if (nativeLead !== undefined || match?.[2]) throw Error("Specify a native swarm or native arena with a task.")
    return null
  }
  if (exact) {
    if (plan.chosen !== "all" || plan.excluded.some(id => !builtins.includes(id))) throw Error("Choose from the six built-in harnesses.")
    plan.chosen = builtins.filter(id => !plan.excluded.includes(id))
    if (!plan.chosen.length) throw Error("Choose at least one worker.")
  }
  // The onboarding preview authorizes exactly one call, even with a saved lead.
  if (builtins.some(id => request.trim() === sampleRequest(id))) {
    if (nativeLead && nativeLead !== "host" || context || files?.length)
      throw Error("The setup sample allows one reviewer and no additional context.")
    nativeLead = "host"
  }
  const spoken = leader?.[1].toLowerCase().replace(/\s+/g,"-")
  const lead = ({claudecode:"claude-code","open-code":"opencode","grok-build":"grok",
    "google-antigravity":"antigravity","anti-gravity":"antigravity",agy:"antigravity",
    "github-copilot":"copilot","co-pilot":"copilot"})[spoken] ?? spoken
  if (nativeLead !== undefined && (typeof nativeLead !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(nativeLead)
      || lead && lead !== nativeLead)) throw Error("Invalid or conflicting native lead.")
  return { ...plan, preview:preview || plan.preview, workflow:arena ? "arena" : "swarm", lead:lead ?? nativeLead }
}
