// Only inspect the beginning of a request. Keep original task text, including quotes and paths.
export const opening = /^(?:(?:ok(?:ay)?|hey|alright|all right|so|please|let['’]s|let us|(?:can|could|would|will) (?:you|we)|i(?:['’]d like| want| need)(?: (?:you|us))? to|go ahead and|just)[,.! ]+)+/i
const names = /^((?:git[ -]?hub )?co[ -]?pilot|claude|opus|grok|neon|gemini|(?:chat[ -]?)?(?:gpt|g[. ]+p[. ]+t)|codex|auto(?:matic)?)\b/i
const aliases = { githubcopilot: "copilot", opus: "claude", gemini: "neon", chatgpt: "gpt", codex: "gpt", automatic: "auto" }
const change = /^(?:(?:switch|change|set|swap)(?: (?:the |my |our )?(?:leads?(?: agent)?|orchestrator|model))? (?:over )?to|lead with) +/i
const assign = /^(?:make|let|have|use|put|go with|i want|i['’]d like) +/i
const role = /^(?:to )?(?:(?:be|as|take over as|take) )?(?:(?:my|our|the) )?(?:new )?(?:lead(?: agent)?|orchestrator|in charge)\b/i
const effort = /^[, ]*(?:(?:at|on|with) )?(extra[ -]high|x[ -]?high|high|medium|low)\b(?: effort)?/i
const finish = /^(?:(?:please|instead|from now on|for (?:now|this (?:chat|session)))[\s.,!?…]*)?$/i
const ended = rest => finish.test(rest.replace(/^[\s.,!?…]+/, ""))

function selection(text, known) {
  const auto = /^(?:turn on|enable) auto routing\b/i.exec(text)
  if (auto) return { lead: "auto", rest: text.slice(auto[0].length).trim() }
  const direct = change.exec(text)
  const prefix = direct || assign.exec(text)
  if (!prefix) return
  const input = text.slice(prefix[0].length)
  const builtin = names.exec(input)
  const name = builtin || /^[a-z][a-z0-9-]{1,23}\b/i.exec(input)
  if (!name) return
  const key = name[0].toLowerCase()
  if (!builtin && !known(key)) return
  const normalized = builtin ? key.replace(/[. -]/g, "") : key
  let lead = aliases[normalized] ?? normalized
  let rest = input.slice(name[0].length).trimStart()
  if (name[0].includes(".")) rest = rest.replace(/^\. */, "")
  // "Have Claude run a swarm" is explicit. "Use Claude for code" is ambiguous.
  const run = rest.replace(/^to +/i, "")
  if (!direct && !role.test(rest)) {
    if (/^(?:run|start|launch|spin up) (?:an? |the )?(?:arena|swarm|audit|council)\b/i.test(run)) return { lead, rest: run }
    return
  }
  rest = rest.replace(role, "")
  const level = effort.exec(rest)
  if (level) {
    lead += " " + level[1].toLowerCase().replace("extra", "x").replace(/[ -]/g, "")
    rest = rest.slice(level[0].length)
  }
  return { lead, rest: rest.trim() }
}

const launch = /^(?:(?:run|start|launch|do|use|kick off|spin up|try|i want|i['’]d like)(?: (?:this|that|it) (?:in|through|with))?|(?:send|put|take) (?:this|that|it) through) +/i
function workflow(text, known, afterLead = false) {
  const action = launch.exec(text)
  const input = action ? text.slice(action[0].length) : text
  const match = /^(?:(an?|the|this) )?(swarm|arena|audit|council)\b/i.exec(input)
  if (!match || (!action && !afterLead && match[1])) return
  const name = match[2].toLowerCase()
  if (!action && !afterLead && (name === "audit" || name === "council")) return
  let rest = input.slice(match[0].length)
  const result = { workflow: name, task: "" }
  if (!afterLead && /^ (?:with|led by) /i.test(rest)) {
    const leader = selection(rest.replace(/^ with /i, "use ").replace(/^ led by /i, "lead with "), known)
    if (leader) {
      result.lead = leader.lead
      rest = leader.rest
    }
  }
  if (!action && !afterLead && /^\s*\?/.test(rest)) return
  if (ended(rest)) return result
  if (/^\s*(?:or|and|of|if|unless|instead|command|mode|is|means)\b/i.test(rest)) return
  if (!action && !afterLead && !/^(?:[,:]| (?:on|to|for|this|that|it|with|using|minus|except|without|excluding)\b)/i.test(rest)) return
  const task = rest.replace(/^(?:\s*[:,.]\s+|\s*[:，]\s*|\s+[-–—] )?\s*(?:(?:on|to|for|about)\s+)?/i, "").trim()
  if (task) return { ...result, task }
}

export function intent(input, known = () => false) {
  const text = input.trim().replace(opening, "")
  const choice = selection(text, known)
  if (!choice) return workflow(text, known)
  const { lead, rest } = choice
  if (ended(rest) || /^(?:on|for) this(?: one)?[.!? ]*$/i.test(rest)) return { lead }
  const next = rest.replace(/^(?:[,:]|\.(?=\s))?\s*(?:(?:and(?: then)?|then|to)\s+)?/i, "")
    .replace(/^(?:have (?:it|them)|please) +/i, "")
  const action = workflow(next.replace(/^for +/i, ""), known, true)
  if (action) return { lead, ...action }
  if (next && next !== rest && !/^(?:if|or|unless|instead|but|only if)\b/i.test(next)) return { lead, task: next }
}
