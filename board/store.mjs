import { DatabaseSync } from "node:sqlite"
import { randomUUID, randomBytes, createHash } from "node:crypto"
import { lstatSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"
import { routes } from "../bridge/guard.mjs"

export const day = 86400000
export const token = () => randomBytes(18).toString("base64url")
const hash = input => createHash("sha256").update(input).digest("hex")
export const deny = (status, message) => { throw Object.assign(Error(message), { status }) }
export const conflict = () => deny(409, "This card or run changed. Refresh and try again.")
const text = (v, max, min = 0) => typeof v === "string" && v.trim().length >= min && v.length <= max
const validID = id => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)

export function openStore(dir = join(homedir(), ".local/share/orchestrino/board")) {
  const file = join(dir, "board.sqlite")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const path of [dir, file]) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat && (stat.uid !== process.getuid() || (stat.mode & 0o077) ||
        (path === dir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)))
      throw Error("Use a private board directory and database owned by this user.")
  }
  const mask = process.umask(0o077)
  try { return initialize(new DatabaseSync(file)) }
  finally { process.umask(mask) }
}

export function initialize(db) {
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA foreign_keys=ON;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS devices(
      id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, label TEXT NOT NULL,
      origin TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invites(digest TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS cards(
      id TEXT PRIMARY KEY, details TEXT NOT NULL, lane INTEGER NOT NULL, version INTEGER NOT NULL,
      updated INTEGER NOT NULL, latest TEXT);
    CREATE TABLE IF NOT EXISTS runs(
      id TEXT PRIMARY KEY, card TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      state TEXT NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL,
      snapshot TEXT NOT NULL, progress TEXT NOT NULL, result TEXT, reviewer TEXT, reviewExpires INTEGER);
    CREATE INDEX IF NOT EXISTS run_history ON runs(card,started);
    CREATE UNIQUE INDEX IF NOT EXISTS one_active ON runs(card)
      WHERE state IN ('queued','running','cancelling','review');`)
  return db
}

// All mutations below run synchronously. Never hold a transaction across an await.
export function atomic(db, fn) {
  db.exec("BEGIN IMMEDIATE")
  try {
    const value = fn()
    db.exec("COMMIT")
    return value
  } catch (e) {
    db.exec("ROLLBACK")
    throw e
  }
}

export function invite(db, origin) {
  const code = token(), expires = Date.now() + 600000
  db.prepare("DELETE FROM invites WHERE origin=? OR expires<=?").run(origin, Date.now())
  db.prepare("INSERT INTO invites VALUES (?,?,?)").run(hash(code), origin, expires)
  return { code, expires, url: origin + "/#pair=" + code }
}

export function redeem(db, origin, { code, label }) {
  if (!text(label,60,1) || !text(code,24,24)) deny(400, "Enter the pairing code and a device name.")
  return atomic(db, () => {
    const now = Date.now()
    if (!db.prepare("DELETE FROM invites WHERE digest=? AND origin=? AND expires>?").run(hash(code), origin, now).changes)
      deny(403, "Invalid, used or expired code. Request a new invitation.")
    db.prepare("DELETE FROM devices WHERE expires<=?").run(now)
    const secret = token()
    db.prepare("INSERT INTO devices VALUES (?,?,?,?,?,?)").run(randomUUID(), hash(secret), label.trim(), origin, now, now+30*day)
    return secret
  })
}

export function session(db, origin, key) {
  const device = key && db.prepare("SELECT id FROM devices WHERE digest=? AND origin=? AND expires>?").get(hash(key), origin, Date.now())
  if (!device) deny(401, "Pair this device first.")
  return device.id
}

function details({title,brief = "",flow,lead = "",workers = "",lane}, legacy) {
  const names = Object.keys(routes)
  if (legacy && workers === "all") workers = names
  if (!text(title,280,1) || !text(brief,6000) || !["arena","swarm"].includes(flow) ||
      !["","auto",...names].includes(lead) || ![0,1,2].includes(lane) ||
      (workers !== "" && (!Array.isArray(workers) || workers.length < 2 ||
       workers.length !== new Set(workers).size || !workers.every(n => names.includes(n)))))
    deny(400, "Check task text, workflow, lead and the selection of at least two different workers.")
  return JSON.stringify({title:title.trim(), brief:brief.trim(), flow, lead, workers})
}

function summary(row) {
  return {id:row.id, state:row.state, started:row.started, updated:row.updated, reviewExpires:row.reviewExpires,
    ...JSON.parse(row.progress)}
}
export function runs(db, card) {
  if (!validID(card)) deny(400, "Invalid card.")
  return db.prepare("SELECT id,state,started,updated,reviewExpires,progress FROM runs WHERE card=? ORDER BY started DESC").all(card).map(summary)
}
export function result(db, id) {
  const row = validID(id) && db.prepare("SELECT * FROM runs WHERE id=?").get(id)
  if (!row) deny(404, "Run unavailable.")
  return { ...JSON.parse(row.snapshot), ...summary(row), result:row.result }
}
export function cards(db) {
  return db.prepare(`SELECT c.id AS cardID,c.details,c.version,c.lane,c.updated AS changed,
    EXISTS (SELECT 1 FROM runs h WHERE h.card=c.id) AS hasRuns,
    r.id,r.state,r.started,r.updated,r.progress,r.reviewExpires FROM cards c
    LEFT JOIN runs r ON r.id=c.latest ORDER BY c.updated DESC`).all().map(row => ({
      id:row.cardID, version:row.version, lane:row.lane, updated:row.changed, hasRuns:!!row.hasRuns,
      ...JSON.parse(row.details), run:row.id ? summary(row) : null,
    }))
}

export function available(db, { id, version }) {
  const row = validID(id) && db.prepare(`SELECT c.details, c.version, r.state FROM cards c
    LEFT JOIN runs r ON r.id=c.latest WHERE c.id=?`).get(id)
  if (!row || row.version !== version || ["queued","running","cancelling","review"].includes(row.state)) conflict()
  return JSON.parse(row.details)
}

export function mutate(db, path, data) {
  return atomic(db, () => {
    if (path === "/import") {
      if (!Array.isArray(data.cards) || data.cards.length > 500) deny(400, "Import up to 500 cards at once.")
      let imported = 0
      for (const c of data.cards) {
        if (!validID(c?.id)) deny(400, "Invalid browser card.")
        imported += db.prepare("INSERT OR IGNORE INTO cards VALUES (?,?,?,1,?,NULL)")
          .run(c.id, details(c,true), c.lane, Date.now()).changes
      }
      return { imported }
    }
    if (path === "/delete") {
      available(db, data)
      db.prepare("DELETE FROM cards WHERE id=?").run(data.id)
      return { ok:true }
    }
    const value = details(data)
    if (data.id === undefined) {
      const id = randomUUID()
      db.prepare("INSERT INTO cards VALUES (?,?,?,1,?,NULL)").run(id,value,data.lane,Date.now())
      return { id }
    }
    const previous = available(db, data)
    const changed = JSON.stringify(previous) !== value
    db.prepare(`UPDATE cards SET details=?, lane=?, version=version+1, updated=?,
      latest=CASE WHEN ? THEN NULL ELSE latest END WHERE id=?`).run(value,data.lane,Date.now(),+changed,data.id)
    return { id:data.id }
  })
}
