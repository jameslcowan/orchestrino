import { spawnSync } from "node:child_process"
import { accessSync, constants, existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"
import { createInterface } from "node:readline/promises"
import { harnesses } from "./harnesses.mjs"
import { nativePlan, nativeSwarm } from "./native.mjs"

// These are fixed commands, never supplied by an agent. Login stays in the provider CLI.
const clients = new Map([
  ["claude-code", ["Claude Code", "Claude subscription", "claude", "claude auth login --claudeai"]],
  ["codex", ["Codex", "ChatGPT", "codex", "codex login"]],
  ["opencode", ["OpenCode", "Google AI Ultra", "opencode", "opencode auth login google-ai-plan --method google"]],
  ["antigravity", ["Antigravity", "Google OAuth", "agy", "agy login"]],
  ["grok", ["Grok Build", "SuperGrok", "grok", "grok login"]],
  ["copilot", ["GitHub Copilot", "GitHub OAuth", "copilot", "gh auth login --hostname github.com --web"]],
])
const has = bin => process.env.PATH.split(delimiter).some(dir => {
  if (!isAbsolute(dir)) return false
  try { accessSync(join(dir, bin), constants.X_OK); return true } catch { return false }
})
const app = join(homedir(), ".local/share/orchestrino/app")
const label = id => clients.get(id)[0]
const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)

async function ask(question, signal) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try { return (await rl.question(question, { signal })).trim() }
  finally { rl.close() }
}

function diagnostics() {
  const lines = []
  const check = (bin, args) => spawnSync(bin, args, { cwd: homedir(), encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] })
  if (existsSync(join(app, ".files"))) {
    const verified = check("sha256sum", ["--check", "--status", join(app, ".files")]).status === 0
    lines.push(verified ? "Installed files verified." : "Managed files changed or missing. Review local edits before repair.")
  } else lines.push("Bridge not installed. Run bash setup.sh from the checkout.")
  for (const bin of ["claude", "codex"]) if (has(bin)) {
    const result = check(bin, ["mcp", "get", "orchestrino"])
    const ok = result.status === 0 && result.stdout.includes(join(app,"bridge/index.mjs"))
    lines.push(bin + (ok ? " · host registered" : " · host registration missing or different. Check with " + bin + " mcp get orchestrino."))
  }
  if (has("opencode")) {
    const dir = process.env.OPENCODE_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
    lines.push(existsSync(join(dir, "plugins/lead.js")) ? "OpenCode lead plugin found. Check /leads." :
      "OpenCode lead plugin optional. Add with bash setup.sh --opencode.")
  }
  return lines.join("\n")
}

const sample = "A user submits 9 AM, then selects 10 AM before the first booking succeeds. Which time should the confirmation show? Suggest one fix in two sentences."
export function sampleRequest(id) {
  return "Run a native swarm with " + label(id) + " to review this example. " + sample
}
const preview = id => [
  "Preview · one " + label(id) + " worker · " + clients.get(id)[1],
  sample,
  "Only the sample goes to the worker. No project files or chat history. No worker has run.",
  "A live review uses plan allowance. No API-key fallback. Provider overages may apply.",
].join("\n")

async function connect(arg, detected, signal) {
  const list = [...clients.keys()]
  if (!arg) {
    const menu = list.map((id,i) => (i+1) + ". " + label(id) + " · " + (detected.includes(id) ? "orchestrino connect " + id : "install " + clients.get(id)[2] + " first")).join("\n")
    if (!interactive()) return menu
    console.log(menu)
    arg = await ask("Which client? Enter a number or press Enter to skip. ", signal)
    if (!arg) return
    arg = list[Number(arg)-1] || arg
  }
  const id = list.find(k => [k,clients.get(k)[2],label(k).toLowerCase(),label(k).toLowerCase().replaceAll(" ","-")].includes(arg.toLowerCase()))
  if (!id) throw Error("Unknown client. Run orchestrino connect to see the list.")
  const [name,plan,bin,login] = clients.get(id)
  if (!has(bin)) throw Error("Install " + name + " (" + bin + ") first. Then run orchestrino connect " + id + ".")
  const [exe,...args] = login.split(" ")
  if (!has(exe)) throw Error("Install " + exe + " to sign in to " + name + ".")
  const message = name + " · " + plan + " · " + login +
    (id === "grok" ? "\nGrok Build signs in separately from xAI in OpenCode." : "")
  if (!interactive()) return message + "\nRun this in a terminal to sign in, then check orchestrino doctor."
  console.log(message)
  if (!/^y(es)?$/i.test(await ask("Open the provider's own sign-in? [y/N] ", signal))) return "Skipped."
  if (spawnSync(exe,args,{ cwd:homedir(),stdio:"inherit" }).status !== 0)
    throw Error("Sign-in incomplete. Resume with orchestrino connect " + id + ".")
  return onboarding("doctor", [], signal)
}

export async function onboarding(command, args, signal) {
  const json = command === "setup" && args.length === 1 && args[0] === "--json"
  if (args.length && command !== "connect" && !json) throw Error("Try orchestrino " + command + " without options.")
  const detected = [...clients].filter(([,v]) => has(v[2])).map(([id]) => id)
  if (command === "connect") return connect(args.join(" "),detected,signal)
  const doctor = command === "doctor"
  const voice = command === "walkthrough"
  // First use checks only known built-ins. Custom adapters stay behind an explicit harness request.
  const excluded = [...harnesses().keys()].filter(id => !detected.includes(id))
  const { ready, blocked } = await nativeSwarm({ chosen:"all", excluded }, { inventory:"inspect" }, signal)
  const lines = [doctor ? diagnostics() : "Orchestrino · first review"]
  if (ready.length) lines.push("Ready · " + ready.map(label).join(", "))
  if (!ready.length || doctor) for (const b of blocked) lines.push(label(b.id) + " · " + b.reason)
  if (ready.includes("antigravity") && ready.includes("opencode"))
    lines.push("OpenCode and Antigravity may share a Google allowance.")
  if (!ready.length) {
    lines.push("No verified worker yet. No model calls.")
    const login = blocked.find(b => /sign in|sign-in|log in|auth login|grok login|agy login/i.test(b.reason))
    lines.push("Next · " + (login ? "orchestrino connect " + login.id : detected.length
      ? "Resolve the check above, then run orchestrino doctor."
      : "install a supported CLI and run orchestrino repair. See orchestrino connect for options."))
    return json ? JSON.stringify({ message: lines.join("\n") }) : lines.join("\n")
  }
  const id = ready[0]
  if (json) return JSON.stringify({ message: preview(id), request: sampleRequest(id), worker: label(id) })
  if (doctor) return [...lines,"Next · orchestrino setup for a guided preview."].join("\n")
  if (!voice && (detected.includes("claude-code") || detected.includes("codex")))
    lines.push("In your restarted client, say “Walk me through Orchestrino setup.”")
  if (voice) return [...lines,preview(id),"Only after explicit approval, run this sample request once:",sampleRequest(id)].join("\n")
  if (!interactive()) return [...lines,preview(id),"Open a terminal and run orchestrino setup to continue."].join("\n")
  console.log(lines.join("\n"))
  let chosen = id
  if (ready.length > 1) {
    console.log(ready.map((r,i) => (i+1) + ". " + label(r)).join("   "))
    const answer = await ask("Reviewer number [1] or q to skip: ", signal)
    if (/^q$/i.test(answer)) return "No worker called. Resume with orchestrino setup."
    chosen = ready[Number(answer || 1)-1]
    if (!chosen) throw Error("Choose a listed reviewer number. Resume with orchestrino setup.")
  }
  console.log(preview(chosen))
  if (await ask("Type run to send this sample, or press Enter to finish. ", signal) !== "run")
    return "No worker called. Resume with orchestrino setup."
  const report = await nativeSwarm(nativePlan(sampleRequest(chosen)), {label:"First review · booking time"}, signal)
  return report + "\n\nNext · “Run a native swarm with " + label(chosen) + " to review my latest change.”"
}
