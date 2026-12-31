// Replay locally from elapsed session times. No requests leave the page.
const reduced = matchMedia("(prefers-reduced-motion: reduce)")
let stop = () => {}
const byId = id => document.getElementById(id)
const clock = seconds => [Math.floor(seconds / 60), String(seconds % 60).padStart(2, "0")].join(":")

for (const group of document.querySelectorAll(".switch")) {
  const choices = [...group.querySelectorAll("button")]
  const select = chosen => {
    if (group.closest("#replay")) stop()
    for (const button of choices) {
      button.setAttribute("aria-pressed", button === chosen)
      byId(button.getAttribute("aria-controls")).hidden = button !== chosen
    }
  }
  for (const button of choices) button.onclick = () => select(button)
  select(choices[0])
  group.hidden = false
}

for (const record of document.querySelectorAll("[data-duration]")) {
  record.classList.add("ready")
  const duration = +record.dataset.duration
  const speed = record.id === "arena" ? 10 : 2
  const button = record.querySelector(".start")
  const label = button.querySelector("span")
  const time = record.querySelector(".time")
  const rows = [...record.querySelectorAll(".tracks details")]
  const last = rows.at(-1)
  const percent = n => n / duration * 100 + "%"
  let frame
  for (const row of rows) {
    row.style.setProperty("--offset", percent(+row.dataset.start))
    row.style.setProperty("--duration", percent(row.dataset.end - row.dataset.start))
    row.querySelector("summary").addEventListener("click", () => {
      if (frame) finish(false)
      for (const other of rows) if (other !== row) other.open = false
    })
  }
  function finish(reveal) {
    cancelAnimationFrame(frame)
    frame = null
    record.classList.remove("running")
    time.textContent = (reveal ? clock(Math.round(duration)) : "0:00") + " / " + clock(Math.round(duration))
    label.textContent = "Replay"
    if (reveal) last.open = true
    stop = () => {}
  }
  button.onclick = () => {
    if (frame) return finish(true)
    stop()
    for (const row of rows) row.open = false
    if (reduced.matches) return finish(true)
    record.classList.add("running")
    stop = () => finish(true)
    label.textContent = "Skip to result"
    const start = performance.now()
    function tick(now) {
      const t = Math.max(0, (now - start) / 1000 * speed)
      if (t >= duration) return finish(true)
      time.textContent = clock(Math.floor(t)) + " / " + clock(Math.round(duration))
      record.style.setProperty("--progress",percent(t))
      for (const row of rows) {
        row.classList.toggle("active", t >= row.dataset.start && t < row.dataset.end)
        row.classList.toggle("done", t >= row.dataset.end)
      }
      frame = requestAnimationFrame(tick)
    }
    tick(start)
  }
  record.querySelector(".transport").hidden = false
}
byId("watch").addEventListener("click", () => {
  document.querySelector('[aria-controls="arena"]').click()
  byId("arena").querySelector(".start").click()
})

// A self-paced example. It never contacts a user's private board.
const phone = document.querySelector(".phone")
const task = phone.querySelector('[aria-controls="task-demo"]')
const plans = phone.querySelector('[aria-controls="plan-demo"]')
function phoneView() {
  if (location.hash === "#usage") plans.click()
  else if (location.hash === "#board") task.click()
}
byId("see-usage").hidden = false
byId("see-usage").onclick = () => plans.click()
addEventListener("hashchange", phoneView)
phoneView()

function screen(id) {
  for (const pane of phone.querySelectorAll(".screen")) pane.hidden = pane.id !== id
}
phone.querySelector(".decision").hidden = false
screen("choose")
for (const button of phone.querySelectorAll("[data-next]")) {
  button.onclick = () => {
    const next = button.dataset.next
    if (next === "progress") {
      for (const lead of phone.querySelectorAll("[data-lead]")) lead.textContent = byId("example-lead").value
    }
    if (next === "decision") {
      const accepted = button.dataset.choice === "approve"
      byId(next).querySelector("h3").textContent = accepted ? "Proposal approved" : "Proposal rejected"
      byId(next).querySelector("p").textContent = accepted
        ? "Task marked done. Copy the plan into your coding client when you’re ready to build."
        : "Task returned to To do. You can refine the request or pick a different team for your next run."
      byId("handoff").hidden = !accepted
      byId("handoff").querySelector("code").textContent = byId("proposal").textContent
    }
    screen(next)
    byId(next).querySelector("h3").focus({preventScroll:true})
  }
}

// Sample connections only. This page cannot inspect or run a visitor's CLIs.
const walkthrough = byId("walkthrough")
const stages = walkthrough.querySelectorAll(".walk-stage")
function example() {
  const {host, worker, plan} = byId("clients").selectedOptions[0].dataset
  const reviewer = worker || host
  byId("ready").textContent = worker
    ? host + " leads. " + worker + " reviews the sample using your " + plan + " plan."
    : "One sign-in is enough. A second " + host + " session reviews the sample on your " + plan + " plan."
  byId("route").textContent = host + " → " + reviewer + (worker ? "" : " (new session)")
  byId("reviewer").textContent = reviewer
  byId("host").textContent = host === "OpenCode" ? "your terminal" : host
  byId("plan").textContent = plan
  const request = "a native swarm with " + reviewer + " to suggest how to avoid double bookings."
  byId("phrase").textContent = host === "OpenCode" ? 'orchestrino preview "Run ' + request + '"' : "Preview " + request
}
byId("clients").onchange = example
example()
for (const button of document.querySelectorAll(".commands .switch button")) {
  button.addEventListener("click", () => {
    const plugin = button.getAttribute("aria-controls") === "plugin"
    const select = byId("clients")
    if (plugin === (select.selectedOptions[0].dataset.host === "OpenCode")) return
    select.selectedIndex = plugin ? select.options.length - 1 : 0
    example()
    showStep(0)
  })
}
function showStep(index) {
  stages.forEach((stage, i) => stage.hidden = i !== index)
  byId("step").textContent = (index + 1) + " of " + stages.length
}
for (const button of walkthrough.querySelectorAll("[data-step]")) {
  button.onclick = () => {
    const index = +button.dataset.step
    showStep(index)
    stages[index].querySelector("h3").focus()
  }
}
walkthrough.hidden = false
byId("try-demo").hidden = false

for (const button of document.querySelectorAll(".copy")) {
  button.hidden = false
  button.onclick = async () => {
    const code = button.parentNode.querySelector("code")
    const label = button.querySelector("span")
    try {
      await navigator.clipboard.writeText(code.textContent)
      label.textContent = "Copied"
    } catch {
      const range = document.createRange()
      range.selectNodeContents(code)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
      label.textContent = "Selected for manual copy"
    }
    setTimeout(() => { label.textContent = "Copy" }, 2500)
  }
}
// Local example of the native arena. No accounts, prompts or network requests.
const lead = byId("native-lead")
const blocked = byId("native-block")
function receipt() {
  const result = byId("native-example")
  const title = document.createElement("strong")
  title.textContent = (blocked.checked ? 0 : lead.checked ? 8 : 6) + " planned calls. "
  result.replaceChildren(title, blocked.checked
    ? "This team requires Codex. Sign back in or change the team. Nobody receives the brief."
    : lead.checked
      ? "Six reviewers still answer. Claude Code also sets the criteria and judges the anonymous proposals."
      : "Each tool gives an independent answer. You choose what to keep.")
}
lead.onchange = blocked.onchange = receipt
lead.parentElement.parentElement.hidden = false
receipt()
