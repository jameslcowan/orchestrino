# Routing core

Plain JavaScript modules with no dependencies. Run `node --test tests/core.mjs` from the repository root.

```js
import { intent } from "./core/intent.mjs"
import { classify, choose } from "./core/routing.mjs"

const leads = ["atlas", "luna"]
const request = intent("Run a swarm to fix login", name => leads.includes(name))
const task = classify(request.task, undefined, request.workflow)
const result = choose(task, leads, {}, { code: ["luna", "atlas"] })
// { name: "luna", reason: "task" }
```

An adapter supplies the host's eligible leads, ratings and priorities. It checks explicit choices against that list before switching, honors the host's permissions and submits each task once. If `intent` returns `undefined`, preserve the original prompt. If `choose` returns `undefined`, no eligible lead is available.

The [OpenCode adapter](../plugins/lead.js) owns account checks, lead selection, history, worker permissions and execution. Other hosts need their own adapter.
