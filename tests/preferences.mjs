import test from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { loadTeams, teamCommand, teamRequest } from "../core/preferences.mjs"

function isolate(t) {
  const { HOME, XDG_CONFIG_HOME } = process.env
  const home = mkdtempSync(join(tmpdir(), "orchestrino-teams-"))
  process.env.HOME = home
  process.env.XDG_CONFIG_HOME = join(home, "config dir")
  t.after(() => {
    for (const [key, value] of Object.entries({ HOME, XDG_CONFIG_HOME }))
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    rmSync(home, { recursive: true, force: true })
  })
  const dir = join(process.env.XDG_CONFIG_HOME, "orchestrino")
  return { home, dir, file: join(dir, "teams.json") }
}

test("plain speech and recognition alone cannot change preferences", t => {
  const { home } = isolate(t)
  for (const text of ["delete fast", "list", "save fast GPT Claude", "How do I reset my team?",
    "Review this: delete team fast", "Delete team fast\nPlease", "Run a swarm with team fast", null]) {
    assert.equal(teamRequest(text), undefined)
    assert.equal(teamCommand(text), undefined)
  }
  assert.equal(teamRequest("Okay, set my default swarm team to Fast."), "/team default swarm fast")
  assert.equal(teamRequest("Please save team Fast with GPT, Claude and Copilot."), "/team save fast gpt, claude and copilot")
  assert.equal(teamRequest("Swap my default arena team to fast"), "/team default arena fast")
  assert.equal(teamRequest("Use team fast for swarm by default"), "/team default swarm fast")
  assert.equal(teamRequest("Switch my default lead to Claude"), "/team lead claude")
  assert.equal(teamCommand("Show my teams"), teamCommand("/team"))
  const state = loadTeams()
  assert.deepEqual(state.defaults, {})
  assert.deepEqual(state.teams.all, ["neon", "gpt", "claude", "grok", "copilot"])
  assert.deepEqual(state.teams.standard, ["gpt", "claude", "grok"])
  state.teams.all.pop()
  assert.equal(loadTeams().teams.all.length, 5)
  assert.deepEqual(readdirSync(home), [])
})

test("spoken and slash commands share defaults, aliases and custom teams", t => {
  const { dir, file } = isolate(t)
  teamCommand("Save team fast with GPT, Claude and Copilot.")
  assert.deepEqual(loadTeams().teams.fast, ["gpt", "claude", "copilot"])
  teamCommand("/team save focused Gemini Opus Chat GPT GitHub Co-Pilot")
  assert.deepEqual(loadTeams().teams.focused, ["neon", "claude", "gpt", "copilot"])
  teamCommand("Use team fast by default")
  assert.deepEqual(loadTeams().defaults, { swarm: "fast", arena: "fast", council: "fast", audit: "fast" })
  teamCommand("Use team all by default for swarm.")
  teamCommand("/team default audit standard")
  teamCommand("Reset my arena team")
  teamCommand("/team reset council")
  assert.deepEqual(loadTeams().defaults, { swarm: "all", audit: "standard" })
  teamCommand("Set my default swarm team to fast.")
  teamCommand("Delete team fast.")
  assert.equal(loadTeams().teams.fast, undefined)
  assert.deepEqual(loadTeams().defaults, { audit: "standard" })
  teamCommand("/team default all focused")
  assert.match(teamCommand("/team list"), /swarm default · focused/)
  teamCommand("Reset my teams")
  assert.deepEqual(loadTeams().defaults, {})
  teamCommand("/team delete focused")
  assert.deepEqual(JSON.parse(readFileSync(file)), { teams: {}, defaults: {} })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dir), ["teams.json"])
})

test("a default lead is optional and independent of team defaults", t => {
  const { home } = isolate(t)
  delete process.env.XDG_CONFIG_HOME
  assert.ok(!Object.hasOwn(loadTeams(), "lead"))
  teamCommand("Set my default lead to Neon.")
  assert.equal(loadTeams().lead, "neon")
  teamCommand("Switch my default lead to Claude")
  teamCommand("Reset my default team")
  assert.match(teamCommand("Show my teams"), /Default lead · claude/)
  teamCommand("Reset my default lead")
  assert.equal(loadTeams().lead, undefined)
  teamCommand("/team lead Codex")
  assert.equal(loadTeams().lead, "gpt")
  teamCommand("/team lead auto")
  assert.ok(!Object.hasOwn(loadTeams(), "lead"))
  assert.ok(existsSync(join(home, ".config/orchestrino/teams.json")))
})

test("invalid requests, duplicate aliases and reserved names leave the saved file untouched", t => {
  const { file } = isolate(t)
  teamCommand("/team save fast grok neon")
  const before = readFileSync(file)
  for (const cmd of ["save all gpt grok", "delete standard", "delete missing", "save ../fast gpt grok",
    "save constructor gpt grok", "save __proto__ gpt grok", "save fast codex GPT", "save fast gpt",
    "save fast gpt,,grok", "save fast gpt unknown", "save fast auto grok", "lead bad", "lead",
    "default swarm missing", "default all constructor", "default x fast", "reset audit fast", "save"])
    assert.throws(() => teamCommand("/team " + cmd), Error, cmd)
  assert.deepEqual(readFileSync(file), before)
  writeFileSync(file + ".tmp", "another writer")
  assert.throws(() => teamCommand("/team lead claude"), /busy/)
  assert.deepEqual(readFileSync(file), before)
  assert.equal(readFileSync(file + ".tmp", "utf8"), "another writer")
})

test("invalid stored settings and unsafe files cannot silently reroute work or be overwritten", t => {
  const { file, dir, home } = isolate(t)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const data of ["{", "null", '{"teams":{"all":["gpt","claude"]},"defaults":{}}',
    '{"teams":{"__proto__":["gpt","neon"]},"defaults":{}}', '{"teams":{"x":["codex","gpt"]},"defaults":{}}',
    '{"teams":{},"defaults":{"swarm":"missing"}}', '{"teams":{},"defaults":{},"lead":"auto"}']) {
    writeFileSync(file, data, { mode: 0o600 })
    assert.throws(loadTeams)
    assert.throws(() => teamCommand("/team reset"))
    assert.equal(readFileSync(file, "utf8"), data)
  }
  writeFileSync(file, '{"teams":{},"defaults":{}}')
  chmodSync(file, 0o666)
  assert.throws(loadTeams, /Unsafe/)
  chmodSync(file, 0o600)
  linkSync(file, join(home, "original"))
  assert.throws(loadTeams, /Unsafe/)
  rmSync(file)
  symlinkSync(join(home, "original"), file)
  assert.throws(() => teamCommand("/team lead neon"), /Unsafe/)
  rmSync(dir, { recursive: true })
  symlinkSync(home, dir)
  assert.throws(loadTeams, /Unsafe/)
  process.env.XDG_CONFIG_HOME = "."
  assert.throws(loadTeams, /absolute/)
})
