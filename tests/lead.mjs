import assert from "node:assert/strict"
import plugin from "../plugins/lead.js"

const changes = []
let command
let auth = { type: "credential", method: "oauth" }
const model = { enabled: true, id: "gemini-4-neon", providerID: "google-ai-plan", variants: [{ id: "medium" }, { id: "high" }] }
await plugin.setup({
  command: { transform: register => register({ add: cmd => { command = cmd } }) },
  integration: { connection: { active: async () => auth } },
  model: { list: async () => ({ data: [model] }) },
  session: { switchModel: async change => changes.push(change) },
})
assert.equal(command.name, "lead")
const run = text => command.execute({ sessionID: "one", prompt: { text } })
await run("neon")
await run("NEON high")
assert.deepEqual(changes.map(c => c.model.variant), ["medium", "high"])
assert.equal(changes[0].sessionID, "one")
for (const bad of ["", "unknown", "gpt", "neon max", "neon high extra", "neon xhigh"]) {
  await assert.rejects(run(bad))
}
model.enabled = false
await assert.rejects(run("neon"))
model.enabled = true
for (auth of [undefined, { type: "env" }, { type: "credential", method: "key" }]) {
  await assert.rejects(run("neon"))
}
assert.equal(changes.length, 2)
console.log("Lead checks passed.")
