import { createServer } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { cards, deny, invite, mutate, openStore, redeem, result, runs, session } from "./store.mjs"
import { runner } from "./runner.mjs"
import { reports, reportStamp } from "./reports.mjs"
import { routes } from "../bridge/guard.mjs"
import { preflight } from "../bridge/opencode.mjs"
import { connectedPlans, usageData } from "../plugins/neon-requests/usage.mjs"

// First launch works offline without npm. Keep broken installs visible.
function installed(name) {
  try { import.meta.resolve(name); return true }
  catch (error) { if (error.code !== "ERR_MODULE_NOT_FOUND") throw error; return false }
}
const qrCode = installed("qrcode-generator") && (await import("qrcode-generator")).default
const notifications = installed("web-push") && (await import("./notifications.mjs")).notifications

const providers = new Map(Object.entries(routes).map(([name, r]) => [r.providerID, name]))
const roles = { "orchestrino-worker": "Bridge", "orchestrino-reader": "Native", "neon-build": "Build", "neon-panel": "Panel", "neon-web": "Research" }

// A session is not a task. Never select prompts, titles, directories, account IDs or outputs.
export async function recent(file = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "opencode/opencode.db")) {
  // Older Node releases may ignore the readOnly option.
  const [major, minor] = process.versions.node.split(".").map(Number)
  if (major < 22 || major === 22 && minor < 13 || major === 23 && minor < 4) return null
  let db
  try {
    const { DatabaseSync } = await import("node:sqlite")
    db = new DatabaseSync(file, { readOnly: true })
    const rows = db.prepare(`SELECT agent, json_extract(model,'$.providerID') AS provider,
      time_busy AS start, time_idle AS end, idle_outcome AS outcome,
      tokens_input + tokens_output + tokens_reasoning + tokens_cache_read + tokens_cache_write AS tokens
      FROM session_v2 WHERE agent IN (?, ?, ?, ?, ?) AND time_busy > 0
      ORDER BY time_busy DESC LIMIT 50`).all(...Object.keys(roles))
    return rows.map(r => ({
      role: roles[r.agent], name: providers.get(r.provider) || "other",
      start: Number(r.start), tokens: Number.isFinite(r.tokens) ? r.tokens : null,
      state: r.start > (r.end ?? 0) ? "running" :
        ["succeeded", "interrupted", "failed"].includes(r.outcome) ? r.outcome : "unknown",
    }))
  } catch { return null }
  finally { db?.close() }
}

export async function overview({ usage = usageData, verify = preflight, limits = connectedPlans, activity = recent } = {}) {
  const names = Object.keys(routes)
  const started = Date.now()
  const [stats, blocked, sessions] = await Promise.all([
    usage(), verify(names, AbortSignal.timeout(15000)).catch(() => null), activity(),
  ])
  // Both plugin endpoints can answer before OpenCode finishes loading accounts.
  // Recheck metadata once after verified sign-in, within the browser's 24 s budget.
  const missing = ["neon","grok","copilot"].filter(id => blocked && !blocked.has(id) && !stats[id]?.length)
  if (missing.length && Date.now() - started < 6000) {
    const recovered = await limits().catch(() => ({}))
    for (const id of missing) if (recovered[id]?.length) stats[id] = recovered[id]
  }
  const subscriptions = names.map(name => {
    const rows = [...(stats.models || [])].filter(([key]) => providers.get(key.split("/")[0]) === name)
    return { name, windows: stats[name] || [], fix: blocked ? blocked.get(name) || "" : null,
      tokens: stats.models ? rows.reduce((sum, [, row]) => sum + row.tokens, 0) : null }
  })
  return { subscriptions, sessions, tokens: stats.tokens, steps: stats.steps, checked: Date.now() }
}

const files = new Map([["/", ["index.html", "text/html"]], ["/board.css", ["board.css", "text/css"]],
  ["/board.js", ["board.js", "text/javascript"]], ["/type.css", ["../docs/assets/type.css", "text/css"]]])
for (const font of ["inter", "source-serif-4"])
  files.set("/" + font + ".woff2", ["../docs/assets/" + font + ".woff2", "font/woff2"])
for (const icon of ["mark", "claude", "gemini", "githubcopilot", "grok", "openai"])
  files.set("/" + icon + ".svg", ["../docs/assets/" + icon + ".svg", "image/svg+xml"])

for (const name of ["theme.js","lanes.js","notify.js","sw.js","manifest.webmanifest","icon-192.png","icon-512.png","apple-touch-icon.png"])
  files.set("/"+name,[name, name.endsWith(".js") ? "text/javascript" :
    name.endsWith(".png") ? "image/png" : "application/manifest+json"])

const local = "http://127.0.0.1:4727"
export function tailnet() {
  const status = JSON.parse(execFileSync("tailscale",["status","--json"],{ encoding:"utf8",timeout:5000 }))
  const dns = status.Self?.DNSName?.replace(/\.$/,"")
  const login = status.User?.[status.Self?.UserID]?.LoginName
  if (status.BackendState !== "Running" || !/^[a-z0-9.-]+\.ts\.net$/i.test(dns) || !login || status.Self.Tags?.length)
    throw Error("Start Tailscale with a personal login and MagicDNS before using --tailscale.")
  return { origin:"https://"+dns+":8443", login }
}

function access(req, remote) {
  const h = req.headers, loopback = "127.0.0.1:" + req.socket.localPort
  const host = h.host === loopback && !Object.keys(h).some(k => /^(?:forwarded$|x-forwarded-|tailscale-)/.test(k))
  if (!host) {
    const expected = remote && new URL(remote.origin).host
    if (!remote || (h.host !== expected && h.host !== loopback) ||
        h["x-forwarded-host"] !== expected || h["x-forwarded-proto"] !== "https" ||
        h["tailscale-user-login"] !== remote.login) deny(403,"Private board access only.")
  }
  const origin = host ? "http://" + loopback : remote.origin
  if ((req.method === "POST" || h.origin !== undefined) && h.origin !== origin) deny(403,"Invalid origin.")
  const key = host ? "orch_local" : "__Host-orchestrino"
  return { origin, host, key, secret: (h.cookie || "").split(/;\s*/).find(s => s.startsWith(key+"="))?.slice(key.length+1) }
}

async function json(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) deny(415,"JSON required.")
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    if ((size += chunk.length) > 512000) deny(413,"Request is too large.")
    chunks.push(chunk)
  }
  let data
  try { data = JSON.parse(Buffer.concat(chunks).toString()) } catch {}
  if (!data || Array.isArray(data) || typeof data !== "object") deny(400,"Invalid request.")
  return data
}

export function board({ db, remote, enabled, read = overview, push = notifications && notifications(db), check, ask, runDir }) {
  const jobs = runner(db,{ enabled, check, ask, notify: id => push && push.send(id) })
  const nativeReports = reports(runDir)
  // The runner writes through this connection. Native reports arrive via atomic rename.
  // Hold an authenticated read briefly instead of repeatedly sending the entire board.
  const changes = db.prepare("SELECT total_changes() AS n")
  const revision = async () => changes.get().n + "." + await reportStamp(runDir)
  let pending, snapshot
  async function api(req,res,peer) {
    const {origin,host,key,secret} = peer
    const path = req.url, post = req.method === "POST"
    const body = post ? await json(req) : null
    const cookie = value => res.setHeader("Set-Cookie", key+"="+value+"; Path=/; HttpOnly; SameSite=Strict; Max-Age="+
      (value ? 2592000 : 0) + (host ? "" : "; Secure"))
    if (post && path === "/pair") {
      cookie(redeem(db,origin,body))
      return {ok:true}
    }
    const device = session(db,origin,secret)
    if (!post) {
      if (path === "/state") {
        const since = req.headers["x-orchestrino-since"]
        const until = Date.now() + 15000
        let stamp = await revision()
        while (since === stamp && Date.now() < until) {
          await delay(350)
          if (res.destroyed) return
          stamp = await revision()
        }
        session(db,origin,secret)
        const native = await nativeReports().catch(() => null)
        session(db,origin,secret)
        jobs.expire()
        const devices = host ? db.prepare("SELECT id,label,created FROM devices WHERE expires>? ORDER BY created")
          .all(Date.now()).map(d => ({...d,current:d.id===device})) : []
        return { revision:stamp, host, devices, remoteUrl:host && remote ? remote.origin : null, runner:jobs.enabled, cards:cards(db), native }
      }
      if (path.startsWith("/native/")) {
        const report = await nativeReports(path.slice(8))
        session(db,origin,secret)
        return report || deny(404,"Saved report unavailable.")
      }
      if (path === "/overview") {
        if (!snapshot || Date.now() - snapshot.checked > 15000) {
          pending ??= read().finally(() => { pending = null })
          snapshot = await pending
          session(db,origin,secret)
        }
        return snapshot
      }
      if (path === "/push") return { publicKey:push ? push.publicKey : null, subscribed:!!push && push.has(device) }
      if (path.startsWith("/runs/")) return result(db,path.slice(6))
      if (path.startsWith("/history?card=")) return {runs:runs(db,path.slice(14))}
    } else {
      if (path === "/invite" && host && remote) {
        const data = invite(db,remote.origin)
        if (!qrCode) return data
        const qr = qrCode(0,"M")
        qr.addData(data.url)
        qr.make()
        return { ...data, qr:qr.createDataURL(6) }
      }
      if (path === "/logout" || (path === "/revoke" && host && typeof body.id === "string")) {
        db.prepare("DELETE FROM devices WHERE id=?").run(path === "/logout" ? device : body.id)
        if (path === "/logout") cookie("")
        return {ok:true}
      }
      if (path === "/push") {
        if (!push) deny(400, "Background alerts are unavailable on this host.")
        if (body.subscription === null) push.unsubscribe(device)
        else push.subscribe(device,body.subscription)
        return {ok:true}
      }
      if (["/cards","/delete","/import"].includes(path)) return mutate(db,path,body)
      if (["/preview","/launch","/cancel","/review"].includes(path)) return jobs[path.slice(1)](body,device)
    }
    deny(404,"Unavailable.")
  }

  const server = createServer({ requestTimeout:15000 },async (req,res) => {
    res.setHeader("Cache-Control","no-store")
    res.setHeader("Referrer-Policy","no-referrer")
    res.setHeader("X-Content-Type-Options","nosniff")
    res.setHeader("Cross-Origin-Resource-Policy","same-origin")
    res.setHeader("Content-Security-Policy","default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'")
    res.setHeader("Content-Type","application/json")
    try {
      if (!["GET","POST"].includes(req.method)) deny(405,"GET or POST required.")
      const peer = access(req,remote)
      const asset = files.get(req.url)
      if (asset && req.method === "GET") {
        const content = await readFile(new URL(asset[0],import.meta.url))
        return res.writeHead(200,{"Content-Type":asset[1]}).end(content)
      }
      const h = req.headers
      if (h["x-orchestrino"] !== "board" || (h["sec-fetch-site"] && h["sec-fetch-site"] !== "same-origin"))
        deny(403,"Open the board in a same-origin browser tab.")
      res.end(JSON.stringify(await api(req,res,peer)))
    } catch (error) {
      const known = [400,401,403,404,405,409,413,415].includes(error.status)
      res.writeHead(known ? error.status : 503).end(JSON.stringify({error:known ? error.message : "Board unavailable. Check the host."}))
    }
  })
  // Do not interrupt a running job if a second copy fails to bind the same port.
  server.once("listening",jobs.recover)
  server.once("close",jobs.stop)
  return server
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (typeof process.getuid !== "function") {
    console.error("Host storage requires Unix file permissions. On Windows, use the paired browser with your Linux host.")
    process.exit(1)
  }
  const args = process.argv.slice(2)
  if (args[0] === "remote") {
    const {origin} = tailnet()
    console.log("Private board address",origin)
    console.log("Start with node board/server.mjs --tailscale. Add --runner to allow launches.")
    console.log("After checking port 8443 is unused in tailscale serve status, run")
    console.log("tailscale serve --bg --https=8443 http://127.0.0.1:4727")
    console.log("Pair the host first, then open Devices and choose Pair a device.")
  } else if (args[0] === "pair") {
    const db = openStore()
    const {code,url} = invite(db,local)
    console.log("One use on this computer, valid for 10 minutes. Keep private.\n"+url+"\n"+code)
    db.close()
  } else {
    if (args.some(v => !["--runner","--tailscale"].includes(v))) throw Error("Use --runner, --tailscale, pair or remote.")
    const remote = args.includes("--tailscale") ? tailnet() : null
    const db = openStore()
    const server = board({db,remote,enabled:args.includes("--runner")})
    server.once("error", error => {
      if (error.code !== "EADDRINUSE") throw error
      console.error("Port 4727 is in use. If your board is running, use the existing tab. No second host was started.")
      process.exitCode = 1
    })
    server.listen(4727,"127.0.0.1",() => {
      console.log("Orchestrino board · "+local+" · pair with node board/server.mjs pair")
      if (!qrCode || !notifications) console.log("Optional QR codes and background alerts need npm ci --prefix board --ignore-scripts.")
      if (process.stdout.isTTY) console.log(invite(db,local).url)
    })
  }
}
