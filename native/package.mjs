// Run after cargo build --release --locked. Archive tracked files only.
import { execFileSync as exec } from "node:child_process"
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import assert from "node:assert/strict"

const repo = join(import.meta.dirname, "..")
const target = join(repo, "native", "target")
const name = `orchestrino-${process.platform}-${process.arch}`
const bin = process.platform === "win32" ? "orchestrino.exe" : "orchestrino"
const tmp = mkdtempSync(join(tmpdir(), "orchestrino package "))
const stage = join(tmp, name)
const options = { cwd:tmp, maxBuffer:32 * 1024 * 1024 }
try {
  const files = ["board", "bridge", "core", "docs/assets", "plugins/neon-requests", "usage.mjs", "LICENSE",
    "native/adapter.mjs", "native/request.mjs", "native/board-adapter.mjs", "native/README.md"]
  mkdirSync(stage)
  const input = exec("git", ["archive", "--format=tar", "HEAD", "--", ...files], { ...options, cwd:repo })
  exec("tar", ["-xf", "-"], { cwd:stage, input })
  copyFileSync(join(target, "release", bin), join(stage, bin))
  chmodSync(join(stage, bin), 0o755)
  const archive = exec("tar", ["-czf", "-", name], options)

  // Smoke test the actual archive from an unrelated working directory.
  const check = join(tmp, "check")
  mkdirSync(check)
  exec("tar", ["-xzf", "-"], { cwd:check, input:archive })
  const executable = join(check, name, bin)
  assert.match(exec(executable, ["--help"], options).toString(), /orchestrino/i)
  const init = { jsonrpc:"2.0", method:"initialize", id:1, params:{ protocolVersion:"2025-11-25" } }
  const hello = exec(executable, ["mcp"], { ...options, timeout:10000, input:JSON.stringify(init)+"\n" })
  assert.equal(JSON.parse(hello).result.serverInfo.name, "orchestrino")
  exec(process.execPath, ["--input-type=module", "-e", 'import "./board/server.mjs"; import "./native/request.mjs"'], { cwd:join(check, name) })
  const file = join(target, name+".tar.gz")
  writeFileSync(file, archive)
  console.log(file)
} finally {
  rmSync(tmp, { recursive:true, force:true })
}
