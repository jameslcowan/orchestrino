import { startNotifications, reviewReady } from "./notify.js"

const $ = id => document.getElementById(id)
const node = (tag, text, style) => {
  const el = document.createElement(tag)
  if (text !== undefined) el.textContent = text
  if (style) el.className = style
  return el
}
const names = { neon: "Neon", gpt: "GPT", claude: "Claude", grok: "Grok", copilot: "Copilot" }
const hints = { neon: "Check Google AI Ultra", gpt: "Use /status in Codex", claude: "Use /usage in Claude Code",
  grok: "Check xAI in OpenCode or /usage in Grok", copilot: "Check Copilot in OpenCode" }
const labels = ["To do", "In progress", "Done"]
const count = n => Number.isFinite(n) ? n.toLocaleString() : "—"
const time = t => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
function agent(name) {
  const el = node("span", name === "auto" ? "Auto" : name ? names[name] || "Other" : "Default", "agent")
  const logo = node("img")
  logo.alt = ""
  logo.src = "/" + ({ neon: "gemini", gpt: "openai", copilot: "githubcopilot" }[name] || (names[name] ? name : "mark")) + ".svg"
  if (!name || name === "auto" || names[name]) el.prepend(logo)
  return el
}

let sessions, expanded = false, checkedAt = 0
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
  const el = node("details", undefined, "provider")
  el.id = "plan-" + name
  el.open = !!$(el.id)?.open
  const summary = node("summary")
  el.append(summary)
  const percent = n => n.toLocaleString(undefined, {maximumFractionDigits:2}) + "%"
  const first = windows.find(w => w.expired) ?? windows.reduce((a, w) => (w.left ?? Infinity) < (a?.left ?? Infinity) ? w : a, windows[0])
  for (const w of [first, ...windows.filter(item => item !== first)]) {
    const main = w === first
    const title = ({ "5h":"5 hours", "7d":"7 days", monthly:"Monthly", weekly:"Weekly" })[w?.period] || w?.period || "Plan"
    const row = node("span", undefined, "row allowance")
    row.append(main ? agent(name) : node("span", title),
      node("span", w?.expired ? "Awaiting update" : w?.left == null ? "Unavailable" : percent(w.left) + " left",
        w?.left == null ? "issue" : "left"))
    const box = main ? summary : el
    box.append(row)
    if (!w) break
    if (w.left != null) {
      const meter = node("progress")
      meter.max = 100
      meter.value = w.left
      meter.setAttribute("aria-label", names[name] + " " + title + " remaining")
      if (w.left < 15) meter.className = "low"
      box.append(meter)
    }
    const reset = w.reset ? (w.expired ? "Reset passed " : "Resets ") + time(w.reset) : "Reset unavailable"
    box.append(node("span", main ? title + " · " + reset : reset, "reset"))
    if (w.left != null) el.append(node("p", percent(100 - w.left) + " used" + (w.detail ? " · " + w.detail : "")))
    else if (w.detail) el.append(node("p", w.detail))
  }
  if (!windows.length) el.append(node("p", "Quota unavailable · " + hints[name], "issue"))
  if (first?.source) {
    const direct = ["Codex CLI", "Claude Code", "Grok CLI"].includes(first.source)
    el.append(node("p", "Source · " + first.source + (direct ? "" : " via OpenCode"), "source"))
  }
  el.append(node("p", "OpenCode · " + count(tokens) + " tokens in 7 days", "source"))
  if (fix) el.append(node("p", "OpenCode · " + fix, "issue"))
  return el
}

const minute = 60000
let attempted = 0, expiry
function displayPlans(plans) {
  // A reset invalidates the last balance, even when the server is offline.
  clearTimeout(expiry)
  const now = Date.now()
  let next = Infinity
  for (const { windows } of plans) for (const w of windows) {
    if (!w.reset) continue
    if (w.reset <= now) Object.assign(w, { left: null, detail: "", expired: true })
    else next = Math.min(next, w.reset)
  }
  if (next < Infinity) expiry = setTimeout(() => displayPlans(plans), Math.min(next - now, 86400000))
  const reporting = plans.filter(s => s.windows.length && s.windows.every(w => w.left != null && w.reset)).length
  $("coverage").textContent = reporting + " of " + plans.length + " with limits and resets"
  const focused = document.activeElement?.closest(".provider")?.id
  $("providers").replaceChildren(...plans.map(provider))
  if (focused) $(focused)?.querySelector("summary").focus({ preventScroll:true })
}

async function refresh() {
  if ($("usage-refresh").disabled) return
  attempted = Date.now()
  $("refresh").disabled = $("usage-refresh").disabled = true
  $("usage-refresh").textContent = "Checking…"
  $("checked").textContent = "Checking activity…"
  try {
    const data = await api("/overview")
    sessions = data.sessions
    activity()
    const plans = data.subscriptions
    const verified = plans.filter(s => s.fix === "").length
    $("checks").textContent = plans.some(s => s.fix === null) ? "OpenCode sign-in check unavailable." :
      "OpenCode · " + verified + " of " + plans.length + " sign-ins verified"
    $("totals").textContent = "OpenCode · last 7 days · " + count(data.tokens) + " tokens · " + count(data.steps) + " steps"
    displayPlans(plans)
    checkedAt = data.checked
    $("usage-time").textContent = "Checked " + time(checkedAt)
    $("usage-warning").textContent = ""
    $("checked").textContent = "Usage " + new Date(checkedAt).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})
  } catch {
    $("checked").textContent = checkedAt ? "Usage out of date" : "Usage unavailable"
    if (!checkedAt) $("usage-time").textContent = "Usage unavailable"
    $("usage-warning").textContent = checkedAt ? "Refresh failed. Showing the previous reading." : "Check the host and try again."
  } finally {
    $("refresh").disabled = $("usage-refresh").disabled = false
    $("usage-refresh").textContent = "Refresh"
  }
}

// Usage snapshots stay in memory. The three-second board sync only reads task state.
const main = document.querySelector("main"), editor = $("editor"), detail = $("detail")
const aliases = Object.keys(names)
const flow = c => c.flow === "arena" ? "Arena" : "Swarm"
const active = run => ["queued", "running", "cancelling"].includes(run?.state)
const locked = c => active(c.run) || c.run?.state === "review"
const ref = c => ({ id: c.id, version: c.version })
const hint = text => node("p", text, "hint")
const action = (text, fn, style = "action") => {
  const button = node("button", text, style)
  button.type = "button"
  button.onclick = fn
  return button
}
const params = new URLSearchParams(location.hash.slice(1))
const legacy = "orchestrino.tasks.v1"
let state, viewing, editing, dragged, timer, syncing, reconcile, busy = false
function legacyCards() {
  try {
    if (localStorage.getItem(legacy + ".imported")) return []
    const cards = JSON.parse(localStorage.getItem(legacy) || "[]")
    return Array.isArray(cards) ? cards : []
  } catch { return [] }
}

async function api(path, body) {
  const headers = { "X-Orchestrino": "board" }
  if (body) headers["Content-Type"] = "application/json"
  const res = await fetch(path, { headers, method: body ? "POST" : "GET", body: JSON.stringify(body),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(path === "/state" ? 8000 : 24000) }).catch(() => null)
  if (!res) throw Object.assign(Error("Connection interrupted. Refresh the board before trying again."), { unknown: true })
  if (res.status === 401 && state && path !== "/pair") {
    document.body.hidden = true
    location.reload()
  }
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) throw Object.assign(Error(data?.error || "Request failed. Refresh and check the host."),
    { status: res.status, unknown: !data || res.status >= 500 })
  return data
}

function notice(text) {
  clearTimeout(timer)
  $("toast").textContent = text
  timer = setTimeout(() => { $("toast").textContent = "" }, 3600)
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    if (detail.open) $("detail-notice").textContent = "Copied to clipboard."
    else notice("Copied to clipboard.")
  }
  catch { prompt("Copy this text", text) }
}
function show(title, ...content) {
  viewing = null
  $("detail-title").textContent = title
  $("content").replaceChildren(...content)
  $("detail-error").textContent = ""
  $("detail-notice").textContent = ""
  $("actions").replaceChildren()
  if (!detail.open) detail.showModal()
  detail.scrollTop = 0
}
function closeDetail() {
  if (viewing?.native) history.replaceState(null, "", "#runs")
  detail.close()
}
$("dismiss").onclick = detail.oncancel = closeDetail
detail.onclose = () => {
  if (detail.open) return
  viewing = null
  $("content").replaceChildren()
  $("actions").replaceChildren()
}
async function perform(fn, error = "warning") {
  if (busy) return
  busy = true
  $(error).textContent = ""
  document.body.classList.add("busy")
  try { await fn() }
  catch (e) {
    const target = $(error).closest("dialog:not([open])") ? $("warning") : $(error)
    target.textContent = e.message || "Connection interrupted. Refresh the board before trying again."
    target.scrollIntoView({ block: "nearest" })
  } finally {
    busy = false
    document.body.classList.remove("busy")
  }
}
function submit(path, body, modal, message) {
  return perform(async () => {
    await api(path, body)
    modal?.close()
    if (message) notice(message)
    await sync()
  }, modal === detail ? "detail-error" : modal === editor ? "save-error" : "warning")
}

// A lost response can mean the host already committed the request. Reconcile
// against a fresh read before allowing another explicit launch or decision.
function commit(path, body, before) {
  if (busy || reconcile) return
  const launch = path === "/launch"
  const buttons = $("actions").querySelectorAll("button")
  const here = () => detail.open && buttons[0].isConnected
  const disable = value => buttons.forEach(b => { b.disabled = value })
  perform(async () => {
    disable(true)
    let response
    try { response = await api(path, body) }
    catch (e) {
      if (!e.unknown) { disable(false); throw e }
      const lost = "Connection lost. Checking the host for your " + (launch ? "run." : "decision.")
      $("warning").textContent = lost
      if (here()) $("detail-error").textContent = lost
      reconcile = async () => {
        $("warning").textContent = ""
        const card = state.cards.find(c => launch ? c.id === before.id : c.run?.id === before.id)
        const unchanged = launch ? card?.version === before.version : card?.run?.state === "review"
        if (unchanged) {
          disable(false)
          const msg = launch ? "No new run is visible. Check before launching again." : "The host is still waiting for your decision."
          if (here()) $("detail-error").textContent = msg
          else notice(msg)
        } else if (launch && card?.run && card.run.id !== before.run?.id && here()) {
          await openRun(card.run.id)
        } else {
          if (here()) detail.close()
          notice(card?.run ? "Host reports " + status(card.run).toLowerCase() + "." : "Task changed. Check the board.")
        }
      }
      return sync()
    }
    if (!launch) {
      if (here()) detail.close()
      notice("Result " + body.decision + ".")
    }
    await sync()
    if (launch && here()) await openRun(response.id)
  }, "detail-error")
}
function pairScreen() {
  $("checked").textContent = "Private workspace"
  $("gate").hidden = false
  $("code").value = params.get("pair") || ""
  if ($("code").value) $("pair-help").textContent = "A private invitation is ready. Name this device and confirm to connect to the shared board."
  $("label").value = matchMedia("(pointer: coarse)").matches ? "Phone" : "Desktop"
  $("pair").onsubmit = e => {
    e.preventDefault()
    perform(async () => {
      await api("/pair", { code: $("code").value.trim(), label: $("label").value.trim() })
      location.reload()
    }, "pair-error")
  }
}
async function invite() {
  const { url, qr, code, expires } = await api("/invite", {})
  if (!detail.open) return
  const image = node("img", undefined, "qr")
  image.src = qr
  image.alt = "Scan this invitation with your phone"
  show("Pair a phone", hint("Connect your phone to Tailscale, scan the QR code and confirm on your phone."),
    image, node("code", code), hint("Keep this single-use invitation private. It expires " + time(expires) + "."))
  $("actions").append(action("Copy code", () => copy(code)), action("Copy invitation", () => copy(url), "primary"))
}
$("devices").onclick = () => {
  show("Devices", hint("To install on a phone, open the private board URL, then choose Add to Home Screen from the browser menu."))
  if (state.host) {
    if (state.remoteUrl) {
      $("content").append(node("code", state.remoteUrl), action("Pair a phone", () => perform(invite, "detail-error"), "primary"))
    } else $("content").append(hint("For private access from your phone, run this on the host."), node("code", "node board/server.mjs remote"))
    for (const device of state.devices) {
      const row = node("div", undefined, "row entry")
      row.append(node("span", device.label))
      if (device.current) row.append(hint("This device"))
      else row.append(action("Revoke", () => {
        if (confirm("Disconnect " + device.label + "?")) submit("/revoke", { id: device.id }, detail, "Device disconnected.")
      }, "action issue"))
      $("content").append(row)
    }
  }
  $("actions").append(action("Sign out", () => {
    if (confirm("Sign out? You will need a new code to reconnect.")) perform(async () => {
      await api("/logout", {})
      location.reload()
    }, "detail-error")
  }))
}

// Task editing. Keep the version from when the user opened the editor.
labels.forEach((label, i) => $("lane").add(new Option(label, i)))
for (const name of aliases) {
  $("lead").add(new Option(names[name], name))
  const toggle = node("label"), input = node("input")
  input.type = "checkbox"
  input.value = name
  toggle.append(input, agent(name))
  $("custom").append(toggle)
}
$("workers").onchange = () => { $("custom").hidden = $("workers").value !== "custom" }
function edit(card) {
  editing = card
  $("save-error").textContent = ""
  $("heading").textContent = card.id ? "Edit task" : "New task"
  $("remove").hidden = !card.id
  for (const key of ["title", "brief", "lane", "flow", "lead"]) $(key).value = card[key] ?? ""
  $("workers").value = !card.workers ? "" : card.workers.length === aliases.length ? "all" : "custom"
  for (const input of $("custom").querySelectorAll("input")) input.checked = card.workers ? card.workers.includes(input.value) : false
  $("workers").onchange()
  editor.showModal()
}
$("add").onclick = () => edit({ lane: 0, flow: "swarm" })
$("close").onclick = () => editor.close()
$("remove").onclick = () => {
  if (confirm("Delete this task and its run history from the shared board?")) submit("/delete", ref(editing), editor)
}
$("edit").onsubmit = e => {
  e.preventDefault()
  const title = $("title").value.trim()
  if (!title) return $("title").focus()
  const mode = $("workers").value
  const workers = mode === "custom" ? [...$("custom").querySelectorAll("input:checked")].map(i => i.value) : mode ? aliases : ""
  if (Array.isArray(workers) && workers.length < 2) {
    $("save-error").textContent = "Choose at least two workers."
    return
  }
  submit("/cards", { ...ref(editing), title, brief: $("brief").value.trim(), lane: Number($("lane").value),
    flow: $("flow").value, lead: $("lead").value, workers }, editor)
}
$("import").onclick = () => {
  const cards = legacyCards()
  if (confirm("Import " + cards.length + " cards to this host? Your original cards stay in this browser."))
    perform(async () => {
      const { imported } = await api("/import", { cards })
      try { localStorage.setItem(legacy + ".imported", "yes") } catch {}
      $("import").hidden = true
      await sync()
      notice(imported + (imported === 1 ? " card imported." : " cards imported."))
    })
}

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
if (Recognition) {
  let mic
  const voice = $("voice").textContent
  $("mic").hidden = false
  $("mic").onclick = () => {
    if (mic) return mic.stop()
    if (!confirm("Your browser may send audio to its speech service. Start dictating this task?")) return
    mic = new Recognition()
    mic.lang = navigator.language
    mic.onresult = event => {
      if (!editor.open) return
      const title = ($("title").value + " " + event.results[0][0].transcript).trim()
      $("title").value = title.slice(0, 280)
      $("voice").textContent = title.length > 280 ? "Task limited to 280 characters. Check the text." : "Review the wording before saving."
    }
    mic.onend = () => {
      mic = null
      $("mic").querySelector("span").textContent = "Dictate"
      if ($("voice").textContent === "Listening…") $("voice").textContent = voice
    }
    mic.onerror = () => { $("voice").textContent = "Voice input unavailable. " + voice }
    $("mic").querySelector("span").textContent = "Stop"
    $("voice").textContent = "Listening…"
    try { mic.start() } catch { mic.onerror(); mic.onend() }
  }
  editor.onclose = () => {
    if (mic) {
      mic.onresult = mic.onerror = null
      mic.abort()
    }
    $("voice").textContent = voice
  }
}

// Fetch and confirm an exact route before spending subscription quota.
function brief(card) {
  const el = node("div", undefined, "brief")
  el.append(node("b", card.title))
  if (card.brief) el.append(node("p", card.brief))
  return el
}
function preview(card) {
  if (reconcile) return notice("Waiting for the host. Check the connection.")
  show("Confirm " + card.flow, brief(card), hint("Reading the route…"))
  perform(async () => {
    const plan = await api("/preview", ref(card))
    if (!detail.open) return
    const workers = node("div", undefined, "lineup")
    for (const name of plan.workers) workers.append(agent(name))
    show("Confirm " + card.flow, brief(card),
      hint("The host will share this task and brief with the agents below. They can propose a result without accessing files."),
      node("h3", "Workers"), workers, node("h3", "Lead"), agent(plan.lead), hint(plan.reason),
      hint("This uses subscription quota." + (plan.workers.includes(plan.lead) ? " The lead also runs as a separate worker." : "")))
    $("actions").append(action("Back", () => detail.close()), action("Launch " + card.flow,
      () => commit("/launch", { ...ref(card), ticket: plan.ticket }, card), "primary"))
  }, "detail-error")
}

const titles = { queued: "Queued", running: "Running", cancelling: "Stop requested", review: "Review result",
  approved: "Approved", rejected: "Rejected", interrupted: "Interrupted", failed: "Failed", cancelled: "Cancelled" }
const status = run => titles[run.state] || run.state
function track(container, run) {
  for (const {name, state} of [...run.workers, { name: run.lead, state: run.leadState }]) {
    const item = node("div", undefined, "entry row")
    item.append(agent(name), node("span", state, "step " + state))
    container.append(item)
  }
  container.lastElementChild.firstElementChild.append(node("small", "Lead"))
}
async function openRun(id) {
  if (!/^[\w-]{1,96}$/.test(id)) return
  if (viewing?.id !== id) show("Run details", hint("Loading…"))
  const token = viewing = { id }
  let run
  try { run = await api("/runs/" + id) }
  catch (e) {
    if (viewing === token) $("detail-error").textContent = e.message
    return
  }
  if (viewing !== token || !detail.open) return
  const scrollTop = detail.scrollTop
  const steps = node("div", undefined, "steps")
  track(steps, run)
  show(status(run), brief(run), hint(flow(run) + " · " + time(run.started)), steps)
  viewing = run
  if (run.reason) $("content").append(hint(run.reason))
  if (run.error) $("content").append(node("p", run.error, "issue"))
  if (run.state === "interrupted" && !run.result) $("content").append(hint("Some providers may still be running. Check the host before starting again."))
  if (active(run) && run.state !== "cancelling") $("actions").append(action("Request stop", () => {
    if (confirm("Request a stop? Providers may continue processing requests they already received."))
      submit("/cancel", { id }, detail, "Stop requested.")
  }, "issue action"))
  if (run.result) {
    $("content").append(node("pre", run.result), action("Copy result", () => copy(run.result)))
    if (["approved", "rejected"].includes(run.state))
      $("content").append(hint("Your decision applies to this proposal only. No files were changed."))
    if (run.state === "review") {
      $("content").append(hint("Approve to mark this task done. Reject to return it to To do. Neither action edits files or calls agents."))
      if (run.reviewExpires) $("content").append(hint("Review by " + time(run.reviewExpires) + "."))
      const decide = decision => commit("/review", { id, decision }, run)
      $("actions").append(action("Reject", () => decide("rejected"), "action issue"), action("Approve", () => decide("approved"), "primary"))
    }
  }
  detail.scrollTop = scrollTop
}
function historyFor(card) {
  show("Run history", hint("Loading…"))
  perform(async () => {
    const { runs } = await api("/history?card=" + encodeURIComponent(card.id))
    if (!detail.open) return
    show("Run history", ...runs.map(r => action(status(r) + " · " + names[r.lead] + " · " + time(r.started), () => openRun(r.id), "entry action")))
  }, "detail-error")
}

let moreReports = false
function nativeReports() {
  const runs = state.native
  $("report-help").textContent = !runs ? "Saved reports unavailable." : !runs.length ?
    "Say “Run a native swarm” in Codex to save worker reports here." :
    "Open a run to read or copy each worker’s report, including partial results."
  $("all-reports").hidden = !(runs?.length > 3)
  $("all-reports").textContent = moreReports ? "Show fewer" : "Show all " + runs?.length
  $("reports").replaceChildren(...(runs || []).slice(0, moreReports ? 50 : 3).map(run => {
    const row = action(undefined, () => openNative(run.id), "entry row")
    const label = node("span", run.title || "Native swarm")
    label.append(node("small", time(run.createdAt) + " · " + run.workers.map(w => w.name).join(", ")))
    row.append(label, node("span", run.status, "step " + run.status))
    return row
  }))
}
$("all-reports").onclick = () => { moreReports = !moreReports; nativeReports() }
async function openNative(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return
  if (viewing?.native !== id) {
    history.replaceState(null, "", "#native=" + id)
    show("Native swarm", hint("Loading…"))
  }
  const token = viewing = { native: id }
  let run
  try { run = await api("/native/" + id) }
  catch (e) {
    if (viewing === token) $("detail-error").textContent = e.message
    return
  }
  if (viewing !== token || !detail.open) return
  const top = detail.scrollTop
  const previous = $("content").querySelectorAll("details")
  show("Native swarm", brief(run), hint(time(run.createdAt) + " · " + run.status))
  viewing = { native: id, updatedAt: run.updatedAt, status: run.status }
  if (run.status === "interrupted") $("content").append(hint("This run stopped updating. The saved reports are still available."))
  run.workers.forEach((w, index) => {
    const panel = node("details", undefined, "report")
    const title = node("summary", w.name)
    title.append(node("span", w.partial ? w.status + " · partial" : w.status, "step " + (w.partial ? "partial" : w.status)))
    panel.append(title)
    if (w.error) panel.append(node("p", w.error, "issue"))
    if (w.text) panel.append(action("Copy report", () => copy(w.text)), node("pre", w.text))
    if (!w.text && !w.error) panel.append(hint(w.status === "running" ? "Waiting for output…" : "No report saved."))
    panel.open = previous[index]?.open ?? !!w.error
    $("content").append(panel)
  })
  detail.scrollTop = top
}

function request(card) {
  const start = card.lead ? "Have " + (names[card.lead] || "Auto") + " lead" : "Run"
  const team = !card.workers ? "" : card.workers.length === aliases.length ? " with all five" :
    " with " + card.workers.map(n => names[n]).join(", ")
  return start + (card.flow === "arena" ? " an arena" : " a swarm") + team + " to " + card.title +
    (card.brief ? "\n" + card.brief : "")
}
function tile(card) {
  const el = node("article"), run = card.run
  el.draggable = !locked(card)
  el.ondragstart = e => { dragged = card; e.dataTransfer.setData("text/plain", card.title) }
  el.ondragend = () => { dragged = null }
  const body = action(undefined, () => locked(card) ? openRun(run.id) : edit(card), "title")
  const team = card.workers.length === 5 ? " · All five" : card.workers.length ? " · " + card.workers.length + " workers" : ""
  body.append(node("small", flow(card) + team), node("b", card.title))
  const row = node("div", undefined, "row")
  const completed = run?.workers.filter(w => w.state === "done").length
  row.append(active(run) ? node("span", completed + "/" + run.workers.length + " workers done") : agent(locked(card) ? run.lead : card.lead))
  el.append(body, row)
  if (locked(card)) {
    if (active(run)) {
      const steps = node("div", undefined, "mini")
      track(steps, run)
      el.append(steps)
    }
    row.append(action(status(run), () => openRun(run.id), run.state === "review" ? "review" : "action"))
  } else {
    if (state.runner) row.append(action("Preview", () => preview(card), "action preview"))
    const tools = node("div", undefined, "row tools")
    tools.append(action("Copy request", () => copy(request(card)), "copy"))
    if (run) row.append(action(status(run), () => openRun(run.id), "action"))
    if (run || card.hasRuns) tools.append(action("History", () => historyFor(card), "copy"))
    el.append(tools)
  }
  return el
}
function render() {
  const reviews = state.cards.filter(c => c.run?.state === "review")
  $("reviews").hidden = !reviews.length
  $("reviews").textContent = reviews.length === 1 ? "1 result ready for review" : reviews.length + " results ready for review"
  $("reviews").onclick = () => openRun(reviews[0].run.id)
  $("lanes").replaceChildren(...labels.map((label, lane) => {
    const col = node("section", undefined, "lane")
    const tasks = state.cards.filter(c => c.lane === lane)
    const h = node("h3", label)
    h.append(node("span", tasks.length))
    const plus = action("+", () => edit({ lane, flow: "swarm" }), "square")
    plus.setAttribute("aria-label", "Add to " + label)
    h.append(plus)
    col.append(h, ...tasks.map(tile))
    if (!tasks.length) col.append(action(["+ Add a task", "Move work here", "Move finished tasks here"][lane], plus.onclick, "empty"))
    col.ondragover = e => { if (dragged) { e.preventDefault(); col.classList.add("over") } }
    col.ondragleave = e => { if (!col.contains(e.relatedTarget)) col.classList.remove("over") }
    col.ondrop = e => {
      e.preventDefault()
      col.classList.remove("over")
      if (dragged && dragged.lane !== lane) {
        const { title, brief, flow, lead, workers } = dragged
        submit("/cards", { ...ref(dragged), title, brief, flow, lead, workers, lane })
      }
      dragged = null
    }
    return col
  }))
}

function followLink() {
  if (location.hash === "#usage") {
    if (matchMedia("(max-width:1100px)").matches) window.scrollTo(0, 0)
    return refreshOnReturn()
  }
  const report = new URLSearchParams(location.hash.slice(1)).get("native")
  if (report && state) return openNative(report)
  const id = new URLSearchParams(location.hash.slice(1)).get("run")
  if (!id || !state) return
  history.replaceState(null, "", "/")
  openRun(id)
}

async function sync() {
  const token = syncing = {}
  try {
    const next = await api("/state")
    if (syncing !== token) return
    const previous = state
    state = next
    $("offline").hidden = true
    if (!previous || previous.runner !== state.runner) {
      $("help").textContent = state.runner ? "Preview a route before launch. Tap a task to edit it or follow its progress." :
        "Copy a request into your coding agent. To launch from here, restart the board on the host with --runner."
    }
    if (!previous) {
      $("top").classList.remove("loading")
      $("scope").textContent = state.host ? "Host workspace" : "Paired device"
      $("import").hidden = !legacyCards().length
      main.hidden = false
      refresh()
      startNotifications($("alerts"), api)
      followLink()
    }
    if (!previous || state.runner !== previous.runner || JSON.stringify(state.cards) !== JSON.stringify(previous.cards)) {
      render()
      if (previous) for (const {run} of state.cards) {
        if (run?.state === "review" && !previous.cards.some(c => c.run?.id === run.id && c.run.state === "review")) reviewReady(run.id)
      }
    }
    if (!previous || JSON.stringify(state.native) !== JSON.stringify(previous.native)) {
      nativeReports()
      if (!previous && location.hash === "#runs") $("runs").scrollIntoView()
      const latest = state.native?.find(r => r.id === viewing?.native)
      if (latest && viewing.updatedAt && (latest.updatedAt !== viewing.updatedAt || latest.status !== viewing.status))
        await openNative(latest.id)
    }
    if (reconcile) {
      const complete = reconcile
      reconcile = null
      await complete()
    }
    if (viewing && (active(viewing) || viewing.state === "review")) {
      const latest = state.cards.find(c => c.run?.id === viewing.id)?.run
      if (!latest || latest.state !== viewing.state || active(viewing) && latest.updated !== viewing.updated) await openRun(viewing.id)
    }
  } catch (e) {
    if (syncing !== token) return
    if (!state) {
      if (e.status === 401) pairScreen()
      else {
        $("checked").textContent = "Host unavailable"
        $("top").classList.add("retry")
      }
    } else $("offline").hidden = false
  } finally { if (syncing === token) syncing = null }
}
$("refresh").onclick = () => { if (state) refresh(); sync() }
$("usage-refresh").onclick = refresh
window.addEventListener("hashchange", followLink)
function poll() { if (!document.hidden && !syncing && !busy && $("gate").hidden) sync() }
function refreshOnReturn() {
  if (!state || document.hidden || detail.open || editor.open || Date.now() - attempted < minute) return
  const rect = $("usage").getBoundingClientRect()
  if (rect.bottom > 0 && rect.top < innerHeight) refresh()
}
const auto = $("automatic")
const autoKey = "orchestrino.autoUsage"
try { auto.checked = localStorage.getItem(autoKey) === "true" } catch {}
auto.onchange = () => {
  try { localStorage.setItem(autoKey, String(auto.checked)) } catch {}
  if (auto.checked) refreshOnReturn()
}
setInterval(() => {
  if (!state || document.hidden) return
  if (checkedAt && Date.now() - checkedAt > 2 * minute && !$("usage-warning").textContent)
    $("usage-warning").textContent = "Older reading. Refresh to check current limits."
  if (auto.checked) refreshOnReturn()
}, 5000)
document.addEventListener("visibilitychange", () => { poll(); refreshOnReturn() })
setInterval(poll, 3000)
if (params.has("pair")) {
  history.replaceState(null, "", params.get("view") === "usage" ? "/#usage" : "/")
  pairScreen()
} else sync()
