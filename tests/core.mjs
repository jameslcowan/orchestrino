import test from "node:test"
import assert from "node:assert/strict"
import { intent } from "../core/intent.mjs"
import { choose, classify } from "../core/routing.mjs"

test("portable host supplies its own aliases and priorities without OpenCode", () => {
  const live = ["mercury", "venus"]
  const request = intent("Have Venus lead a swarm to fix the login form.", name => live.includes(name))
  assert.deepEqual(request, { lead: "venus", workflow: "swarm", task: "fix the login form." })
  const task = classify(request.task, undefined, request.workflow)
  assert.deepEqual(task, { category: "code", variant: "xhigh" })
  const order = { code: ["mercury", "venus"] }
  assert.equal(choose(task, live, {}, order).name, "mercury")
  assert.deepEqual(choose(task, ["venus"], {}, order), { name: "venus", reason: "availability" })
  assert.deepEqual(choose(task, live, { venus: 1 }, order), { name: "venus", reason: "feedback" })
  assert.equal(choose(task, [], {}, order), undefined)
  assert.equal(intent("Switch to Mars.", name => live.includes(name)), undefined)
})

test("lead requests, follow-ups and workflows carry across hosts", () => {
  assert.deepEqual(intent("Switch to GitHub Co-Pilot."), { lead: "copilot" })
  assert.deepEqual(intent("Have Copilot lead an arena on UX."), { lead: "copilot", workflow: "arena", task: "UX." })
  const task = classify("Continue.", { category: "design", name: "custom", variant: "high" })
  assert.deepEqual(choose(task, ["claude", "custom"]), { name: "custom", reason: "follow-up" })
  assert.equal(classify("Database schema", undefined, "arena").category, "plan")
})
