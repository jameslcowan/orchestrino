import test from "node:test"
import assert from "node:assert/strict"
import { columns } from "../board/lanes.js"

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
