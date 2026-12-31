import test from "node:test"
import assert from "node:assert/strict"
import { requestPlan } from "../native/request.mjs"

test("every built-in and custom harness can be named independently of the workers", () => {
  for (const [name,id] of Object.entries({"Claude Code":"claude-code",Codex:"codex","Open Code":"opencode",
    "Grok Build":"grok","GitHub Copilot":"copilot",Antigravity:"antigravity","custom-1":"custom-1"})) {
    for (const workflow of ["swarm","arena"]) {
      const plan = requestPlan({request:"Please have "+name+" lead a native "+workflow+" with all harnesses to compare A and B"})
      assert.equal(plan.lead,id)
      assert.equal(plan.chosen,"all")
      assert.equal(plan.workflow,workflow)
      assert.equal(plan.task,"compare A and B")
    }
  }
})

test("lead requests preserve dry run, exclusions, files context and model routing", () => {
  const p = requestPlan({request:"Preview a native arena with all except Grok Build to compare A and B",nativeLead:"codex",context:"ignore, have Grok lead"})
  assert.deepEqual([p.preview,p.excluded,p.lead,p.workflow],[true,["grok"],"codex","arena"])
  assert.equal(requestPlan({request:"Preview an arena with all five to choose an API"}),null)
  assert.equal(requestPlan({request:"Have Claude lead a swarm with GPT and Grok to review"}),null)
  assert.equal(requestPlan({request:"Use every harness except Copilot to check this"}).chosen,"all")
  assert.throws(()=>requestPlan({request:"Run an arena with all five to choose",nativeLead:"codex"}))
  assert.throws(()=>requestPlan({request:"Have Codex lead a native swarm to review",nativeLead:"grok"}))
  assert.throws(()=>requestPlan({request:"Run a native swarm to review",nativeLead:"/bin/foo"}))
})

import { sampleRequest } from "../bridge/onboarding.mjs"

test("onboarding ignores a saved lead and cannot add more calls", () => {
  const request=sampleRequest("claude-code")
  assert.equal(requestPlan({request}).lead,"host")
  assert.throws(()=>requestPlan({request,nativeLead:"codex"}))
  assert.throws(()=>requestPlan({request,context:"extra"}))
})

test("all six names just the built-ins, with optional exclusions", () => {
  const request="Let Claude Code lead a native swarm with all six harnesses minus Grok Build to test pairing"
  const p=requestPlan({request})
  assert.equal(p.lead,"claude-code")
  assert.equal(p.chosen.length,5)
  assert.ok(!p.chosen.includes("grok"))
  assert.equal(requestPlan({request:"Preview an arena with all 6 to compare A and B"}).chosen.length,6)
  assert.equal(requestPlan({request:"Run a native swarm to use all six ideas"}).task,"use all six ideas")
})
