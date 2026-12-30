import { randomUUID } from "node:crypto"
import { report } from "../bridge/guard.mjs"
import { preflight, run } from "../bridge/opencode.mjs"
import { planCard, runTeam } from "../bridge/team.mjs"
import { atomic, available, conflict, day, deny, result, token } from "./store.mjs"

const live = ["queued","running","cancelling"]

// One board process owns a private database. A launch is tied to a specific
// device, immutable card version and selected team. Never replay on recovery.
export function runner(db, { enabled = false, check = preflight, ask = run, notify = async () => {} } = {}) {
  const tickets = new Map(), active = new Map()
  const progress = db.prepare("UPDATE runs SET state=?, progress=?, updated=? WHERE id=?")
  const move = db.prepare("UPDATE cards SET lane=?, updated=?, version=version+1 WHERE latest=?")

  function finish(id, state, message, answer = null) {
    atomic(db, () => {
      const row = db.prepare("SELECT state,progress FROM runs WHERE id=?").get(id)
      if (!row || !live.includes(row.state)) return
      const info = JSON.parse(row.progress)
      for (const worker of info.workers)
        if (["waiting","running"].includes(worker.state)) worker.state = "stopped"
      if (["waiting","running"].includes(info.leadState)) info.leadState = "stopped"
      info.error = message
      const now = Date.now()
      db.prepare("UPDATE runs SET state=?,progress=?,updated=?,result=?,reviewExpires=? WHERE id=?")
        .run(state, JSON.stringify(info), now, answer, answer ? now + day : null, id)
      move.run(answer ? 1 : 0, now, id)
    })
  }

  function recover() {
    for (const {id} of db.prepare("SELECT id FROM runs WHERE state IN ('queued','running','cancelling')").all())
      finish(id, "interrupted", "The board restarted. No work was replayed.")
    expire()
  }
  function expire() {
    const now = Date.now()
    for (const [key,t] of tickets) if (t.until <= now) tickets.delete(key)
    for (const {id} of db.prepare("SELECT id FROM runs WHERE state='review' AND reviewExpires<=?").all(now)) {
      atomic(db, () => {
        db.prepare(`UPDATE runs SET state='interrupted',updated=?,
          progress=json_set(progress,'$.error','Review expired after 24 hours.') WHERE id=? AND state='review'`).run(now,id)
        move.run(0,now,id)
      })
    }
  }
  function prepare(data) {
    if (!enabled) deny(403, "Start the board with --runner to launch jobs.")
    const snapshot = available(db,data)
    let plan
    try { plan = planCard(snapshot) } catch { deny(400, "Check the selected workers and saved team defaults.") }
    return { plan, snapshot }
  }
  function preview(data, device) {
    expire()
    const { plan } = prepare(data)
    const ticket = token()
    // Keep only the last preview on a device. A second confirmation invalidates the first.
    tickets.set(device, { ticket, id:data.id, version:data.version, route:JSON.stringify(plan), until:Date.now()+120000 })
    return { ticket, lead:plan.lead, workers:plan.workers, reason:plan.reason }
  }

  async function execute(id, plan, info, controller) {
    const {signal} = controller
    let dispatched = false
    const save = () => progress.run("running",JSON.stringify(info),Date.now(),id)
    try {
      const names = [...new Set([plan.lead,...plan.workers])]
      const blocked = await check(names, signal)
      signal.throwIfAborted()
      if (blocked.size) return finish(id,"failed","No calls made.\n" + report(blocked,[...blocked.keys()]))
      dispatched = true
      const answer = await runTeam(plan, async (name, prompt, cancel, effort, stage) => {
        const mark = status => {
          if (signal.aborted || cancel.aborted || !active.has(id)) return
          if (stage === "lead") info.leadState = status
          else info.workers.find(w => w.name === name).state = status
          save()
        }
        mark("running")
        try {
          const output = await ask(name,prompt,cancel,effort)
          if (!output?.trim()) throw Error()
          mark("done")
          return output
        } catch (error) {
          mark("failed")
          throw error
        }
      }, signal, { proposalOnly:true })
      signal.throwIfAborted()
      if (answer.length > 256000) return finish(id,"failed","Result too large to review. Inspect the archived sessions on the host.")
      finish(id,"review",null,answer)
      // Delivery failures must never change a completed run or trigger a retry.
      Promise.resolve().then(() => notify(id)).catch(() => {})
    } catch {
      if (signal.aborted) finish(id,dispatched ? "interrupted" : "cancelled",
        dispatched ? "Stopped locally. Provider cancellation is unconfirmed." : "Stopped before dispatch.")
      else finish(id,"failed",dispatched
        ? "An agent stopped. Check the archived OpenCode sessions. No retry or fallback."
        : "No calls made. Run the bridge status check on the host.")
    } finally { active.delete(id) }
  }

  function launch(data, device) {
    const intent = tickets.get(device)
    if (!intent || intent.ticket !== data.ticket || intent.id !== data.id ||
        intent.version !== data.version || intent.until <= Date.now()) deny(409, "Preview this task again before launching.")
    if (active.size) deny(409, "A run is already active. Wait for it to finish before launching another.")
    const {plan,snapshot} = prepare(data)
    if (intent.route !== JSON.stringify(plan)) deny(409, "Team defaults changed. Preview the new selection.")
    tickets.delete(device)
    const id = randomUUID(), now = Date.now()
    const info = { lead:plan.lead, leadState:"waiting", reason:plan.reason, error:null,
      workers:plan.workers.map(name => ({ name, state:"waiting" })) }
    atomic(db, () => {
      available(db,data)
      db.prepare(`INSERT INTO runs(id,card,state,started,updated,snapshot,progress)
        VALUES (?,?,'queued',?,?,?,?)`).run(id,data.id,now,now,JSON.stringify(snapshot),JSON.stringify(info))
      db.prepare("UPDATE cards SET latest=?,lane=1,updated=?,version=version+1 WHERE id=?").run(id,now,data.id)
    })
    const controller = new AbortController()
    active.set(id,controller)
    void execute(id,plan,info,controller)
    return { id }
  }

  function cancel({id}) {
    const controller = active.get(id)
    if (!controller || controller.signal.aborted) conflict()
    db.prepare("UPDATE runs SET state='cancelling',updated=? WHERE id=?").run(Date.now(),id)
    controller.abort()
    return { ok:true }
  }
  function review({ id,decision }, device) {
    if (!["approved","rejected"].includes(decision)) deny(400, "Select approve or reject.")
    return atomic(db, () => {
      const row = result(db,id)
      const now = Date.now()
      if (row.state !== "review" || !(row.reviewExpires > now) || !row.result) conflict()
      db.prepare("UPDATE runs SET state=?,reviewer=?,updated=? WHERE id=?").run(decision,device,now,id)
      if (!move.run(decision === "approved" ? 2 : 0, now,id).changes) conflict()
      return { ok:true }
    })
  }
  return { enabled, preview, launch, cancel, review, recover, expire,
    stop() { for (const controller of active.values()) controller.abort() } }
}
