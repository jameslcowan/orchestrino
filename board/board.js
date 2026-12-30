const $ = id => document.getElementById(id)
const node = (tag, text, style) => {
  const el = document.createElement(tag)
  if (text !== undefined) el.textContent = text
  if (style) el.className = style
  return el
}
const names = { neon: "Neon", gpt: "GPT", claude: "Claude", grok: "Grok", copilot: "Copilot" }
const hints = { neon: "Check Google AI Ultra", gpt: "Use /status in Codex", claude: "Use /usage in Claude Code",
  grok: "Use /usage in Grok", copilot: "Use /usage in Copilot" }
const labels = ["To do", "In progress", "Done"]
const count = n => Number.isFinite(n) ? n.toLocaleString() : "—"
const time = t => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
function agent(name) {
  const el = node("span", name ? names[name] || "Other" : "Default", "agent")
  const logo = node("img")
  logo.alt = ""
  logo.src = "/" + ({ neon: "gemini", gpt: "openai", copilot: "githubcopilot" }[name] || name || "mark") + ".svg"
  if (!name || names[name]) el.prepend(logo)
  return el
}

const key = "orchestrino.tasks.v1"
let cards = [], editing, dragged, timer
const dialog = document.querySelector("dialog")
const form = document.querySelector("form")
labels.forEach((label, i) => $("lane").add(new Option(label, i)))
for (const [name, label] of Object.entries(names)) $("lead").add(new Option(label, name))
function readCards() {
  try {
    const items = JSON.parse(localStorage.getItem(key) || "[]")
    if (!Array.isArray(items)) throw Error()
    cards = items
    render()
  } catch { $("warning").textContent = "Could not read cards. Enable browser storage or check saved data." }
}
function save(next) {
  try { localStorage.setItem(key, JSON.stringify(next)) }
  catch { $("warning").textContent = "Could not save changes. Check browser storage."; return }
  $("warning").textContent = ""
  cards = next
  dialog.close()
  render()
}
function edit(card = { title: "", lane: 0, flow: "swarm", lead: "", workers: "" }) {
  editing = card.id
  $("heading").textContent = editing ? "Edit task" : "New task"
  $("remove").hidden = !editing
  for (const field of ["title", "lane", "flow", "lead", "workers"]) $(field).value = card[field]
  dialog.showModal()
}
$("add").onclick = () => edit()
$("close").onclick = () => dialog.close()
$("remove").onclick = () => {
  if (confirm("Delete this task from this browser?")) save(cards.filter(c => c.id !== editing))
}
form.onsubmit = event => {
  event.preventDefault()
  const title = $("title").value.trim()
  if (!title) return $("title").focus()
  const card = { title, id: editing || crypto.randomUUID(), lane: Number($("lane").value),
    flow: $("flow").value, lead: $("lead").value, workers: $("workers").value }
  save(editing ? cards.map(c => c.id === editing ? card : c) : [card, ...cards])
}
function request(card) {
  const action = card.lead ? "Have " + names[card.lead] + " lead" : "Run"
  const flow = card.flow === "arena" ? " an arena" : " a swarm"
  return action + flow + (card.workers === "all" ? " with all five" : "") + " to " + card.title
}
function tile(card) {
  const el = node("article")
  el.draggable = true
  el.ondragstart = event => { dragged = card.id; event.dataTransfer.setData("text/plain", card.title) }
  el.ondragend = () => { dragged = null }
  const body = node("button", undefined, "title")
  body.append(node("small", (card.flow === "arena" ? "Arena" : "Swarm") + (card.workers ? " · All five" : "")), node("b", card.title))
  body.onclick = () => edit(card)
  const row = node("div", undefined, "row")
  const copy = node("button", "Copy request", "copy")
  copy.title = request(card)
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(request(card))
      clearTimeout(timer)
      $("toast").textContent = "Request copied. Paste it into your coding agent."
      timer = setTimeout(() => { $("toast").textContent = "" }, 3200)
    } catch { prompt("Copy this request", request(card)) }
  }
  row.append(agent(card.lead), copy)
  el.append(body, row)
  return el
}
function render() {
  $("lanes").replaceChildren(...labels.map((label, lane) => {
    const col = node("section", undefined, "lane")
    const tasks = cards.filter(c => c.lane === lane)
    const h = node("h3", label)
    h.append(node("span", tasks.length))
    const plus = node("button", "+", "square")
    plus.setAttribute("aria-label", "Add to " + label)
    plus.onclick = () => { edit(); $("lane").value = lane }
    h.append(plus)
    col.append(h, ...tasks.map(tile))
    if (!tasks.length) {
      const empty = node("button", ["+ Add a task", "Move work here", "Move finished tasks here"][lane], "empty")
      empty.onclick = plus.onclick
      col.append(empty)
    }
    col.ondragover = e => { if (dragged) { e.preventDefault(); col.classList.add("over") } }
    col.ondragleave = e => { if (!col.contains(e.relatedTarget)) col.classList.remove("over") }
    col.ondrop = e => {
      e.preventDefault()
      if (dragged) save(cards.map(c => c.id === dragged ? { ...c, lane } : c))
      dragged = null
    }
    return col
  }))
}
window.addEventListener("storage", e => { if (e.key === key || !e.key) readCards() })
readCards()

let sessions, expanded = false
function activity() {
  $("empty").hidden = !!sessions?.length
  $("empty").textContent = sessions ? "No Orchestrino sessions yet." : "Session history unavailable. Check your local OpenCode version."
  document.querySelector("table").hidden = !sessions?.length
  $("more").hidden = !(sessions?.length > 5)
  $("more").textContent = expanded ? "Show fewer" : "Show all " + sessions?.length
  $("sessions").replaceChildren(...(sessions || []).slice(0, expanded ? 50 : 5).map(s => {
    const row = node("tr"), model = node("td")
    model.append(agent(s.name))
    row.append(model, node("td", s.role), node("td", s.state, s.state), node("td", count(s.tokens)), node("td", time(s.start)))
    return row
  }))
}
$("more").onclick = () => { expanded = !expanded; activity() }
function provider({ name, fix, tokens, windows }) {
  const el = node("section", undefined, "provider")
  const heading = node("div", undefined, "row")
  heading.append(agent(name), node("b", count(tokens) + " tokens"))
  el.append(heading)
  if (fix) el.append(node("p", fix, "issue"))
  for (const w of windows) {
    const label = (name === "gpt" ? "Codex " : "Grok ") + w.period
    if (w.left != null) {
      const meter = node("progress")
      meter.max = 100
      meter.value = w.left
      meter.setAttribute("aria-label", label + " remaining")
      el.append(meter, node("p", label + " · " + w.left + "% left", "left"))
    }
    el.append(node("p", w.reset ? "Resets " + time(w.reset) : "Reset unavailable"))
  }
  if (!windows.length) el.append(node("p", "Reset unavailable · " + hints[name]))
  return el
}
async function refresh() {
  $("refresh").disabled = true
  $("checked").textContent = "Checking activity…"
  try {
    const response = await fetch("/overview", { headers: { "X-Orchestrino": "board" } })
    if (!response.ok) throw Error()
    const data = await response.json()
    sessions = data.sessions
    activity()
    const verified = data.subscriptions.filter(s => s.fix === "").length
    const checks = data.subscriptions.some(s => s.fix === null) ? "Sign-in check unavailable · run bridge status" :
      verified + " of 5 subscription routes verified"
    $("summary").replaceChildren(node("strong", count(data.tokens)), node("span", "tokens · " + count(data.steps) + " steps"),
      node("p", checks, verified === 5 ? "ok" : "issue"))
    $("providers").replaceChildren(...data.subscriptions.map(provider))
    $("checked").textContent = "Updated " + new Date(data.checked).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})
  } catch { $("checked").textContent = "Update failed. Check local server." }
  finally { $("refresh").disabled = false }
}
$("refresh").onclick = refresh
refresh()
