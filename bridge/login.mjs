import { execFile } from "node:child_process"
import { homedir } from "node:os"

// Ask the native client which login it will use. Never read the credentials themselves.
export function claudeLogin() {
  return new Promise(resolve => {
    execFile("claude", ["auth", "status", "--json"], {
      timeout: 6500, cwd: homedir(), maxBuffer: 65536,
    }, (error, data) => {
      try { resolve(error ? null : JSON.parse(data)) } catch { resolve(null) }
    })
  })
}
