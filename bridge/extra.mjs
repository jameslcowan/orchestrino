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

// Run the same checks again at dispatch. Neither CLI receives provider keys,
// project config, or task text in argv. Only the CLIs access their own login.
async function invoke(cli, signal, directory, job) {
  signal?.throwIfAborted()
  const grok = cli === "grok"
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
  let reason = grok ? "Grok Build subscription unverified. Run grok login and check grok usage --json."
    : "Antigravity subscription unverified. Run agy login with Google OAuth and check agy models."
  try {
    if (grok) {
      const info = JSON.parse(await inspect("inspect", "--json"))
      if (info.loginPolicy?.apiKeyAuthDisabled !== true || info.loginPolicy.authProviderCommand ||
          [info.hooks, info.mcpServers, info.plugins].some(list => !Array.isArray(list) || list.length))
        throw Error()
      const usage = JSON.parse(await inspect("usage", "--json"))
      if (usage.status !== "ok" || !usage.plan || usage.partialFailure != null) throw Error()
      if (!Number.isFinite(usage.usedPercent) || usage.usedPercent < 0 || usage.usedPercent >= 100) {
        reason = "Grok Build needs remaining plan allowance. Check grok usage --json."
        throw Error()
      }
      if (usage.payAsYouGo?.mode !== "disabled") {
        reason = "Disable Grok Build pay-as-you-go and confirm disabled in grok usage --json."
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
      "--verbatim", "--output-format", "streaming-json", "-p"] :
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
