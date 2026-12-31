import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync, renameSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export function deadline(seconds = Number(process.env.ORCHESTRINO_TIMEOUT_SECONDS ?? 300)) {
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 1800)
    throw Error("Set timeoutSeconds to an integer from 10 through 1800.")
  return seconds * 1000
}

// Same private, atomic snapshot for MCP, local shells, and the optional paired board.
// Never store the prompt, source excerpts, raw CLI events or exception messages.
export function journal(team, ms, title = "Native swarm", workflow = "swarm") {
  const dir = join(homedir(), ".local", "share", "orchestrino", "runs")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const id = randomUUID(), path = join(dir, id + ".json"), createdAt = Date.now()
  const workers = team.map(w => ({ id: w.id ?? w.name, name: w.name, status: "running", partial: false, text: "", error: "" }))
  const record = { id, workflow, createdAt, deadlineAt: createdAt + ms, title, workers, status: "running" }
  const limit = Math.min(128 * 1024, Math.floor(1800000 / team.length))
  function save() {
    record.updatedAt = Date.now()
    const tmp = path + ".tmp"
    try {
      writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: "wx" })
      renameSync(tmp, path)
    } finally { rmSync(tmp, { force: true }) }
  }
  save()
  function update(index, text, status = "running", error = "") {
    const w = workers[index]
    if (w.status !== "running") return
    const now = Date.now()
    if (status === "running" && now - (w.updatedAt ?? 0) < 1500) return
    if (text) {
      w.truncated = Buffer.byteLength(JSON.stringify(text)) > limit
      while (Buffer.byteLength(JSON.stringify(text)) > limit) text = text.slice(0, Math.floor(text.length * 0.85))
      w.text = text + (w.truncated ? "\n[Report truncated]" : "")
    }
    Object.assign(w, { status, error, partial: Boolean(w.text) && (status !== "completed" || w.truncated), updatedAt: now })
    save()
  }
  function finish(cancelled) {
    const complete = workers.every(w => w.status === "completed" && !w.partial)
    record.status = cancelled ? "cancelled" : complete ? "completed" : workers.some(w => w.text) ? "partial" : "failed"
    save()
    return record
  }
  return { id, update, finish }
}
