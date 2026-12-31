import { constants } from "node:fs"
import { lstat, open, readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const ownerOnly = s => s.uid === process.getuid() && !(s.mode & 0o077)
const text = value => typeof value === "string" ? value : ""

// Project only known report fields. No raw prompts or file inputs go to the board.
async function read(dir, id, summary) {
  if (!uuid.test(id)) return
  const file = await open(join(dir, id + ".json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!ownerOnly(stat) || !stat.isFile() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) return
    const run = JSON.parse(await file.readFile("utf8"))
    const { createdAt, updatedAt, status, deadlineAt } = run
    if (run.id !== id || !Number.isSafeInteger(createdAt) || !Number.isSafeInteger(updatedAt) ||
        !Array.isArray(run.workers) || !run.workers.length || !text(status)) return
    const workers = run.workers.map(w => ({
      name: text(w.name), status: text(w.status), partial: w.partial === true,
      ...(["plan","synthesize"].includes(w.phase) && {phase:w.phase}),
      ...(!summary && { text: text(w.text), error: text(w.error) }),
    }))
    return { id, createdAt, updatedAt, status, title: text(run.title), workers,
      workflow:run.workflow === "arena" ? "arena" : "swarm",
      expires: (Number.isSafeInteger(deadlineAt) ? deadlineAt : createdAt + 1800000) + 60000 }
  } finally { await file.close() }
}

function current(run) {
  if (!run || run.status !== "running" || Date.now() < run.expires) return run
  return { ...run, status: "interrupted", workers: run.workers.map(w =>
    ["running","waiting"].includes(w.status) ? { ...w, status: "interrupted" } : w) }
}

const archive = join(homedir(), ".local/share/orchestrino/runs")
export async function reportStamp(dir = archive) {
  const folder = await lstat(dir).catch(() => null)
  return folder?.isDirectory() && ownerOnly(folder) ? folder.mtimeMs : null
}

export function reports(dir = archive) {
  let stamp, summaries = []
  return async id => {
    const modified = await reportStamp(dir)
    if (modified === null) return id === undefined ? [] : null
    if (id !== undefined) return current(await read(dir, id, false).catch(() => null))
    // Bridge snapshots are replaced by rename. Skip file reads during idle syncs.
    if (stamp !== modified) {
      const next = []
      for (const file of await readdir(dir)) {
        if (!file.endsWith(".json")) continue
        const run = await read(dir, file.slice(0, -5), true).catch(() => null)
        if (run) next.push(run)
      }
      summaries = next.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50)
      stamp = modified
    }
    return summaries.map(current)
  }
}
