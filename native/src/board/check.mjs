// Runs only from the Rust test with a fresh HOME, stub Tailscale and no runner.
import assert from "node:assert/strict"
import { openStore, invite } from "../../../board/store.mjs"

const origin = process.argv[2]
const phone = "https://test.example.ts.net:8443"
const proxy = {"x-forwarded-host":"test.example.ts.net:8443","x-forwarded-proto":"https","tailscale-user-login":"test@example.test"}
async function request(path,status,{code,body,cookie,remote,headers}={}) {
  if (code) body = {code,label:"Test device"}
  const reply = await fetch(origin+path,{
    method:body?"POST":"GET",body:JSON.stringify(body),signal:AbortSignal.timeout(5000),
    headers:{"x-orchestrino":"board",...(remote && proxy),...(cookie && {cookie}),
      ...(body && {origin:remote ? phone : origin, "content-type":"application/json"}), ...headers}
  })
  assert.equal(reply.status,status,path)
  const set = reply.headers.get("set-cookie")
  if (set) {
    assert.match(set,/HttpOnly; SameSite=Strict/)
    if (remote) assert.match(set,/; Secure/)
    return set.split(";")[0]
  }
  return reply.json()
}

assert.match(await (await fetch(origin+"/",{signal:AbortSignal.timeout(5000)})).text(),/Orchestrino/)
await request("/state",401)
const db = openStore()
const {code} = invite(db,origin)
db.close()
const cookie = await request("/pair",200,{code})
await request("/pair",403,{code})
await request("/state",403,{cookie,headers:{"x-forwarded-host":"wrong"}})
await request("/invite",403,{body:{},cookie,headers:{origin:phone}})
const invitation = await request("/invite",200,{body:{},cookie})
const device = await request("/pair",200,{code:invitation.code,remote:true})
const mobile = {remote:true,cookie:device}
await request("/state",403,{...mobile,headers:{"tailscale-user-login":"other@example.test"}})
await request("/state",401,{remote:true,cookie})
const state = await request("/state",200,mobile)
assert.ok(!state.host && !state.runner && !state.devices.length)
const wait = request("/state",200,{...mobile,headers:{"x-orchestrino-since":state.revision}})
await request("/cards",200,{cookie,body:{title:"Test board",lane:0,flow:"swarm"}})
assert.equal((await wait).cards[0].title,"Test board")
await request("/logout",200,{...mobile,body:{}})
await request("/state",401,mobile)
