import test from "node:test"
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, rmSync, existsSync, writeFileSync, symlinkSync, renameSync, chmodSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { request } from "node:http"
import { once } from "node:events"
import { setImmediate } from "node:timers/promises"
import { DatabaseSync } from "node:sqlite"
import { randomUUID } from "node:crypto"
import { board, overview, recent } from "../board/server.mjs"
import { initialize, invite, openStore, cards, result, mutate } from "../board/store.mjs"
import { runner } from "../board/runner.mjs"
import { columns } from "../board/lanes.js"

const task = { title:"Test this with all five minus GPT", brief:"Have Grok lead a swarm", flow:"swarm", lead:"neon", workers:["gpt","neon"], lane:0 }
const remote = { origin:"https://test.private.ts.net:8443", login:"owner@example.test" }
const proxy = { host:new URL(remote.origin).host, "x-forwarded-host":new URL(remote.origin).host,
  "x-forwarded-proto":"https", "tailscale-user-login":remote.login }

async function fixture(t, options = {}, start = board) {
  const db = initialize(new DatabaseSync(":memory:"))
  const launches = [], sent = []
  let reads = 0
  const server = start({ db, remote, runDir:join(tmpdir(),randomUUID()), enabled:true, check:async () => new Map(),
    read:async () => ({checked:Date.now(),reads:++reads}), push:{send:async id => sent.push(id)},
    ask:async (name,prompt) => {launches.push(name); return "answer from " + name}, ...options })
  server.listen(0, "127.0.0.1")
  await once(server,"listening")
  const port = server.address().port
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close() })
  const origin = "http://127.0.0.1:" + port
  function client(phone = false) {
    const base = phone ? remote.origin : origin
    let cookie
    return async (path,body,extra={}) => {
      const headers = { "x-orchestrino":"board", ...(phone && proxy), ...(cookie && {cookie}),
        ...(body && {origin:base,"content-type":"application/json"}), ...extra }
      return new Promise((resolve,reject) => {
        const req = request({ method:body?"POST":"GET",hostname:"127.0.0.1",port,path,headers }, res => {
          const set = res.headers["set-cookie"]?.[0]
          if (set) cookie = set.split(";")[0]
          let text = ""
          res.on("data",chunk => { text += chunk })
          res.on("end",() => resolve({ status:res.statusCode, set, text, json:res.headers["content-type"] === "application/json" ? JSON.parse(text):null }))
        })
        req.on("error",reject)
        req.end(body && JSON.stringify(body))
      })
    }
  }
  const host = client()
  const {code} = invite(db,origin)
  const paired = await host("/pair",{label:"Desktop",code})
  assert.match(paired.set,/HttpOnly; SameSite=Strict/)
  return { host, client, launches, sent, db, origin }
}

test("a clean checkout needs no npm install for board access, private links and paired edits", async t => {
  const dir = mkdtempSync(join(tmpdir(), "orch clean board "))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  for (const name of ["board","core","bridge","plugins"]) {
    cpSync(new URL("../"+name, import.meta.url),join(dir,name), {
      recursive:true, filter:path => !path.endsWith("node_modules")
    })
  }
  const minimal = await import(pathToFileURL(join(dir,"board/server.mjs")))
  const {host,client} = await fixture(t,{push:undefined,enabled:false},minimal.board)
  const phone=client(true)
  const invite=(await host("/invite",{})).json
  assert.ok(invite.url.endsWith("#pair="+invite.code))
  assert.equal(invite.qr,undefined)
  assert.equal((await phone("/pair",{label:"Phone",code:invite.code})).status,200)
  assert.equal((await phone("/push")).json.publicKey,null)
  assert.equal((await phone("/push",{})).status,400)
  assert.equal((await phone("/cards",task)).status,200)
  assert.equal((await host("/state")).json.cards[0].title,task.title)
  assert.equal((await phone("/preview",{})).status,403)
})

test("a cold quota read fills only verified gaps after account discovery, without another launch", async () => {
  const calls = []
  const row = left => [{left,period:"weekly",reset:Date.now()+900000}]
  const options = {
    usage:async () => ({gpt:row(43),claude:row(74),grok:row(92),neon:[],copilot:[]}),
    activity:async () => [],
    verify:async () => { await setImmediate(); calls.push("verified"); return new Map([["copilot","Sign in"]]) },
    limits:async () => { calls.push("limits"); return {neon:row(87),grok:row(99),copilot:row(66)} }
  }
  const { subscriptions } = await overview(options)
  const left = id => subscriptions.find(s => s.name === id).windows[0]?.left
  assert.equal(left("neon"),87)
  assert.equal(left("grok"),92)
  assert.equal(left("copilot"),undefined)
  assert.equal(left("gpt"),43)
  await overview({...options, verify:async () => null})
  assert.deepEqual(calls,["verified","limits"])
})

test("reviews stay out of Done and native reports retain their own stable keys", () => {
  const cards = [{ id:"a", lane:0 }, { id:"b", lane:1, run:{ state:"review" }, updated:5 }, { id:"c", lane:2, updated:7 }]
  const native = ["running","partial","failed","interrupted","completed"].map((status,i) => ({
    id:"abcde"[i], status, updatedAt:i, workers:[{status}]
  }))
  const keys = () => columns({cards,native}).map(list => list.map(item => item.key))
  assert.deepEqual(keys(),[["a"],["native-a"],["b","native-d","native-c","native-b"],["c","native-e"]])
  native[0].status = native[0].workers[0].status = "completed"
  native[0].updatedAt = 9
  native[4].workers[0].partial = true
  cards[1].lane = 2
  cards[1].run.state = "approved"
  assert.deepEqual(keys(),[["a"],[],["native-e","native-d","native-c","native-b"],["native-a","c","b"]])
  assert.deepEqual(columns({cards,native:null}).map(list => list.length),[1,0,0,2])
})

test("the board authenticates reads, validates the exact origin and refuses untrusted proxies", async t => {
  const {host,client} = await fixture(t)
  const guest = client()
  for (const path of ["/","/manifest.webmanifest","/sw.js","/icon-192.png","/board.js","/lanes.js","/theme.js"])
    assert.equal((await guest(path)).status,200)
  for (const path of ["/state","/overview","/push","/runs/"+randomUUID(),"/native/"+randomUUID()])
    assert.equal((await guest(path)).status,401)
  for (const path of ["/../bridge/guard.mjs","/board.sqlite","/.git/config","/run"])
    assert.equal((await host(path)).status,404)
  for (const headers of [{host:"wrong.test"},{origin:"null"},{"sec-fetch-site":"cross-site"},
    {"x-forwarded-host":"example.org"},{"x-orchestrino":""},{"tailscale-user-login":remote.login}])
    assert.equal((await host("/overview",null,headers)).status,403)
  assert.equal((await host("/cards",task,{origin:remote.origin})).status,403)
  assert.equal((await host("/cards",task,{"content-type":"text/plain"})).status,415)
  assert.equal((await client(true)("/state",null,{"tailscale-user-login":"other@example.test"})).status,403)
  assert.equal((await host("/overview")).json.reads,1)
  assert.equal((await host("/overview")).json.reads,1)
})

test("a waiting phone sees edits and new native reports, and loses access on revocation", {timeout:6500}, async t => {
  const runDir = mkdtempSync(join(tmpdir(), "orchestrino-changes-"))
  t.after(() => rmSync(runDir,{recursive:true,force:true}))
  const { host, client } = await fixture(t,{runDir})
  const phone = client(true)
  await phone("/pair",{label:"Phone",code:(await host("/invite",{})).json.code})
  const wait = async change => {
    const {revision} = (await phone("/state")).json
    assert.ok(revision)
    const read = phone("/state",null,{"x-orchestrino-since":revision})
    await new Promise(resolve => setTimeout(resolve,65))
    await change()
    return read
  }
  const edit = await wait(() => host("/cards",task))
  assert.equal(edit.json.cards[0].title,task.title)
  const id = randomUUID()
  const report = await wait(() => writeFileSync(join(runDir,id+".json"),JSON.stringify({
    id,createdAt:1,updatedAt:2,status:"completed",workers:[{name:"Worker",text:"PRIVATE"}]
  }),{mode:0o600}))
  assert.equal(report.json.native[0].id,id)
  assert.doesNotMatch(report.text,/PRIVATE/)
  const device = (await host("/state")).json.devices.find(d=>!d.current)
  const revoked = await wait(() => host("/revoke",{id:device.id}))
  assert.equal(revoked.status,401)
  assert.doesNotMatch(revoked.text,/cards|native/)
})

test("native worker reports survive reloads and timeouts, with output only on authenticated detail reads", async t => {
  const runDir = mkdtempSync(join(tmpdir(), "orchestrino-runs-"))
  t.after(() => rmSync(runDir,{recursive:true,force:true}))
  const { host, client } = await fixture(t,{runDir, enabled:false})
  const phone = client(true)
  await phone("/pair",{label:"Phone",code:(await host("/invite",{})).json.code})
  const id = randomUUID(), path = "/native/" + id
  const run = {id,createdAt:1,updatedAt:2,status:"running",title:"Check this diff",deadlineAt:Date.now()+20000,
    workflow:"arena",context:"PRIVATE",workers:[
      {name:"Worker",status:"completed",text:"complete text",input:"PRIVATE"},
      {name:"Second",phase:"synthesize",status:"running",text:"draft text",partial:true},
    ]}
  const file = join(runDir,id+".json")
  const save = () => {
    writeFileSync(file+".tmp",JSON.stringify(run),{mode:0o600})
    renameSync(file+".tmp",file)
  }
  save()
  const listing = await phone("/state")
  assert.equal(listing.json.native[0].status,"running")
  assert.equal(listing.json.native[0].workflow,"arena")
  assert.equal(listing.json.native[0].workers[1].phase,"synthesize")
  assert.doesNotMatch(listing.text,/PRIVATE|complete text|draft text/)
  assert.equal((await client(true)(path)).status,401)
  assert.equal((await phone(path,null,{"sec-fetch-site":"cross-site"})).status,403)
  const detail = await phone(path)
  assert.doesNotMatch(detail.text,/PRIVATE/)
  assert.equal(detail.json.workers[0].text,"complete text")
  run.deadlineAt = 100
  save()
  const recovered = await fixture(t,{runDir})
  const report = (await recovered.host(path)).json
  assert.equal(report.status,"interrupted")
  assert.equal(report.workers[0].status,"completed")
  assert.equal(report.workers[1].status,"interrupted")
  assert.equal(report.workers[1].text,"draft text")
  assert.equal(report.workers[1].partial,true)
  assert.equal((await host("/state")).json.native[0].status,"interrupted")
  assert.equal((await phone(path,{})).status,404)
})

test("native archive ignores unsafe files and malformed snapshots", async t => {
  const runDir = mkdtempSync(join(tmpdir(), "orchestrino-runs-"))
  t.after(() => rmSync(runDir,{recursive:true,force:true}))
  const {host} = await fixture(t,{runDir})
  const [bad,link,wide,large] = Array.from({length:4},()=>randomUUID())
  const file = id => join(runDir,id+".json")
  const payload = id => JSON.stringify({id,status:"completed",createdAt:1,updatedAt:1,workers:[{text:"PRIVATE"}]})
  writeFileSync(file(bad),"{invalid",{mode:0o600})
  writeFileSync(file(wide),payload(wide))
  chmodSync(file(wide),0o644)
  writeFileSync(file(large),payload(large)+" ".repeat(2**21),{mode:0o600})
  writeFileSync(join(runDir,"link-target"),payload(link),{mode:0o600})
  symlinkSync(join(runDir,"link-target"),file(link))
  assert.deepEqual((await host("/state")).json.native,[])
  for (const name of [bad,link,wide,large,"../"+link])
    assert.equal((await host("/native/"+name)).status,404)
})

test("invitations are host-only, scoped to the intended origin, expiring, single-use and revocable", async t => {
  const {host,client,db,origin} = await fixture(t)
  const phone = client(true), other = client(true)
  const {code,qr,url} = (await host("/invite",{})).json
  assert.equal(url,remote.origin+"/#pair="+code)
  assert.match(qr,/^data:image\/gif/)
  const body = { label:"Phone",code }
  assert.equal((await client()("/pair",body)).status,403)
  const pair = await Promise.all([phone("/pair",body),other("/pair",body)])
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,403])
  assert.match(pair.find(r=>r.set).set,/__Host-orchestrino=.*Secure/)
  const paired = pair[0].set ? phone : other
  assert.equal((await paired("/invite",{})).status,404)
  assert.equal((await paired("/state")).json.host,false)
  const id = (await host("/state")).json.devices.find(d=>!d.current).id
  assert.equal((await host("/revoke",{id})).status,200)
  assert.equal((await paired("/state")).status,401)
  const expired = invite(db,origin)
  db.exec("UPDATE invites SET expires=0")
  assert.equal((await client()("/pair",{label:"New",code:expired.code})).status,403)
})

test("sync preserves browser cards and stale edits never overwrite newer revisions", async t => {
  const {host} = await fixture(t)
  const legacy = { ...task, id:randomUUID(),workers:"all" }
  assert.equal((await host("/import",{cards:[legacy]})).json.imported,1)
  const card = (await host("/state")).json.cards[0]
  assert.equal(card.workers.length,5)
  assert.equal((await host("/cards",{...card,title:"New"})).status,200)
  assert.equal((await host("/cards",card)).status,409)
  assert.equal((await host("/delete",card)).status,409)
  assert.equal((await host("/import",{cards:[legacy]})).json.imported,0)
  assert.equal((await host("/state")).json.cards[0].title,"New")
  for (const invalid of [{lead:"api"},{workers:["gpt","gpt"]},{flow:"shell"},{lane:5},{brief:"x".repeat(6001)}])
    assert.equal((await host("/cards",{...task,...invalid})).status,400)
})

test("one launch per confirmation, explicit workers win over task prose, single decision and history", async t => {
  const {host,client,launches,sent} = await fixture(t)
  const phone = client(true)
  await phone("/pair",{label:"Mobile",code:(await host("/invite",{})).json.code})
  const ref = { ...(await host("/cards",task)).json,version:1 }
  const route = (await phone("/preview",ref)).json
  assert.deepEqual(route.workers,task.workers)
  assert.equal(route.lead,"neon")
  const body = { ...ref,ticket:route.ticket }
  assert.equal((await host("/launch",body)).status,409)
  const attempts = await Promise.all([phone("/launch",body),phone("/launch",body)])
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409])
  const {id} = attempts.find(r=>r.status===200).json
  await setImmediate()
  assert.deepEqual(launches,["gpt","neon","neon"])
  assert.deepEqual(sent,[id])
  const card = (await host("/state")).json.cards[0]
  assert.equal(card.run.state,"review")
  assert.equal(card.run.leadState,"done")
  assert.equal(card.run.result,undefined)
  assert.equal((await host("/delete",card)).status,409)
  assert.match((await phone("/runs/"+id)).json.result,/answer from neon/)
  assert.equal((await phone("/review",{id,decision:"approved"})).status,200)
  assert.equal((await host("/review",{id,decision:"rejected"})).status,409)
  const done = (await host("/state")).json.cards[0]
  assert.equal(done.lane,2)
  assert.equal((await host("/cards",{...done,title:"Next revision"})).status,200)
  assert.equal((await host("/state")).json.cards[0].run,null)
  assert.equal((await host("/history?card="+card.id)).json.runs[0].state,"approved")
  assert.equal((await host("/runs/"+id)).json.title,task.title)
})

test("opt-in execution, blocked preflight and cancellation never retry, launch a lead or send an alert", async t => {
  const disabled = await fixture(t,{enabled:false})
  assert.equal((await disabled.host("/preview",{})).status,403)
  const guarded = await fixture(t,{check:async () => new Map([["gpt","Sign in again."]])})
  const start = async host => {
    const ref = { ...(await host("/cards",task)).json,version:1 }
    const { ticket } = (await host("/preview",ref)).json
    return (await host("/launch",{...ref,ticket})).json.id
  }
  const blocked = await start(guarded.host)
  assert.match(result(guarded.db,blocked).error,/Sign in again/)
  assert.deepEqual(guarded.launches,[])
  const calls = []
  const live = await fixture(t,{ask:(name,_,signal) => new Promise((res,rej)=>{
    calls.push(name); signal.addEventListener("abort",()=>rej(Error("aborted")),{once:true})
  })})
  const id = await start(live.host)
  assert.equal((await live.host("/runs/"+id)).json.state,"running")
  await live.host("/cancel",{id})
  await setImmediate()
  assert.equal(result(live.db,id).state,"interrupted")
  assert.deepEqual(calls,task.workers)
  assert.deepEqual(live.sent,[])
})

test("crash recovery preserves cards, interrupts open jobs and expires old approvals without dispatch", async t => {
  const dir = mkdtempSync(join(tmpdir(),"orchestrino-db-"))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let db = openStore(dir)
  const options = { enabled:true,check:async()=>new Map(),ask:async()=>"proposal" }
  const engine = runner(db,options)
  const ref = {...mutate(db,"/cards",task),version:1}
  const {id} = engine.launch({...ref,...engine.preview(ref,"device")},"device")
  await setImmediate()
  assert.equal(result(db,id).state,"review")
  db.exec("UPDATE runs SET reviewExpires=0")
  assert.throws(()=>engine.review({id,decision:"approved"},"device"),/changed/)
  engine.expire()
  assert.equal(cards(db)[0].lane,0)
  db.exec("UPDATE runs SET state='running',result=NULL")
  db.close()
  db = openStore(dir)
  runner(db).recover()
  assert.equal(cards(db)[0].run.state,"interrupted")
  db.close()
})
test("recent uses only session metadata, filters roles and handles missing history without creating it", async t => {
  const dir = mkdtempSync(join(tmpdir(), "orchestrino-board-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "test.db")
  assert.equal(await recent(file), null)
  assert.equal(existsSync(file), false)
  if (!process.getBuiltinModule("node:sqlite")) return t.skip("Requires node:sqlite")
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE session_v2 (agent, model, time_busy, time_idle, idle_outcome,
    tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, title);
    INSERT INTO session_v2 VALUES
      ('orchestrino-worker','{"providerID":"openai","private":"SECRET"}',100,110,'succeeded',2,3,2,1,0,'SECRET'),
      ('neon-panel','{"providerID":"SECRET"}',200,NULL,'SECRET',0,0,0,0,0,'SECRET'),
      ('build','{}',500,510,'failed',1,2,3,4,5,'SECRET');`)
  db.close()
  assert.deepEqual(await recent(file), [
    { role: "Panel", name: "other", tokens: 0, state: "running", start: 200 },
    { role: "Bridge", name: "gpt", tokens: 8, state: "succeeded", start: 100 },
  ])
})
