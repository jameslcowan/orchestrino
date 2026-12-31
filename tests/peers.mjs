import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { peers } from "../bridge/peers.mjs"

const [codex, copilot] = peers
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "orchestrino-peers-"))
  const env = process.env
  process.env = { HOME: dir, PATH: dir, PRIVATE_TOKEN: "SECRET" }
  t.after(() => {
    process.env = env
    rmSync(dir, { recursive: true, force: true })
  })
  const mode = x => writeFileSync(join(dir, "mode"), x)
  mode("ok")
  for (const file of ["codex", "gh", "copilot"]) writeFileSync(join(dir, file), `#!${process.execPath}
    const fs = require("node:fs"), assert = require("node:assert/strict")
    const mode = fs.readFileSync(__dirname + "/mode", "utf8"), args = process.argv.slice(2)
    const tool = require("node:path").basename(__filename)
    const requireFlags = (...flags) => flags.forEach(x => assert.ok(args.includes(x)))
    assert.equal(process.env.PRIVATE_TOKEN, undefined)
    assert.ok(!args.join("").includes("SECRET"))
    if (args[0] === "login") console.error(mode === "key" ? "Logged in using API key" : "Logged in using ChatGPT")
    else if (args[0] === "app-server") {
      const lines = require("node:readline").createInterface({input:process.stdin})
      lines.on("line", line => {
        if (JSON.parse(line).method !== "account/rateLimits/read") return
        console.log(JSON.stringify({id:2,result:{rateLimits:{planType:"pro",primary:{usedPercent:10},
          secondary:{usedPercent:mode === "exhausted" ? 100 : 20},credits:{hasCredits:mode === "credits",unlimited:false}}}}))
      })
    } else if (args[0] === "auth") {
      requireFlags("--active", "github.com")
      console.log(mode === "pat" ? "Token: ghp_******" : "Token: gho_******")
    } else if (args[0] === "api") {
      requireFlags("/copilot_internal/user", "--jq", "github.com")
      assert.match(args.at(-1), /overage_permitted == false/)
      console.log(mode === "exhausted" ? "" : "active")
    } else if (args.includes("--version")) console.log("GitHub Copilot CLI 1.0")
    else {
      const prompt = fs.readFileSync(0, "utf8")
      assert.ok(prompt.includes("SECRET") && prompt.includes("sample.txt"))
      assert.equal(process.cwd(), __dirname)
      fs.appendFileSync(__dirname + "/runs", tool + " ")
      if (tool === "codex") {
        requireFlags("exec", "--sandbox", "read-only", "--ignore-user-config", "--ephemeral", "--no-subagents",
          "shell_tool", "plugins", "hooks", "apps", "--json", "-")
        console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"findings"}}))
        console.log(JSON.stringify({type:mode === "error" ? "turn.failed" : "turn.completed"}))
      } else {
        requireFlags("--disable-builtin-mcps", "--no-custom-instructions", "--available-tools=view", "--sync-session=off")
        assert.ok(!prompt.includes("@"))
        const home = process.env.COPILOT_HOME
        assert.equal(process.env.HOME, home)
        assert.ok(process.env.GH_CONFIG_DIR.endsWith("/.config/gh"))
        assert.equal(fs.readdirSync(home).length, 0)
        fs.writeFileSync(__dirname + "/profile", home)
        if (mode === "error") { console.error("SECRET"); process.exit(1) }
        console.log("findings")
      }
    }
  `, { mode: 0o700 })
  const runs = join(dir, "runs")
  writeFileSync(runs, "")
  return { mode, runs: () => readFileSync(runs, "utf8"), profile: () => readFileSync(join(dir, "profile"), "utf8"),
    run: (worker, opts) => worker.run({ directory: dir, prompt: "SECRET", files: [{ path: "sample.txt", text: "@hidden" }], ...opts }) }
}

test("Native CLI peers use stdin, isolated profiles and verified subscription routes", async t => {
  const f = fixture(t)
  let draft
  assert.equal(await f.run(codex, { onText: text => { draft = text } }), "findings")
  assert.equal(draft, "findings")
  draft = undefined
  assert.equal(await f.run(copilot, { onText: text => { draft = text } }), "findings")
  assert.equal(draft.trim(), "findings")
  assert.equal(existsSync(f.profile()), false)
  assert.equal(f.runs(), "codex copilot ")
})

test("API keys, personal access tokens, credits, exhausted allowance and aborted tasks stop before dispatch", async t => {
  const f = fixture(t)
  for (const [worker, mode] of [[codex, "key"], [codex, "credits"], [copilot, "pat"], [codex, "exhausted"], [copilot, "exhausted"]]) {
    f.mode(mode)
    await assert.rejects(f.run(worker), /ChatGPT|OAuth|allowance/)
  }
  for (const peer of peers) await assert.rejects(f.run(peer, { signal: AbortSignal.abort() }), { name: "AbortError" })
  for (const [worker, key] of [[codex, "OPENAI_BASE_URL"], [codex, "CODEX_API_KEY"], [copilot, "GH_TOKEN"], [copilot, "COPILOT_PROVIDER_BASE_URL"]]) {
    process.env[key] = "override"
    await assert.rejects(f.run(worker), /overrides/)
    delete process.env[key]
  }
  assert.equal(f.runs(), "")
})

test("Failed CLI calls are not retried and diagnostics stay private", async t => {
  const f = fixture(t)
  f.mode("error")
  for (const worker of peers) await assert.rejects(f.run(worker), err => !err.message.includes("SECRET"))
  assert.equal(existsSync(f.profile()), false)
  assert.equal(f.runs(), "codex copilot ")
})
