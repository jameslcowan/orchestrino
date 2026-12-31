import { execFile } from "node:child_process"
import { lstatSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { opening } from "../core/intent.mjs"
import { preflightClaude, runClaude } from "./claude.mjs"
import { preflightOpenCode, runOpenCode, releaseOpenCode } from "./native-opencode.mjs"
import { extra } from "./extra.mjs"
import { peers } from "./peers.mjs"

const builtins = [
  { id: "claude-code", name: "Claude Code · Opus", check: preflightClaude, run: runClaude,
    role: "Propose the smallest implementation with concrete changes." },
  { id: "opencode", name: "OpenCode · Neon", check: preflightOpenCode, run: runOpenCode, release: releaseOpenCode,
    role: "Independently check edge cases and propose targeted tests." },
  ...peers, ...extra,
]
const pair = ["claude-code", "opencode"]
const aliases = new Map([
  ["claudecode", "claude-code"], ["open-code", "opencode"], ["grok-build", "grok"],
  ["google-antigravity", "antigravity"], ["anti-gravity", "antigravity"], ["agy", "antigravity"],
  ["github-copilot", "copilot"], ["co-pilot", "copilot"],
])
const help = "Try “Run a native swarm with Claude Code and OpenCode to review this change.”"
const start = /^(?:(preview|dry[ -]run|start|run|launch|kick off|spin up|use|utili[sz]e|have codex lead|let codex lead|codex[,]? run)\s+)?(?:a |the )?(native\s+)?\/?(swarms?)\b[,\s]*/i
const all = /^(?:all|every)(?:\s+(?:my|the|available|installed|native))*\s+harness(?:es)?\b/i
const key = value => value.trim().toLowerCase().replace(/\s+/g, "-")
function parseList(text) {
  const ids = text.split(/\s*(?:,\s*(?:and\s+)?|\band\b|\bplus\b|[+&])\s*/i).map(s => aliases.get(key(s)) ?? key(s))
  if (ids.some(s => !/^[a-z][a-z0-9-]{0,39}$/.test(s)) || new Set(ids).size !== ids.length) throw Error(help)
  return ids
}

// Match the invocation only. No command or harness name is inferred from file content.
export function nativePlan(request, context = "") {
  if (typeof request !== "string" || typeof context !== "string" || request.length > 8000 || context.length > 16000)
    throw Error(help)
  let text = request.trim().replace(opening, "")
  text = text.replace(/^(use|utili[sz]e|preview)\s+((?:all|every)\b.*)/i, (s, verb, rest) =>
    all.test(rest) ? verb + " a native swarm with " + rest : s)
  const prefix = start.exec(text)
  if (!prefix) return
  const rest = text.slice(prefix[0].length)
  const select = /^(?:with|using|across|through|via)\s+/i.exec(rest)
  let list = rest.slice(select?.[0].length || 0)
  const explicit = prefix[2] || /s$/i.test(prefix[3]) || all.test(list) ||
    /^(?:native|open[ -]?code|claude[ -]?code|grok build|(?:google )?anti[ -]?gravity)\b/i.test(list) ||
    (select && /\b(?:open[ -]?code|claude[ -]?code|grok build|anti[ -]?gravity)\b/i.test(list.split(/\s+(?:to|for|on|about)\s+|[:.!?]/i, 1)[0]))
  if (!explicit) return
  let chosen = pair, excluded = [], task = rest
  if (select || all.test(list) || !prefix[2] && /^(?:open[ -]?code|claude[ -]?code)\b/i.test(list)) {
    const boundary = /(?:\s+(?:to|for|on|about)\s+|\s*[:.!—]\s*|,\s*(?=(?:please |review |fix |compare |check |audit |build )))/i.exec(list)
    if (!boundary) throw Error(help)
    task = list.slice(boundary.index + boundary[0].length)
    const spec = list.slice(0, boundary.index).replace(/^native\s+/i, "")
    const [members, omit, extra] = spec.split(/,?\s+(?:minus|without|except(?: for)?|excluding)\s+/i)
    if (extra !== undefined) throw Error(help)
    chosen = /^(all|everyone)$/i.test(members) || all.exec(members)?.[0] === members ? "all" : parseList(members)
    if (omit !== undefined) excluded = parseList(omit)
  } else if (/^(?:claude[ -]?code|open[ -]?code|led by)\b/i.test(rest)) throw Error(help)
  task = task.replace(/^[,:.!—\s]+/, "").replace(/^(?:to|for|on|about)\s+/i, "").trim()
  if (!task || /^(?:to|for|on|about)$/i.test(task) || /^(?:minus|without|excluding|except|led by)\b/i.test(task) ||
      /\b(?:minus|without|excluding|except)\s+(?:claude[ -]?code|open[ -]?code|opus|neon|codex|copilot|grok|antigravity)\s*[.!?]*$/i.test(task)) throw Error(help)
  if (chosen !== "all" && (excluded.length || chosen.some(id => ["claude","neon","gpt","opus"].includes(id)))) throw Error(help)
  if (chosen.length === pair.length && pair.every(id => chosen.includes(id))) chosen = pair
  return { task, context, chosen, excluded, preview: /^(?:preview|dry)/i.test(prefix[1] ?? "") }
}

// Custom adapters are explicitly installed trusted executables, never paths from a prompt or checkout.
function localAdapter(id, file) {
  const call = (action, cwd, signal, input = "") => new Promise((resolve, reject) => {
    const child = execFile(file, [action], { cwd, signal, timeout: action === "check" ? 9000 : 0,
      env: { HOME: homedir(), PATH: process.env.PATH, LANG: "C.UTF-8" }, maxBuffer: 2 << 20 },
    (err, output) => err ? reject(Error("Local adapter failed.")) : resolve(output))
    child.stdin.on("error", () => {})
    child.stdin.end(input)
  })
  return { id, name: id, async check(signal) {
    let info
    try { info = JSON.parse(await call("check", homedir(), signal)) } catch {}
    if (info?.subscription !== true || info.readOnly !== true || info.apiFallback !== false)
      throw Error("Adapter must confirm read-only subscription access without API fallback.")
  }, run: ({ directory, prompt, signal }) => call("run", directory, signal, prompt) }
}

export function harnesses() {
  const dir = join(homedir(), ".config", "orchestrino", "harnesses")
  const trusted = st => st?.uid === process.getuid() && !(st.mode & 0o022)
  const root = lstatSync(dir, { throwIfNoEntry: false })
  const registry = new Map(builtins.map(w => [w.id, w]))
  if (typeof process.getuid === "function" && root?.isDirectory() && trusted(root)) for (const id of readdirSync(dir).sort()) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(id) || registry.has(id) || aliases.has(id)) continue
    const file = join(dir, id), st = lstatSync(file, { throwIfNoEntry: false })
    if (st?.isFile() && trusted(st) && (st.mode & 0o100)) registry.set(id, localAdapter(id, file))
  }
  return registry
}
