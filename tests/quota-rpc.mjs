import assert from "node:assert/strict"
import test from "node:test"
import { registerQuotas } from "../core/quota-rpc.mjs"
import { grokQuota } from "../core/quota-grok.mjs"
import { view } from "../plugins/neon-requests/intent.js"

test("usage dictation opens allowance and resets, stats remain a separate command", () => {
  for (const phrase of ["Show my usage", "Check my quotas", "Open usage and resets."])
    assert.equal(view(phrase), "neon.limits")
  assert.equal(view("Show my stats"), "stats.open")
  assert.equal(view("Show me OpenCode limits"), "usage.show")
  assert.equal(view("Check my usage widget for bugs"), undefined)
})

test("Grok uses the shared usage period, not the billing period or prepaid balance", async () => {
  const start = "2099-02-21T10:00:00Z", end = "2099-02-28T10:00:00Z"
  const read = config => grokQuota({token: async () => "mock", request: async () =>
    Response.json({ config: { billingPeriodEnd: start, prepaidBalance: 99, ...config } }) })
  const currentPeriod = { type: "USAGE_PERIOD_TYPE_WEEKLY", start, end }
  const rows = await read({ currentPeriod, creditUsagePercent: 3.8, isUnifiedBillingUser: true })
  assert.deepEqual(rows,[{period:"weekly",left:96.2,reset:Date.parse(end),source:"Grok Build",detail:"Shared across Grok products"}])
  for (const n of [null, undefined, -1, 101, "7"])
    assert.equal((await read({currentPeriod,creditUsagePercent:n}))[0].left,null)
  assert.equal((await read({currentPeriod,creditUsagePercent:100}))[0].left,0)
  assert.equal((await read({currentPeriod,creditUsagePercent:0}))[0].left,100)
  assert.deepEqual(await read({creditUsagePercent:22}),[])
})

async function register(connection) {
  let handler
  await registerQuotas({integration:{connection},rpc:{register:async(definition,handlers)=>{
    assert.equal(definition.id, "orchestrino.bridge.limits")
    assert.equal(definition.methods.read.input.additionalProperties, false)
    handler=handlers.read
  }}}, "bridge")
  return handler
}

test("the limits method resolves active OAuth logins and discloses only summaries", async t => {
  const secret = "never-display"
  const resolved = []
  const read = await register({
    active: async id => ({type:"credential",method:"oauth",id}),
    resolve: async ({id}) => {
      resolved.push(id)
      return {type:"oauth",methodID:id==="google-ai-plan"?"google":"device",access:secret,
        expires:id==="github-copilot"?0:Date.now()+50000}
    },
  })
  const urls=[]
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    urls.push(url)
    assert.equal(opts.method,"GET")
    assert.equal(opts.redirect,"error")
    assert.equal(opts.headers.Authorization,"Bearer "+secret)
    if (url.includes("googleapis")) return Response.json({remainingPercentage:93,account:secret})
    if (url.includes("github.com")) return Response.json({quota_snapshots:{premium_interactions:{percent_remaining:10}},name:secret})
    return Response.json({config:{creditUsagePercent:72,currentPeriod:{type:"USAGE_PERIOD_TYPE_MONTHLY"},private:secret}})
  })
  const response=await read({provider:"attacker",host:"https://invalid.example"})
  assert.deepEqual(resolved.sort(),["github-copilot","google-ai-plan","xai"])
  assert.deepEqual(urls.sort(),["https://api.github.com/copilot_internal/user","https://cli-chat-proxy.grok.com/v1/billing?format=credits","https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota"])
  assert.equal(response.neon[0].left,93)
  assert.equal(response.grok[0].left,28)
  assert.equal(response.copilot[0].left,10)
  assert.ok(!JSON.stringify(response).includes(secret))
})

test("unknown logins, API credentials, expired grants and Enterprise never leave OpenCode", async t => {
  const fetch=t.mock.method(globalThis,"fetch",async()=>{throw Error("unexpected")})
  const empty={neon:[],grok:[],copilot:[]}
  const read=await register({
    active: async id=>({type:"credential",method:"oauth",id}),
    resolve: async ({id})=>({type:"oauth",access:"secret",methodID:id==="google-ai-plan"?"google":"device",
      expires:id==="xai"?0:Date.now()-1,metadata:{enterpriseUrl:id==="github-copilot"?"example.com":null}})
  })
  assert.deepEqual(await read(),empty)
  const inactive=await register({active:async id=>id==="xai"?undefined:{type:"credential",method:"key"}})
  assert.deepEqual(await inactive(),empty)
  const failed=await register({active:async()=>{throw Error("login unavailable")}})
  assert.deepEqual(await failed(),empty)
  assert.equal(fetch.mock.callCount(),0)
})
