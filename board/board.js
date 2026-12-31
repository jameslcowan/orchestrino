import { startNotifications, reviewReady } from "./notify.js"
import { kanban } from "./lanes.js"

const $ = id => document.getElementById(id)
const node = (tag, text, style) => {
  const el = document.createElement(tag)
  if (text !== undefined) el.textContent = text
  if (style) el.className = style
  return el
}
const models = { neon: "Neon", gpt: "GPT", claude: "Claude", grok: "Grok", copilot: "Copilot" }
const aliases = Object.keys(models)
const names = { ...models, antigravity: "Antigravity" }
const hints = { neon: "Check Google AI Ultra", gpt: "Use /status in Codex", claude: "Use /usage in Claude Code",
  grok: "Check xAI in OpenCode or /usage in Grok", copilot: "Check Copilot in OpenCode", antigravity: "Check agy usage" }
const labels = ["To do", "In progress", "Done"]
const count = n => Number.isFinite(n) ? n.toLocaleString() : "—"
const time = t => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
function agent(name) {
  const el = node("span", name === "auto" ? "Auto" : name ? names[name] || "Other" : "Default", "agent")
  const logo = node("img")
  logo.alt = ""
  logo.src = "/" + ({ neon: "gemini", antigravity: "gemini", gpt: "openai", copilot: "githubcopilot" }[name] || (names[name] ? name : "mark")) + ".svg"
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
function provider({ name, fix, tokens, windows, source, checked }) {
  const el = node("details", undefined, "provider")
  el.id = "plan-" + name
  el.open = !!$(el.id)?.open
  const summary = node("summary")
  el.append(summary)
  const percent = n => n.toLocaleString(undefined, {maximumFractionDigits:2}) + "%"
  // Keep every reset visible, even when a different window has the lowest balance.
  const sorted = [...windows].sort((a, b) => (a.left ?? Infinity) - (b.left ?? Infinity))
  for (const w of sorted.length ? sorted : [undefined]) {
    const main = w === sorted[0]
    const title = ({ "5h":"5 hours", "7d":"7 days", monthly:"Monthly", weekly:"Weekly" })[w?.period] || w?.period || "Plan"
    const row = node("span", undefined, "row allowance")
    const label = main ? agent(name) : node("span", title)
    if (main && w) label.append(node("span", title, "period"))
    row.append(label, node("span", w?.expired ? "Awaiting update" : w?.left == null ? "Unavailable" : percent(w.left) + " left",
      w?.left == null ? "issue" : "left"))
    summary.append(row)
    if (main && w?.left != null) {
      const meter = node("progress")
      meter.max = 100
      meter.value = w.left
      meter.setAttribute("aria-label", names[name] + " " + title + " remaining")
      if (w.left < 15) meter.className = "low"
      summary.append(meter)
    }
    const reset = node("span", undefined, "reset")
    if (w?.reset) {
      const clock = node("time", time(w.reset))
      clock.dateTime = new Date(w.reset).toISOString()
      const remaining = node("span", w.expired ? "Reset passed" : "")
      if (!w.expired) {
        remaining.dataset.reset = w.reset
        remaining.dataset.plan = names[name]
      }
      reset.append(remaining, clock)
    } else reset.textContent = "Reset unavailable"
    summary.append(reset)
    if (w?.left != null) el.append(node("p", title + " · " + percent(100 - w.left) + " used" + (w.detail ? " · " + w.detail : "")))
    else if (w?.detail) el.append(node("p", w.detail))
  }
  if (!windows.length) el.append(node("p", "Quota unavailable · " + hints[name], "issue"))
  source ??= sorted.find(w => w.source)?.source
  if (source) {
    const direct = ["Codex CLI", "Claude Code", "Grok CLI", "Grok Build", "Antigravity CLI"].includes(source)
    el.append(node("p", "Source · " + source + (direct ? "" : " via OpenCode") + (checked ? " · checked " + time(checked) : ""), "source"))
  }
  el.append(node("p", name === "antigravity" ? "Gemini quota is separate from Neon in OpenCode. Token count unavailable." :
    "OpenCode · " + count(tokens) + " tokens in 7 days", "source"))
  if (fix) el.append(node("p", "OpenCode · " + fix, "issue"))
  return el
}

const minute = 60000
let attempted = 0, expiry
function countdown(ms) {
  const m = Math.ceil(ms / minute), h = Math.floor(m / 60)
  if (!h) return m + "m"
  if (h < 24) return h + "h" + (m % 60 ? " " + m % 60 + "m" : "")
  return Math.floor(h / 24) + "d" + (h % 24 ? " " + h % 24 + "h" : "")
}
function displayPlans(plans) {
  // A reset invalidates the last balance, even when the server is offline.
  clearTimeout(expiry)
  const now = Date.now()
  for (const { windows } of plans) for (const w of windows) {
    if (!Number.isFinite(w.reset) || w.reset <= 0 || w.reset > 8.64e15) w.reset = null
    else if (w.reset <= now) Object.assign(w, { left: null, detail: "", expired: true })
  }
  const reporting = plans.filter(s => s.windows.length && s.windows.every(w => w.left != null && w.reset)).length
  $("coverage").textContent = reporting + " of " + plans.length + " with limits and resets"
  const focused = document.activeElement?.closest(".provider")?.id
  const lowest = plan => Math.min(Infinity, ...plan.windows.map(w => w.left ?? Infinity))
  $("providers").replaceChildren(...[...plans].sort((a,b) => lowest(a) - lowest(b)).map(provider))
  if (focused) $(focused)?.querySelector("summary").focus({ preventScroll:true })

  // One local timer for all plans. Only change text until a balance expires.
  const counters = [...$("providers").querySelectorAll("[data-reset]")].sort((a,b) => a.dataset.reset - b.dataset.reset)
  function tick() {
    const stamp = Date.now()
    let next = Infinity, upcoming = "Reset times unavailable"
    const stale = stamp - checkedAt > 2 * minute || $("usage-warning").textContent
    for (const el of counters) {
      const ms = Number(el.dataset.reset) - stamp
      if (ms <= 0) return displayPlans(plans)
      const duration = countdown(ms), text = "Resets in " + duration
      if (el === counters[0]) upcoming = el.dataset.plan + (stale ? " in " + duration + " · stale" : " resets in " + duration)
      if (el.textContent !== text) el.textContent = text
      next = Math.min(next, (ms - 1) % minute + 1)
    }
    if ($("next-time").textContent !== upcoming) $("next-time").textContent = upcoming
    if (next < Infinity) expiry = setTimeout(tick, next)
  }
  tick()
}

async function refresh() {
  if ($("usage-refresh").disabled) return
  attempted = Date.now()
  $("refresh").disabled = $("usage-refresh").disabled = true
  $("usage-refresh").textContent = "Checking…"
  $("checked").textContent = "Checking activity…"
  if (!checkedAt) $("next-time").textContent = "Checking plans…"
  try {
    const data = await api("/overview")
    $("resources").hidden = !data.resources
    $("resources").textContent = data.resources || ""
    sessions = data.sessions
    activity()
    const plans = data.subscriptions
    const accounts = plans.filter(s => aliases.includes(s.name))
    const verified = accounts.filter(s => s.fix === "").length
    $("checks").textContent = accounts.some(s => s.fix === null) ? "OpenCode sign-in check unavailable." :
      "OpenCode · " + verified + " of " + accounts.length + " sign-ins verified"
    $("totals").textContent = "OpenCode · last 7 days · " + count(data.tokens) + " tokens · " + count(data.steps) + " steps"
    checkedAt = data.checked
    $("usage-time").textContent = "Checked " + time(checkedAt)
    $("usage-warning").textContent = ""
    displayPlans(plans)
    $("checked").textContent = "Usage " + new Date(checkedAt).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})
  } catch {
    $("checked").textContent = checkedAt ? "Usage out of date" : "Usage unavailable"
    if (!checkedAt) $("usage-time").textContent = "Usage unavailable"
    $("next-time").textContent = "Refresh to check limits"
    $("usage-warning").textContent = checkedAt ? "Refresh failed. Showing the previous reading." : "Check the host and try again."
  } finally {
    $("refresh").disabled = $("usage-refresh").disabled = false
    $("usage-refresh").textContent = "Refresh"
  }
}

// Usage snapshots stay in memory. Live board reads never poll providers.
const main = document.querySelector("main"), editor = $("editor"), detail = $("detail")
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

async function api(path, body, signal, wait) {
  const headers = { "X-Orchestrino": "board" }
  if (wait) headers["X-Orchestrino-Since"] = state.revision
  if (body) headers["Content-Type"] = "application/json"
  const timeout = AbortSignal.timeout(wait || path !== "/state" ? 24000 : 8000)
  const res = await fetch(path, { headers, method: body ? "POST" : "GET", body: JSON.stringify(body),
    cache: "no-store", redirect: "error", signal: signal && AbortSignal.any ? AbortSignal.any([signal,timeout]) : timeout }).catch(() => null)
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

function notice(text, jump, lane) {
  clearTimeout(timer)
  $("toast").replaceChildren(node("span",text))
  if (jump) $("toast").append(action("View " + lane, () => {
    jump()
    $("toast").replaceChildren()
  }))
  timer = setTimeout(() => { if (!$("toast").matches(":focus-within")) $("toast").replaceChildren() }, jump ? 6500 : 3600)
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
let queueOrigin
function closeDetail() {
  if (viewing?.native) history.replaceState(null, "", queueOrigin ? "/" : "#runs")
  detail.close()
}
$("dismiss").onclick = detail.oncancel = closeDetail
detail.onclose = () => {
  if (detail.open) return
  viewing = null
  $("content").replaceChildren()
  $("actions").replaceChildren()
  if (queueOrigin) {
    const { key, index } = queueOrigin
    queueOrigin = null
    const rows = [...$("decisions").children]
    const target = rows.find(el => el.dataset.key === key) || rows[Math.min(index, rows.length - 1)] || $("add")
    // A keyboard user can move focus before the asynchronous close event.
    if (!$("decisions").contains(document.activeElement)) target.focus({ preventScroll: true })
  }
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
    if (here()) detail.close()
    if (launch) notice("Run started.", () => openRun(response.id), "progress")
    else notice("Result " + body.decision + ".")
    await sync()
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
  if (qr) image.src = qr
  image.alt = "Scan this invitation with your phone"
  show("Pair a device", hint("Connect the other device to Tailscale. " + (qr ? "Scan the QR code or open the private invitation." : "Open the private invitation in its browser.")),
    ...(qr ? [image] : []), node("code", code), hint("Keep this single-use invitation private. It expires " + time(expires) + "."))
  $("actions").append(action("Copy code", () => copy(code)), action("Copy invitation", () => copy(url), "primary"))
}
// Share the canonical origin only. Never copy an invitation, report id or pairing code.
let installPrompt
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone
const pinTip = () => {
  let seen = false
  try { seen = localStorage.getItem("orchestrino.pin") === "seen" } catch {}
  $("save-access").hidden = !state || state.host || installed() || seen
}
function dismissPin() {
  try { localStorage.setItem("orchestrino.pin", "seen") } catch {}
  $("save-access").hidden = true
}
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault()
  installPrompt = event
  pinTip()
})
window.addEventListener("appinstalled", () => { installPrompt = null; dismissPin() })
$("skip-pin").onclick = dismissPin
$("pin").onclick = () => $("devices").click()
$("devices").onclick = () => {
  const url = state.host ? state.remoteUrl : location.origin
  show("Devices", node("strong", url ? "Private board link" : "On this computer"),
    hint(url ? "Open this link on a paired device connected to Tailscale." : "Run orchestrino open to return to this board."))
  if (url) $("content").append(node("code", url), action("Copy board link", () => copy(url)))
  if (!installed()) {
    if (installPrompt) {
      $("content").append(action("Install Orchestrino", async () => {
        const prompt = installPrompt
        installPrompt = null
        if (!prompt) return
        await prompt.prompt()
        if ((await prompt.userChoice).outcome === "accepted") dismissPin()
        $("devices").click()
      }, "primary"))
    } else {
      $("content").append(hint("On iPhone or iPad, tap Share in Safari, then Add to Home Screen. On Android, choose Install app or Add to Home screen in the browser menu. You can also bookmark this page."))
    }
  }
  if (state.host) {
    if (state.remoteUrl) {
      $("content").append(action("Pair a device", () => perform(invite, "detail-error"), "primary"))
    } else $("content").append(hint("For private access from another device, run this on the host."), node("code", "orchestrino remote"))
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
const nativeKind = run => run?.workflow === "arena" ? "Native arena" : "Native swarm"
function nativeReports() {
  const runs = state.native
  $("report-help").textContent = !runs ? "Saved reports unavailable." : !runs.length ?
    "Say “Run a native swarm” in Codex to save worker reports here." :
    "Open a run to read or copy each worker’s report, including partial results."
  $("all-reports").hidden = !(runs?.length > 3)
  $("all-reports").textContent = moreReports ? "Show fewer" : "Show all " + runs?.length
  $("reports").replaceChildren(...(runs || []).slice(0, moreReports ? 50 : 3).map(run => {
    const row = action(undefined, () => openNative(run.id), "entry row")
    const label = node("span", run.title || nativeKind(run))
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
    show("Native report", hint("Loading…"))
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
  show(nativeKind(run), brief(run), hint(time(run.createdAt) + " · " + run.status))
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
    panel.open = previous[index]?.open ?? (!!w.error || w.phase === "synthesize")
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
function moveTask(card, lane) {
  if (locked(card) || lane === card.lane) return
  const { title, brief, flow, lead, workers } = card
  submit("/cards", { ...ref(card), title, brief, flow, lead, workers, lane })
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
    const move = node("label","Move","move")
    const select = node("select",undefined,"move-task")
    select.setAttribute("aria-label","Move " + card.title)
    labels.forEach((name,i) => select.add(new Option(name,i,false,i === card.lane)))
    select.onchange = () => {
      const lane = select.selectedIndex
      select.selectedIndex = card.lane
      moveTask(card,lane)
    }
    move.append(select)
    tools.append(move)
    if (run) row.append(action(status(run), () => openRun(run.id), "action"))
    if (run || card.hasRuns) tools.append(action("History", () => historyFor(card), "copy"))
    el.append(tools)
  }
  return el
}
function reportCard(run) {
  const el = node("article",undefined,"native")
  const body = action(undefined, () => openNative(run.id), "title")
  const finished = run.workers.filter(w => w.status === "completed" && !w.partial).length
  const outcome = run.status === "completed" && finished !== run.workers.length ? "partial" : run.status
  const tag = node("small", nativeKind(run), "row")
  tag.append(node("span", outcome, "step " + outcome))
  const workers = node("span",undefined,"voices")
  for (const worker of run.workers) {
    const voice = node("span",undefined,worker.partial ? "partial" : worker.status)
    voice.title = worker.name + " · " + (worker.partial ? "partial" : worker.status)
    workers.append(voice)
  }
  const foot = node("span",undefined,"row team-progress")
  const unit = run.workers.some(w => w.phase) ? " steps" : " finished"
  foot.append(workers,node("span",finished + "/" + run.workers.length + unit))
  body.append(tag,node("b",run.title || nativeKind(run)),foot,node("time",time(run.createdAt)))
  el.append(body)
  return el
}

function column({ lane, name }, index) {
  const col = node("section",undefined,"lane")
  col.setAttribute("aria-label",name)
  const title = node("h3",name)
  title.append(node("span"))
  const list = node("div",undefined,"stack")
  const text = ["Add a task", "Start or move a task here", "Results appear here for review", "Finished work lands here"][index]
  if (lane !== null) {
    const plus = action("+", () => edit({lane,flow:"swarm"}), "square")
    plus.setAttribute("aria-label","Add to " + name)
    title.append(plus)
    col.ondragover = e => { if (dragged) { e.preventDefault(); col.classList.add("over") } }
    col.ondragleave = e => { if (!col.contains(e.relatedTarget)) col.classList.remove("over") }
    col.ondrop = e => {
      e.preventDefault()
      col.classList.remove("over")
      if (dragged) moveTask(dragged,lane)
      dragged = null
    }
  }
  col.append(title, list, index === 0 ? action("+ " + text, () => edit({lane,flow:"swarm"}), "empty") : node("p",text,"empty"))
  return col
}

const updateBoard = kanban($("lanes"), $("stages"), column, item => item.task ? tile(item.task) : reportCard(item.report),
  (text, jump, name) => {
    if (jump) notice(text,jump,name)
    else $("announcer").textContent = text
  })
// Filter the current board in memory only. Reports, output and private briefs
// stay outside the index, and a search must never trigger a status animation.
const query = $("query")
function filterBoard(filterChanged = false) {
  const words = query.value.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const match = (title, kind, team) => {
    const text = [title,kind,...team].join(" ").toLowerCase()
    return words.every(word => text.includes(word))
  }
  const cards = !words.length ? state.cards : state.cards.filter(c => {
    const crew = c.run ? [c.run.lead,...c.run.workers.map(w => w.name)] : [c.lead,...(c.workers || [])]
    return match(c.title,flow(c),crew.map(n => names[n] || n))
  })
  const native = !words.length ? state.native : state.native?.filter(r =>
    match(r.title, nativeKind(r), r.workers.map(w => w.name)))
  const size = cards.length + (native?.length || 0)
  $("matches").textContent = !words.length ? "" : size ? String(size) + " found" : "No matches"
  updateBoard({cards,native,runner:state.runner},{filterChanged})
}
function find(open) {
  $("board-nav").hidden = open
  $("finder").hidden = !open
  if (open) query.focus()
  else {
    query.value = ""
    filterBoard(true)
    $("find").focus({preventScroll:true})
  }
}
$("find").onclick = () => find(true)
$("clear-query").onclick = () => find(false)
query.oninput = () => filterBoard(true)
document.addEventListener("keydown", e => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || !$("lanes").clientWidth || document.querySelector("dialog[open]")) return
  if (e.key === "Escape" && !$("finder").hidden) { e.preventDefault(); find(false) }
  if (e.key === "/" && !e.target.closest("input,textarea,select,[contenteditable]")) { e.preventDefault(); find(true) }
})
// Reviews require an explicit decision. Opening a failure only clears its
// reminder in this browser. It never changes the shared task or retries it.
const seenIssues = new Set()
try {
  const seen = JSON.parse(localStorage.getItem("orchestrino.seenIssues") || "[]")
  if (Array.isArray(seen)) for (const key of seen.slice(-100)) seenIssues.add(key)
} catch {}
function inspected(key) {
  seenIssues.add(key)
  if (seenIssues.size > 100) seenIssues.delete(seenIssues.values().next().value)
  try { localStorage.setItem("orchestrino.seenIssues", JSON.stringify([...seenIssues])) } catch {}
  attention()
}
let expandedQueue = false, previousQueue
$("reviews").onclick = () => { expandedQueue = !expandedQueue; attention() }
function attention() {
  const items = []
  for (const {title,run} of state.cards) {
    if (!["review","failed","interrupted"].includes(run?.state)) continue
    const review = run.state === "review", key = run.id + "/" + run.state
    if (review || !seenIssues.has(key)) items.push({key, title, id:run.id, review, name:run.lead,
      label:review ? "Ready for review" : status(run), at:run.updated || run.started, due:run.reviewExpires})
  }
  for (const run of state.native || []) {
    const key = "native/" + run.id + "/" + run.status
    if (!["partial","failed","interrupted"].includes(run.status) || seenIssues.has(key)) continue
    items.push({key, id:run.id, native:true, title:run.title || nativeKind(run),
      label:run.status === "partial" ? "Partial report" : titles[run.status], at:run.updatedAt})
  }
  items.sort((a,b) => Number(!a.review) - Number(!b.review) ||
    (a.review ? (a.due || Infinity) - (b.due || Infinity) || a.at - b.at : b.at - a.at))
  const queue = $("decisions"), more = $("reviews")
  if (items.length <= 3) expandedQueue = false
  const snapshot = JSON.stringify([expandedQueue, items])
  if (previousQueue === snapshot) return
  previousQueue = snapshot
  const focused = queue.contains(document.activeElement) && document.activeElement.dataset.key
  $("attention").hidden = !items.length
  $("attention-count").textContent = items.length
  more.hidden = items.length <= 3
  more.textContent = expandedQueue ? "Show less" : "Show all " + items.length
  more.setAttribute("aria-expanded", String(expandedQueue))
  queue.replaceChildren(...items.slice(0, expandedQueue ? items.length : 3).map((item, index) => {
    const row = action(undefined, async () => {
      queueOrigin = { key: item.key, index }
      if (item.native) await openNative(item.id)
      else await openRun(item.id)
      if (!item.review && (viewing?.native === item.id || viewing?.id === item.id) && !$("detail-error").textContent) inspected(item.key)
    }, "decision" + (item.review ? "" : " problem"))
    row.dataset.key = item.key
    const title = node("span", undefined, "decision-title")
    title.append(node("span", item.title))
    const who = item.native ? "Native" : names[item.name] || "Team"
    title.append(node("small", who + " · " + item.label + (item.at ? " · " + time(item.at) : "")))
    const icon = agent(item.name).querySelector("img") || agent().querySelector("img")
    const mark = node("span", undefined, "agent")
    if (item.native) icon.src = "/mark.svg"
    mark.append(icon)
    row.append(mark, title, node("span", item.review ? "Review" : "Inspect", "decision-action"))
    return row
  }))
  if (focused) ([...queue.children].find(el => el.dataset.key === focused) || queue.firstChild || $("add")).focus({preventScroll:true})
}
function render() {
  attention()
  filterBoard()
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

let nextSync
async function sync(wait = false) {
  clearTimeout(nextSync)
  syncing?.abort()
  const token = syncing = new AbortController()
  const stale = () => syncing !== token || token.signal.aborted
  let delay = 3000
  try {
    const next = await api("/state", undefined, token.signal, wait)
    if (stale()) return
    if (wait && (busy || dragged)) { delay = 300; return }
    const previous = state
    state = next
    if (state.revision) delay = 100
    $("offline").hidden = true
    $("live").textContent = "Live"
    if (!previous || previous.runner !== state.runner) {
      $("help").textContent = state.runner ? "Preview and launch OpenCode teams here. Native reports are read-only." :
        "Native reports are read-only. To launch OpenCode teams here, restart the board on the host with --runner."
    }
    if (!previous) {
      $("top").classList.remove("loading")
      $("scope").textContent = state.host ? "Host workspace" : "Paired device"
      $("import").hidden = !legacyCards().length
      main.hidden = false
      pinTip()
      refresh()
      startNotifications($("alerts"), api)
      followLink()
    }
    const reportsChanged = !previous || JSON.stringify(state.native) !== JSON.stringify(previous.native)
    if (reportsChanged || state.runner !== previous.runner || JSON.stringify(state.cards) !== JSON.stringify(previous.cards)) {
      render()
      if (previous) {
        const pending = new Set(previous.cards.filter(c => c.run?.state === "review").map(c => c.run.id))
        for (const {run} of state.cards) if (run?.state === "review" && !pending.has(run.id)) reviewReady(run.id)
      }
    }
    if (reportsChanged) {
      nativeReports()
      if (!previous && location.hash === "#runs") $("runs").scrollIntoView()
      const latest = state.native?.find(r => r.id === viewing?.native)
      if (latest && viewing.updatedAt && (latest.updatedAt !== viewing.updatedAt || latest.status !== viewing.status))
        await openNative(latest.id)
      if (stale()) return
    }
    if (reconcile) {
      const complete = reconcile
      reconcile = null
      await complete()
      if (stale()) return
    }
    if (viewing && (active(viewing) || viewing.state === "review")) {
      const latest = state.cards.find(c => c.run?.id === viewing.id)?.run
      if (!latest || latest.state !== viewing.state || active(viewing) && latest.updated !== viewing.updated) await openRun(viewing.id)
    }
  } catch (e) {
    if (stale()) return
    delay = 3000
    if (!state) {
      if (e.status === 401) pairScreen()
      else {
        $("checked").textContent = "Host unavailable"
        $("top").classList.add("retry")
      }
    } else {
      $("offline").hidden = false
      $("live").textContent = "Offline"
    }
  } finally {
    if (syncing === token) {
      syncing = null
      if (!document.hidden && $("gate").hidden) nextSync = setTimeout(poll, delay)
    }
  }
}
$("refresh").onclick = () => { if (state) refresh(); sync() }
$("usage-refresh").onclick = refresh
window.addEventListener("hashchange", followLink)
window.addEventListener("offline", () => {
  if (!state) return
  $("offline").hidden = false
  $("live").textContent = "Offline"
  syncing?.abort()
})
window.addEventListener("online", () => { if (state && !document.hidden && !busy) sync() })
function poll() {
  if (document.hidden || syncing || !$("gate").hidden) return
  if (busy || dragged) nextSync = setTimeout(poll, 300)
  else sync(!!state?.revision && $("offline").hidden)
}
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
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearTimeout(nextSync)
    syncing?.abort()
  } else if ($("gate").hidden) {
    if (!busy) sync()
    else nextSync = setTimeout(poll, 300)
    refreshOnReturn()
  }
})
if (params.has("pair")) {
  history.replaceState(null, "", params.get("view") === "usage" ? "/#usage" : "/")
  pairScreen()
} else sync()
