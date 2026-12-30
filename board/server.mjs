import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { routes } from "../bridge/guard.mjs"
import { preflight } from "../bridge/opencode.mjs"
import { usageData } from "../plugins/neon-requests/usage.mjs"

const providers = new Map(Object.entries(routes).map(([name, r]) => [r.providerID, name]))
const roles = { "orchestrino-worker": "Bridge", "neon-build": "Build", "neon-panel": "Panel", "neon-web": "Research" }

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
      FROM session_v2 WHERE agent IN (?, ?, ?, ?) AND time_busy > 0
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

export async function overview() {
  const names = Object.keys(routes)
  const [stats, blocked, sessions] = await Promise.all([
    usageData(), preflight(names, AbortSignal.timeout(15000)).catch(() => null), recent(),
  ])
  const subscriptions = names.map(name => {
    const rows = [...(stats.models || [])].filter(([key]) => providers.get(key.split("/")[0]) === name)
    return { name, windows: stats[name] || [], fix: blocked ? blocked.get(name) || "" : null,
      tokens: stats.models ? rows.reduce((sum, [, row]) => sum + row.tokens, 0) : null }
  })
  return { subscriptions, sessions, tokens: stats.tokens, steps: stats.steps, checked: Date.now() }
}

const files = new Map([["/", ["index.html", "text/html"]], ["/board.css", ["board.css", "text/css"]],
  ["/board.js", ["board.js", "text/javascript"]], ["/dm-sans.woff2", ["../docs/assets/dm-sans.woff2", "font/woff2"]]])
for (const icon of ["mark", "claude", "gemini", "githubcopilot", "grok", "openai"])
  files.set("/" + icon + ".svg", ["../docs/assets/" + icon + ".svg", "image/svg+xml"])

export function board(read = overview) {
  let pending
  return createServer(async (req, res) => {
    const host = "127.0.0.1:" + req.socket.localPort
    const headers = req.headers
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    res.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'")
    if (req.method !== "GET" || headers.host !== host || headers.origin && headers.origin !== "http://" + host) {
      return res.writeHead(403).end()
    }
    try {
      if (req.url === "/overview" && headers["x-orchestrino"] === "board") {
        if (headers["sec-fetch-site"] && headers["sec-fetch-site"] !== "same-origin") return res.writeHead(403).end()
        pending ??= read().finally(() => { pending = null })
        const data = await pending
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data))
      }
      const asset = files.get(req.url)
      if (!asset) return res.writeHead(404).end()
      const content = await readFile(new URL(asset[0], import.meta.url))
      res.writeHead(200, { "Content-Type": asset[1] }).end(content)
    } catch { res.writeHead(503).end() }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  board().listen(4727, "127.0.0.1", () => console.log("Orchestrino board · http://127.0.0.1:4727 · Ctrl+C to stop"))
}
