// A short-lived, private stdin/stdout shim. Rust owns the roster, deadlines,
// parallelism and journal. Reuse the exact same account guards as the CLI.
import { handle } from "../bridge/index.mjs"
import { harnesses } from "../bridge/harnesses.mjs"
import { excerpts } from "../bridge/native.mjs"
import { requestPlan } from "./request.mjs"
import { readFileSync } from "node:fs"

const send = event => process.stdout.write(JSON.stringify(event) + "\n")
const controller = new AbortController()
for (const name of ["SIGTERM","SIGINT"]) process.once(name, () => controller.abort())
const signal = controller.signal
async function dispatch({ action, name, args, directory, id, prompt, files }) {
  if (action === "route") {
    const inventory = name === "orchestrino_status" && args.native && !args.walkthrough
    const plan = inventory ? {chosen:"all",excluded:[]} : name === "orchestrino_run" && requestPlan(args)
    if (!plan) return { reply:await handle(name,args,signal) }
    const registry = [...harnesses().values()].map(({id,name,role}) => ({id,name,role}))
    // An older host expects route to write files immediately. Fail closed on a mixed install.
    if (directory && args.files?.length) throw Error("Update the native host and reopen your MCP client before sending excerpts.")
    return { plan, registry, inventory, bytes:excerpts(args.files ?? []).bytes }
  }
  if (action === "stage") return excerpts(files).stage(directory)
  if (action === "usage") {
    const { snapshot } = await import("../plugins/neon-requests/usage.mjs")
    return await snapshot()
  }
  const worker = harnesses().get(id)
  if (!worker) throw Error("Harness unavailable.")
  if (action === "release") { await worker.release?.(directory); return true }
  if (action === "check") {
    try { await worker.check(signal,directory); return true }
    catch (error) { return { blocked:error.message } }
  }
  if (action !== "run") throw Error("Unknown adapter operation.")
  // The launcher checks the entire roster before dispatch. Recheck adapters
  // without their own run-time guard before each additional phase.
  if (!["claude-code","codex","copilot","antigravity","grok"].includes(id))
    await worker.check(signal,directory)
  let last = 0
  const onText = text => {
    if (typeof text === "string" && text.trim() && Date.now() - last >= 1500) {
      send({ draft:text.slice(0,32768) })
      last = Date.now()
    }
  }
  return await worker.run({directory,prompt,files,signal,onText})
}

try {
  const value = await dispatch(JSON.parse(readFileSync(0,"utf8")))
  send({ value })
} catch (error) {
  send({ error:error.code || error instanceof SyntaxError ? "Adapter failed. Check the client installation." : error.message })
}
