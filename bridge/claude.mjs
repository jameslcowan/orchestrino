import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { isAbsolute } from "node:path"
import { createInterface } from "node:readline"
import { checkClaude, routes } from "./guard.mjs"

// --bare drops subscription login. Keep the native agent loop, but skip
// personal/project settings, plugins, hooks, MCP servers and interactive approval.
const flags = ["--safe-mode", "--restricted", "--strict-mcp-config", "--no-chrome",
  "--disable-slash-commands", "--permission-mode", "dontAsk", "--permission-prompts", "none"]

function invoke(args, cwd, signal, prompt, onText) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = execFile("claude", [...flags, ...args], {
      cwd, signal, timeout: prompt ? 0 : 6500, killSignal: "SIGKILL", maxBuffer: 8 << 20,
      env: {
        HOME: homedir(), PATH: process.env.PATH, LANG: "C.UTF-8",
        CLAUDE_CODE_DISABLE_ARTIFACT: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        CLAUDE_CODE_MAX_RETRIES: "0", CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1",
      },
    }, (error, stdout) => {
      if (error) return reject(error)
      try { resolve(JSON.parse(prompt ? stdout.trim().split("\n").at(-1) : stdout)) } catch (err) { reject(err) }
    })
    if (prompt && onText) {
      let text = ""
      createInterface({ input: child.stdout }).on("line", line => {
        let item
        try { item = JSON.parse(line) } catch { return }
        if (item.type !== "stream_event" || item.parent_tool_use_id) return
        const event = item.event
        if (event?.type === "message_start") text = ""
        if (event?.type === "content_block_delta" && event.delta?.type === "text_delta")
          onText(text += event.delta.text)
      })
    }
    child.stdin.on("error", () => {})
    child.stdin.end(prompt)
  })
}

export async function preflightClaude(signal) {
  const status = await invoke(["auth", "status", "--json"], homedir(), signal).catch(() => null)
  signal?.throwIfAborted()
  checkClaude(process.env, status)
}

export async function runClaude({ prompt, directory, signal, onText }) {
  if (!directory || !isAbsolute(directory) || typeof prompt !== "string" || !prompt.trim())
    throw Error("Claude Code needs a staged directory and a task.")
  await preflightClaude(signal)
  const response = await invoke(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--no-session-persistence",
    "--model", routes.claude.id, "--effort", "medium", "--max-turns", "12",
    "--tools", "Read,Grep,Glob"], directory, signal, prompt, onText).catch(() => null)
  signal?.throwIfAborted()
  // CLI auth and quota errors can have subtype "success" with is_error true.
  if (response?.type !== "result" || response.subtype !== "success" || response.is_error !== false ||
      response.permission_denials?.length || typeof response.result !== "string" || !response.result.trim())
    throw Error("Claude Code did not complete its read-only task. No retry or fallback attempted.")
  return response.result.trim()
}
