// No SDK, filesystem, network or credentials. Each adapter supplies eligible names and ratings.
export const priorities = {
  plan: ["neon", "gpt", "claude", "grok"],
  code: ["gpt", "neon", "claude", "grok"],
  review: ["gpt", "claude", "neon", "grok"],
  design: ["claude", "neon", "gpt", "grok"],
  research: ["grok", "neon", "gpt", "claude"],
}

// Order is intentional. A database schema is a code task, even if the brief says "design".
const rules = [
  ["research", /\b(research|benchmark|find sources|look up|search the web|latest releases?)\b/i],
  ["review", /\b(review|audit|regression|code quality|inspect the diff)\b/i],
  ["code", /\b(database|schema|sql|index(?:es)?|migration|postgres(?:ql)?|backend|api endpoint)\b/i],
  ["design", /\b(ui|ux|css|layout|interface design|landing page|visual design|typography|wireframe|copywriting|rewrite the copy)\b/i],
  ["plan", /\b(architect(?:ure)?|plan|trade[- ]?offs?|prioritize|strategy)\b/i],
  ["code", /\b(implement|fix|debug|refactor|test|patch|compile|function|build)\b/i],
]
export function classify(text, previous, command) {
  const task = text.trim()
  if (!command && previous && /^(?:yes|no|ok(?:ay)?|continue|go ahead|do (?:it|that)|keep going|try again|why)[.!?\s]*$/i.test(task)) {
    return { category: previous.category, follow: previous.name, variant: previous.variant }
  }
  const fixed = { audit: "review", research: "research", council: "plan", arena: "plan" }[command]
  const category = fixed || rules.find(([, pattern]) => pattern.test(task))?.[0] || (command === "swarm" ? "code" : "plan")
  const hard = command === "audit" || command === "swarm" || task.length > 900 ||
    /\b(complex|multi[- ]file|production|critical|concurrency|distributed)\b/i.test(task)
  return { category, variant: hard ? "xhigh" : "medium" }
}

export function choose({ category, follow }, available, ratings = {}, order = priorities) {
  const choices = new Set(available)
  const ranked = [...new Set([...(order[category] ?? []), ...choices])]
  const score = name => 2 * (ratings[name] ?? 0) - ranked.indexOf(name)
  const candidates = ranked.filter(n => choices.has(n)).sort((a, b) => score(b) - score(a))
  const name = choices.has(follow) ? follow : candidates[0]
  if (!name) return
  let reason = "task"
  if (!choices.has(ranked[0])) reason = "availability"
  if (name !== ranked.find(n => choices.has(n))) reason = "feedback"
  if (name === follow) reason = "follow-up"
  return { name, reason }
}

// Explain the completed choice using local labels only. Do not retain the task or probe other providers.
export function autoReason(category, { name, reason }, skipped) {
  const why = { task: "first choice", availability: "next eligible choice", feedback: "project feedback",
    "follow-up": "continuing the previous turn" }[reason]
  const parts = [name, "Auto for " + (category === "plan" ? "planning" : category), why]
  for (const candidate of priorities[category] ?? []) {
    if (candidate === name) break
    if (skipped.has(candidate)) parts.push("skipped " + candidate + " (" + skipped.get(candidate) + ")")
  }
  return parts.join(" · ")
}
