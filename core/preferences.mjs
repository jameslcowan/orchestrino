import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { intent, opening } from "./intent.mjs"

const builtins = { all: ["neon", "gpt", "claude", "grok", "copilot"], standard: ["gpt", "claude", "grok"] }
const workflows = ["swarm", "arena", "council", "audit"]
const record = value => value && typeof value === "object" && !Array.isArray(value)
const invalid = () => { throw Error("Invalid orchestrino/teams.json. Check your team settings.") }
const usage = "Use /team list, save <name> <agents>, default <workflow|all> <name>, lead <agent|auto>, reset [workflow], or delete <name>."

function checkTeam(name, members) {
  if (!/^[a-z][a-z0-9-]{0,23}$/.test(name) || name in builtins || name === "prototype")
    throw Error("Choose a unique team name of up to 24 letters, digits or hyphens. Start with a letter.")
  if (!Array.isArray(members) || members.length < 2 || new Set(members).size !== members.length ||
      members.some(n => !builtins.all.includes(n)))
    throw Error("Choose at least two distinct agents from Neon, GPT, Claude, Grok and Copilot.")
}

function location() {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  if (!isAbsolute(base)) throw Error("Use an absolute user configuration path.")
  const dir = join(base, "orchestrino")
  const file = join(dir, "teams.json")
  for (const path of [base, dir, file]) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat && ((stat.mode & 0o022) || stat.uid !== process.getuid() ||
        (path === file ? !stat.isFile() || stat.nlink !== 1 || stat.size > 65536 : !stat.isDirectory())))
      throw Error("Unsafe Orchestrino preferences path. Check ownership, permissions and links.")
  }
  return { dir, file }
}

export function loadTeams() {
  const { file } = location()
  const state = { teams: structuredClone(builtins), defaults: {} }
  let data
  try { data = JSON.parse(readFileSync(file, "utf8")) } catch (err) {
    if (err.code === "ENOENT") return state
    invalid()
  }
  if (!record(data) || !record(data.teams) || !record(data.defaults) ||
      Object.keys(data).some(k => !["teams", "defaults", "lead"].includes(k))) invalid()
  for (const [name, members] of Object.entries(data.teams)) {
    checkTeam(name, members)
    state.teams[name] = members
  }
  for (const [flow, name] of Object.entries(data.defaults)) {
    if (!workflows.includes(flow) || typeof name !== "string" || !Object.hasOwn(state.teams, name)) invalid()
    state.defaults[flow] = name
  }
  if (data.lead !== undefined) {
    if (!builtins.all.includes(data.lead)) invalid()
    state.lead = data.lead
  }
  return state
}

// Use one exclusive temporary file so simultaneous clients cannot overwrite each other's changes.
function update(change) {
  const { dir, file } = location()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = file + ".tmp"
  let fd
  try { fd = openSync(tmp, "wx", 0o600) } catch (error) {
    if (error.code === "EEXIST") throw Error("Teams are busy. Retry shortly or inspect orchestrino/teams.json.tmp.")
    throw error
  }
  let committed = false
  try {
    const state = loadTeams()
    const status = change(state)
    for (const key of Object.keys(builtins)) delete state.teams[key]
    const json = JSON.stringify(state, null, 2) + "\n"
    if (Buffer.byteLength(json) > 65536) throw Error("Too many saved teams.")
    writeFileSync(fd, json)
    fsyncSync(fd)
    renameSync(tmp, file)
    committed = true
    return status
  } finally {
    closeSync(fd)
    if (!committed) unlinkSync(tmp)
  }
}

function spoken(text) {
  let m
  if (/^(?:show|list) (?:my )?teams$/.test(text)) return "list"
  if ((m = /^save (?:my )?team (\S+) (?:with|using) (.+)$/.exec(text))) return "save " + m[1] + " " + m[2]
  if ((m = /^use team (\S+) for (\S+) by default$/.exec(text))) return "default " + m[2] + " " + m[1]
  if ((m = /^use team (\S+) by default(?: for (\S+))?$/.exec(text))) return "default " + (m[2] || "all") + " " + m[1]
  if ((m = /^(?:set|switch|swap|change) (?:my |the )?default (?:(\S+) )?team to (\S+)$/.exec(text))) return "default " + (m[1] || "all") + " " + m[2]
  if ((m = /^reset (?:my )?(?:default )?(?:(\S+) )?teams?$/.exec(text))) return "reset " + (m[1] || "all")
  if ((m = /^delete (?:my )?team (\S+)$/.exec(text))) return "delete " + m[1]
  if ((m = /^(?:set|switch|swap|change) (?:my |the )?default lead to (.+)$/.exec(text))) return "lead " + m[1]
  if (/^reset (?:my )?default lead$/.test(text)) return "lead auto"
}

function agent(text) {
  const match = intent("Switch to " + text)
  if (!match || Object.keys(match).length !== 1 || ![...builtins.all, "auto"].includes(match.lead))
    throw Error("Unknown agent. Choose Neon, GPT, Claude, Grok or Copilot.")
  return match.lead
}

export function teamRequest(text) {
  if (typeof text !== "string" || /[\r\n]/.test(text.trim())) return
  const input = text.trim().toLowerCase().replace(opening, "").replace(/[.!?…]+$/, "").replace(/\s+/g, " ")
  const command = /^\/team(?: |$)/.test(input) ? input.slice(6) || "list" : spoken(input)
  if (command) return "/team " + command
}

export function teamCommand(text) {
  const command = teamRequest(text)?.slice(6)
  if (!command) return
  if (command === "list") {
    const { teams, defaults, lead } = loadTeams()
    return ["Default lead · " + (lead || "auto"), ...Object.entries(teams).map(([k, v]) => k + " · " + v.join(", ")),
      ...workflows.map(k => k + " default · " + (defaults[k] || "built-in"))].join("\n")
  }
  const [action, key, ...rest] = command.split(" ")
  if (action === "lead") {
    const lead = agent(command.slice(5))
    return update(state => {
      if (lead === "auto") delete state.lead
      else state.lead = lead
      return "Default lead · " + lead
    })
  }
  if (action === "save" && key && rest.length) {
    const names = rest.join(" ").replace(/\b(?:git[ -]?hub )?co[ -]?pilot\b|\b(?:chat[ -]?)?g[. ]*p[. ]*t\b\.?/g, agent)
    const members = names.split(/\s*(?:,\s*(?:and\s+)?|\band\b|\+)\s*| +/).map(agent)
    checkTeam(key, members)
    return update(({ teams }) => {
      teams[key] = members
      return "Saved team " + key + " · " + members.join(", ")
    })
  }
  if (action === "delete" && key && !rest.length) return update(({ teams, defaults }) => {
    if (!Object.hasOwn(teams, key) || key in builtins) throw Error("Choose a saved custom team.")
    delete teams[key]
    for (const flow of workflows) if (defaults[flow] === key) delete defaults[flow]
    return "Deleted team " + key
  })
  if ((action === "default" && rest.length === 1) || (action === "reset" && !rest.length)) {
    const flows = !key || key === "all" ? workflows : [key]
    if (!flows.every(k => workflows.includes(k))) throw Error(usage)
    return update(({ teams, defaults }) => {
      const name = rest[0]
      if (name && !Object.hasOwn(teams, name)) throw Error("Unknown team. Use /team list.")
      for (const flow of flows) {
        if (name) defaults[flow] = name
        else delete defaults[flow]
      }
      return "Default for " + flows.join(", ") + " · " + (name || "built-in")
    })
  }
  throw Error(usage)
}
