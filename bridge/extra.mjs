import { execFile } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { createInterface } from "node:readline"
import { promisify } from "node:util"

const execute = promisify(execFile)
const agyFlags = ["--no-server", "--settings", JSON.stringify({
  modelProvider: "", useG1Credits: false, allowNonWorkspaceAccess: false, toolPermission: "strict",
  permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"] },
})]
const neon = "gemini-4-neon-medium"

// The shell route has no "grok usage --json". Ask the CLI for the same ACP
// metadata as /usage, without opening a session or sending a model prompt.
async function grokBilling(proc) {
  const methods = ["initialize", "_x.ai/billing", "_x.ai/auto-topup-rule"]
  const replies = []
  const send = (id, params = {}) => proc.child.stdin.write(JSON.stringify({
    jsonrpc: "2.0", id, method: methods[id - 1], params,
  }) + "\n")
  createInterface({ input: proc.child.stdout }).on("line", line => {
    try {
      const { id, result, error } = JSON.parse(line)
      if (id == null) return // notifications
      if (id !== replies.length + 1 || error || !result || typeof result !== "object" || Array.isArray(result)) throw Error()
      replies.push(result)
      if (id < methods.length) send(id + 1)
      else proc.child.stdin.end()
    } catch {
      proc.child.kill("SIGKILL")
    }
  })
  send(1, { protocolVersion: 1, clientCapabilities: {} })
  await proc
  if (replies.length !== 3 || replies[0].protocolVersion !== 1) throw Error()
  return replies
}

// Run the same checks again at dispatch. Neither CLI receives provider keys,
// project config, or task text in argv. Only the CLIs access their own login.
async function invoke(cli, signal, directory, job) {
  signal?.throwIfAborted()
  const grok = cli === "grok"
  const effort = process.env.ORCHESTRINO_GROK_EFFORT ?? "medium"
  if (grok && !["low", "medium", "high", "xhigh"].includes(effort))
    throw Error("Set ORCHESTRINO_GROK_EFFORT to low, medium, high or xhigh.")
  const overrides = grok ? /^(XAI|GROK)_/i : /^(GOOGLE|AGY|GEMINI|ANTIGRAVITY)_/i
  if (Object.entries(process.env).some(([key, value]) => value && overrides.test(key)))
    throw Error("Provider environment override detected. Unset provider variables and restart the host.")
  const temp = grok && mkdtempSync(join(tmpdir(), "orchestrino-grok-"))
  const env = { HOME: temp || homedir(), PATH: process.env.PATH, LANG: "C.UTF-8" }
  if (grok) Object.assign(env, {
    GROK_AUTH_PATH: join(homedir(), ".grok", "auth.json"), GROK_DISABLE_API_KEY_AUTH: "1", GROK_DISABLE_AUTOUPDATER: "1",
  })
  const call = args => {
    signal?.throwIfAborted()
    const proc = execute(cli, grok ? args : [...agyFlags, ...args], {
      env, signal, cwd: directory || env.HOME, killSignal: "SIGKILL", maxBuffer: 2 << 20,
    })
    proc.child.stdin.on("error", () => {})
    return proc
  }
  const inspect = async (...args) => {
    const proc = call(args)
    proc.child.stdin.end()
    return (await proc).stdout
  }
  let reason = grok ? "Grok Build subscription unverified. Run grok login and check /usage inside Grok."
    : "Antigravity subscription unverified. Run agy login with Google OAuth and check agy models."
  try {
    if (grok) {
      const info = JSON.parse(await inspect("inspect", "--json"))
      if (info.loginPolicy?.apiKeyAuthDisabled !== true || info.loginPolicy.authProviderCommand ||
          [info.hooks, info.mcpServers, info.plugins].some(list => !Array.isArray(list) || list.length))
        throw Error()
      if (!/^You are logged in with grok\.com\.$/m.test(await inspect("models"))) throw Error()
      const [, billing, topup] = await grokBilling(call(["agent", "--no-leader", "stdio"]))
      const c = billing.config
      if (!/^supergrok(?:[ _-]|$)/i.test(billing.subscription_tier) || c?.isUnifiedBillingUser !== true) throw Error()
      if (!Number.isFinite(c.creditUsagePercent) || c.creditUsagePercent < 0 || c.creditUsagePercent >= 100) {
        reason = "Grok Build needs remaining plan allowance. Check /usage inside Grok."
        throw Error()
      }
      // An empty auto-topup response means no rule. Reject ambiguous schemas.
      if (c.prepaidBalance?.val !== 0 || (c.onDemandCap !== undefined && c.onDemandCap?.val !== 0) ||
          (billing.on_demand_enabled !== undefined && billing.on_demand_enabled !== false) ||
          (Object.keys(topup).length && topup.rule?.enabled !== false)) {
        reason = "Grok Build needs no prepaid balance, pay-as-you-go or auto top-up. Check /usage inside Grok."
        throw Error()
      }
    } else {
      if (existsSync(join(homedir(), ".gemini", "config", "hooks.json"))) {
        reason = "Antigravity global hooks are enabled. Use a clean CLI profile."
        throw Error()
      }
      if (!/^Signed in as .+ \(Google OAuth\)\.$/m.test(await inspect("login", "--status"))) throw Error()
      const [models, usage] = await Promise.all([inspect("models"), inspect("usage", "--json")])
      if (!models.split("\n").some(line => line.split(/\s+/)[0] === neon)) throw Error()
      reason = "Antigravity needs remaining Gemini plan allowance. Check agy usage."
      const quota = JSON.parse(usage)
      const buckets = quota.command?.data?.groups?.find(g => g.name === "Gemini Models")?.buckets
      if (quota.status !== "SUCCESS" || !buckets?.length || !buckets.every(b =>
        Number.isFinite(b.remaining_fraction) && b.remaining_fraction > 0 && b.remaining_fraction <= 1)) throw Error()
    }
    if (!job) return
    reason = (grok ? "Grok Build" : "Antigravity") + " did not finish its read-only turn. No fallback attempted."
    if (!directory || !isAbsolute(directory) || !job.prompt?.trim()) throw Error()
    const content = job.prompt + "\nUse only this inline data. Do not invoke tools.\n" + JSON.stringify(job.files ?? [])
    const proc = call(grok ? ["--tools", "read_file", "--disallowed-tools", "read_file,Agent", "--deny", "*",
      "--permission-mode", "dontAsk", "--no-memory", "--no-subagents", "--disable-web-search", "--max-turns", "1",
      "--reasoning-effort", effort, "--verbatim", "--output-format", "streaming-json", "-p"] :
      ["--mode", "plan", "--model", neon, "--disable-slash-commands", "--input-format", "stream-json", "--output-format", "stream-json"])
    let text = "", answer, failed = false
    createInterface({ input: proc.child.stdout }).on("line", line => {
      try {
        const e = JSON.parse(line)
        if (e.type === "error" || e.type === "tool_call" || e.step_update?.step_type === "tool" || e.event === "error") throw Error()
        const delta = grok ? e.type === "text" && e.data : e.step_update?.step_type === "agent_response" && e.step_update.text_delta
        if (typeof delta === "string" && delta) {
          text += delta
          job.onText?.(text)
        }
        if (grok && e.type === "end") answer = e.stopReason === "end_turn" && text
        if (!grok && e.event === "result") answer = e.result.status === "SUCCESS" && !e.result.error && e.result.response
      } catch {
        failed = true
        proc.child.kill("SIGKILL")
      }
    })
    proc.child.stdin.end(grok ? content : JSON.stringify({ event: "user", message: { content } }) + "\n")
    await proc
    signal?.throwIfAborted()
    if (failed || typeof answer !== "string" || !answer.trim()) throw Error()
    return answer.trim()
  } catch (err) {
    signal?.throwIfAborted()
    if (err.code === "ENOENT") throw Error("Install " + cli + " on the bridge PATH and sign in.")
    throw Error(reason)
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true })
  }
}

export const extra = [["grok", "Grok Build", "grok"], ["antigravity", "Antigravity", "agy"]].map(([id, name, cli]) => ({
  id, name,
  check: (signal, directory) => invoke(cli, signal, directory),
  run: job => invoke(cli, job.signal, job.directory, job),
}))
