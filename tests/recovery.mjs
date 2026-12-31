import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { recoverOpenCode, runOpenCode } from "../bridge/native-opencode.mjs"
import { routes } from "../bridge/guard.mjs"

const id = "ses_staged", agent = "orchestrino-reader", model = { ...routes.neon, variant: "medium" }
const text = text => ({ type: "text", text })
const reasoning = { type: "reasoning", text: "PRIVATE" }
const tool = { type: "tool", name: "read", state: { output: "PRIVATE" } }

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "orchestrino-recovery-"))
  const env = process.env
  process.env = { HOME: directory, PATH: directory }
  t.after(() => {
    process.env = env
    rmSync(directory, { recursive: true, force: true })
  })
  writeFileSync(join(directory, "opencode"), `#!${process.execPath}
    const fs = require("node:fs"), assert = require("node:assert/strict")
    const [cmd, method, path] = process.argv.slice(2)
    assert.equal(process.cwd(), __dirname)
    if (cmd === "run") {
      fs.appendFileSync("launches", "1")
      console.log(JSON.stringify({ type: "step_start", part: { sessionID: "${id}" } }))
    } else {
      assert.deepEqual([cmd, method], ["api", "GET"])
      const data = JSON.parse(fs.readFileSync("answers"))[path]
      assert.ok(data)
      console.log(JSON.stringify({ data }))
    }
  `, { mode: 0o700 })
  const path = "/api/session/" + id
  function setup(info = {}, answer = {}, withMessages = true) {
    const data = { [path]: { id, agent, model, location: { directory }, ...info } }
    if (withMessages) data[path + "/message?type=assistant&order=desc&limit=1"] = [
      { type: "assistant", agent, model, content: [text("vis"), reasoning, text("ible")], ...answer },
    ]
    writeFileSync(join(directory, "answers"), JSON.stringify(data))
  }
  return { directory, setup }
}

test("an interrupted OpenCode run recovers visible text without retrying or claiming success", async t => {
  const { directory, setup } = fixture(t)
  setup()
  const saved = []
  await assert.rejects(runOpenCode({ directory, prompt: "offline", onText: s => saved.push(s) }), /No retry/)
  assert.equal(readFileSync(join(directory, "launches"), "utf8"), "1")
  assert.deepEqual(saved, ["visible"])
})

test("recovery rejects unrelated sessions before reading messages and never relays tool or reasoning steps", async t => {
  const { directory, setup } = fixture(t)
  const wrongRoute = [{ agent: "other" }, { model: { ...model, providerID: "other" } }, { model: { ...model, id: "other" } }]
  const reject = () => recoverOpenCode(id, directory, () => assert.fail("unexpected output"))
  await recoverOpenCode("../ses_other", directory, () => assert.fail("invalid session"))
  for (const info of [...wrongRoute, { id: "ses_other" }, { location: { directory: directory + "-other" } },
      { parentID: "ses_other" }, { fork: { sessionID: "ses_other" } }]) {
    setup(info, {}, false)
    await reject()
  }
  for (const answer of [...wrongRoute, { type: "user" }, { content: [reasoning] }, { content: [text("PRIVATE"), tool] }]) {
    setup({}, answer)
    await reject()
  }
})
