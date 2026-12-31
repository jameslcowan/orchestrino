import test from "node:test"
import assert from "node:assert/strict"
import { view } from "../plugins/neon-requests/intent.js"
import { firstReview } from "../plugins/neon-requests/menu.js"

test("OpenCode recognizes the walkthrough only in direct requests and waits for approval",async()=>{
  assert.equal(view("Walk me through Orchestrino setup."),"neon.setup")
  assert.equal(view("How do I set up Orchestrino?"),undefined)
  assert.equal(view("Fix Walk me through Orchestrino setup."),undefined)
  for (const answer of [false,undefined,true]) {
    const calls=[], notices=[]
    const request="Run a native swarm with Grok Build to review the sample"
    await firstReview({confirm:async()=>answer,alert:async x=>notices.push(x)},async args=>{
      calls.push(args)
      return args[0]==="setup"?JSON.stringify({message:"Check",request,worker:"Grok Build"}):"Sample reply"
    })
    assert.deepEqual(calls,answer?[["setup","--json"],["run",request]]:[["setup","--json"]])
    if(answer)assert.match(notices[0].message,/Sample reply/)
  }
})
