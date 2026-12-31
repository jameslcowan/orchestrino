import { intent as parse, opening } from "../../core/intent.mjs"
import { readRoster } from "./roster.js"

export const intent = text => parse(text, alias => Object.hasOwn(readRoster(), alias))

// Client-only shortcuts. Leave messages inside tasks and discussions untouched.
export function view(input) {
  const text = input.trim().replace(opening, "").replace(/[.?!]+$/, "")
  if (/^(?:walk me through (?:the )?orchestrino setup|set up orchestrino|open orchestrino setup)$/i.test(text)) return "neon.setup"
  const topic = /^(?:show(?: me)?|open|view|check) (?:my |the )?(.+)$/i.exec(text)?.[1]?.toLowerCase()
  if (topic === "lineup" || topic === "leads") return "neon.lineup"
  if (topic === "stats" || topic === "usage stats") return "stats.open"
  if (["usage", "usage and resets", "subscription usage", "resets", "reset times", "limits", "usage limits", "quotas"].includes(topic)) return "neon.limits"
  if (topic === "opencode limits") return "usage.show"
  if (topic === "providers" || topic === "connections") return "provider.connect"
}
