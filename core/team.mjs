import { intent } from "./intent.mjs"
import { loadTeams } from "./preferences.mjs"

const help = "Use 'with all five', 'with team fast' or 'with GPT and Claude', then 'minus Grok' or 'without the lead' before the task."
const deny = /^(?:minus|without|except(?: for)?|excluding|exclude|but not)\s+/i
const clause = /^(with|across|using|minus|without|except(?: for)?|excluding|exclude|but not|led by)\s+(.+?)(?=,?\s+(?:to|on|for|about|minus|without|except|excluding|exclude|but not|led by|using|with team|with [\w-]+ as (?:the )?lead)\b|[.!?]\s+(?![pt]\.)|:|$)/is
const everyone = /^(?:everyone|all(?:\s+(?:five|5))?|five|5)(?:\s+(?:of (?:my|the) )?(?:agents|subscriptions|models|providers))?$/i
function names(text, all) {
  return [...new Set(text.split(/\s*(?:,\s*(?:and\s+)?|\band\b|\+)\s*/i).map(raw => {
    const parsed = intent("Switch to " + raw.replace(/^openai$/i, "gpt").replace(/^anthropic$/i, "claude")
      .replace(/^(?:google|google ai ultra)$/i, "neon").replace(/^xai$/i, "grok"))
    if (!all.includes(parsed?.lead) || Object.keys(parsed).length !== 1) throw Error("Unrecognized participant. " + help)
    return parsed.lead
  }))]
}

// Read team options from the routing clause, never from project context.
// Selecting the lead and selecting workers are separate operations.
export function selectTeam(workflow, input, lead, config = loadTeams()) {
  const { teams, defaults } = config
  const excluded = []
  let task = input.trim()
  let workers, workerSource, effort, explicitLead = false, omitLead = false
  function assign(value) {
    if (!value || explicitLead) throw Error("Unknown or conflicting leads. " + help)
    ;[lead, effort] = value.split(" ")
    explicitLead = true
  }
  function exclude(value) {
    if (/^(?:the )?(?:lead|leader|judge|orchestrator)(?: agent)?$/i.test(value)) omitLead = true
    else excluded.push(...names(value, teams.all))
  }
  task = task.replace(/^((?:using|with|across) all (?:five|5)),\s+(?!(?:minus|except|without|excluding|exclude|but not|led by)\b)(?:and\s+)?/i, "$1: ")
  while (true) {
    const part = clause.exec(task)
    if (!part) break
    const spec = part[2].trim().replace(/[.,!?]+$/, "")
    if (deny.test(part[0])) exclude(spec)
    else if (/^led by$/i.test(part[1]) || /\bas (?:the )?lead$/i.test(spec)) {
      const selected = intent("Lead with " + spec)
      assign(selected?.task === undefined ? selected?.lead : undefined)
    } else {
      if (workers) throw Error("Choose a single team. " + help)
      if (everyone.test(spec)) {
        workers = teams.all
        workerSource = "all five requested"
      } else if (/^(?:the )?team\s+/i.test(spec)) {
        const key = spec.toLowerCase().replace(/^(?:the )?team\s+/, "")
        if (!Object.hasOwn(teams, key)) throw Error("Unknown team. Ask to show your teams.")
        workers = teams[key]
        workerSource = "requested team " + key
      } else {
        const selected = names(spec, teams.all)
        if (selected.length === 1 && !/[,+]|\band\b/i.test(spec)) assign(selected[0])
        else {
          workers = selected
          workerSource = "workers named in request"
        }
      }
    }
    task = task.slice(part[0].length).replace(/^[,.\s:!?]+/, "")
    if (/^(to|on|for|about)\s+/i.test(task)) {
      task = task.replace(/^(to|on|for|about)\s+/i, "")
      break
    }
  }
  if (/^(?:led by|but not|minus|excluding|exclude|except|without|with|across|using|to|for|on|about)[.?!]*$/i.test(task) || /^led by\b/i.test(task)) throw Error(help)
  // Accept a final spoken list of exclusions, but leave quotations and prose intact.
  const tail = /(?:,\s*|\s+)(?:minus|without|except(?: for)?|excluding|exclude|but not) +([^!?:"'“”\n]+)[.!?]*$/i.exec(task)
  if (tail && /^(?:openai|anthropic|google|xai|gpt|g[. ]+p|chat[ -]?gpt|codex|claude|opus|gemini|neon|grok|(?:git[ -]?hub )?co[ -]?pilot|(?:the )?(?:lead|judge|orchestrator))\b/i.test(tail[1])) {
    exclude(tail[1].trim().replace(/[.]+$/, ""))
    task = task.slice(0, tail.index).trimEnd()
  }
  lead ??= config.lead
  if (excluded.includes(lead)) throw Error("The selected lead is excluded. Pick another lead or say 'without the lead' to omit only its worker.")
  const custom = Boolean(workers || defaults[workflow] || excluded.length || omitLead)
  const roster = workers || teams[defaults[workflow] || "standard"]
  const members = roster.filter(name => !excluded.includes(name) && !(omitLead && name === lead))
  if (members.length < 2) throw Error("Choose at least two distinct workers. Try 'with all five minus Grok'.")
  workerSource ??= defaults[workflow] ? workflow + " default team " + defaults[workflow] : "standard worker team"
  const workerReason = [workerSource, excluded.length && "excluded " + excluded.join(", "),
    omitLead && "lead omitted from workers"].filter(Boolean).join(" · ")
  return { task, workers: members, workerReason, lead, effort, explicitLead, custom, excluded, omitLead,
    restrictAuto: Boolean(workers || defaults[workflow]) }
}
