import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { nativePlan } from "../bridge/native.mjs"
import { sampleRequest } from "../bridge/onboarding.mjs"
import { view } from "../plugins/neon-requests/intent.js"
import { firstReview } from "../plugins/neon-requests/menu.js"

const cwd = fileURLToPath(new URL("../", import.meta.url))
const login = { loggedIn:true, authMethod:"claude.ai", apiProvider:"firstParty", subscriptionType:"max" }
const clients = ["claude-code","codex","opencode","antigravity","grok","copilot"]

// Real installer, launcher, filesystem, bridge and MCP. The fake CLI records every call.
function clean(t) {
  const home = mkdtempSync(join(tmpdir(),"orchestrino new user "))
  t.after(() => rmSync(home,{recursive:true, force:true}))
  const bin = join(home,"bin")
  mkdirSync(bin)
  for (const name of "bash dirname sha256sum grep cmp install rm cat mkdir mktemp mv chmod sed cp cut awk".split(" "))
    symlinkSync("/usr/bin/" + name,join(bin,name))
  symlinkSync(process.execPath,join(bin,"node"))
  function run(command,args=[],input) {
    const p = spawnSync(command,args,{cwd,input,encoding:"utf8",timeout:20000,env:{HOME:home,PATH:bin}})
    assert.ifError(p.error)
    assert.equal(p.status,0,p.stderr || p.stdout)
    return p.stdout
  }
  const cli=(...args)=>run(join(home,".local/bin/orchestrino"),args)
  const setup=(...args)=>run("bash",["setup.sh",...args])
  const claude = () => writeFileSync(join(bin,"claude"),'#!/bin/bash\n'+
    'echo "$*" >> "$HOME/events"\n'+
    'case "$1 $2" in\n'+
    '  "mcp get") cat "$HOME/mcp" ;;\n'+
    '  "mcp add") echo "$*" > "$HOME/mcp" ;;\n'+
    '  "--safe-mode --restricted") [[ "$*" == *"auth status --json"* ]] || exit 1; echo \''+JSON.stringify(login)+'\' ;;\n'+
    '  *) exit 1 ;;\nesac\n',{mode:0o700})
  return {home,bin,cli,setup,claude,events:()=>readFileSync(join(home,"events"),"utf8")}
}

test("clean home with no clients has a usable escape route and no automatic login", t=>{
  const f=clean(t)
  assert.match(f.setup("--dry-run"),/Preview only/)
  assert.ok(!existsSync(join(f.home,".local")))
  assert.match(f.setup(),/Registered clients: none.*No verified worker.*install a supported CLI/s)
  assert.match(f.cli("connect"),/install claude/)
  assert.match(f.cli("doctor"),/Installed files verified/)
  assert.match(f.cli("repair","--dry-run"),/Preview only/)
  assert.throws(()=>f.cli("update","--dry-run"),/Check the remote/)
})

test("single signed-in Claude with no OpenCode can install, resume and preview with no model call",t=>{
  const f=clean(t)
  f.claude()
  assert.match(f.setup("--dry-run"),/Would install/)
  assert.ok(!existsSync(join(f.home,"events")))
  const output=f.setup()
  assert.match(output,/Walk me through Orchestrino setup.*Ready · Claude Code.*Preview · one Claude Code/s)
  assert.doesNotMatch(output,/OpenCode unavailable/)
  assert.match(f.cli("repair"),/Ready · Claude Code/)
  assert.match(f.cli("doctor"),/claude · host registered/)
  assert.match(f.cli("connect","claude"),/claude auth login --claudeai/)
  const info=JSON.parse(f.cli("setup","--json"))
  assert.equal(info.request,sampleRequest("claude-code"))
  assert.ok(!info.message.includes(info.request))
  assert.match(f.cli("preview",info.request),/no model calls/)
  const events=f.events()
  assert.equal(events.match(/mcp add/g).length,1)
  assert.doesNotMatch(events,/auth login| -p /)
  assert.ok(!existsSync(join(f.home,".local/share/orchestrino/runs")))
})

test("a host in ~/.local/bin is registered before being offered as a worker",t=>{
  const f=clean(t)
  f.claude()
  mkdirSync(join(f.home,".local/bin"),{recursive:true})
  renameSync(join(f.bin,"claude"),join(f.home,".local/bin/claude"))
  assert.match(f.setup(),/Registered clients: claude.*Ready · Claude Code/s)
  assert.ok(existsSync(join(f.home,"mcp")))
})

test("OpenCode-only install chooses lead UI, reloads, and tolerates missing account",t=>{
  const f=clean(t)
  writeFileSync(join(f.bin,"opencode"),'#!/bin/bash\nif [[ "$1" == reload ]]; then echo reload >> "$HOME/events"; exit 0; fi\nexit 1\n',{mode:0o700})
  const out=f.setup()
  assert.match(out,/OpenCode · use \/connect/)
  assert.ok(existsSync(join(f.home,".config/opencode/plugins/lead.js")))
  assert.equal(f.events(),"reload\n")
  assert.match(f.cli("doctor"),/OpenCode lead plugin found/)
})

test("every tailored example selects one explicit verified CLI",()=>{
  for (const id of clients) assert.deepEqual(nativePlan(sampleRequest(id)).chosen,[id])
})

test("OpenCode recognizes the walkthrough only in direct requests and waits for approval",async()=>{
  assert.equal(view("Walk me through Orchestrino setup."),"neon.setup")
  assert.equal(view("How do I set up Orchestrino?"),undefined)
  assert.equal(view("Fix Walk me through Orchestrino setup."),undefined)
  for (const answer of [false,undefined,true]) {
    const calls=[], notices=[]
    const request=sampleRequest("grok")
    await firstReview({confirm:async()=>answer,alert:async x=>notices.push(x)},async args=>{
      calls.push(args)
      return args[0]==="setup"?JSON.stringify({message:"Check",request,worker:"Grok Build"}):"Sample reply"
    })
    assert.deepEqual(calls,answer?[["setup","--json"],["run",request]]:[["setup","--json"]])
    if(answer)assert.match(notices[0].message,/Sample reply/)
  }
})
