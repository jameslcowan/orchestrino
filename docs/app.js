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
