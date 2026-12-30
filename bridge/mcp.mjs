import { createInterface } from "node:readline"

const legacy = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
const modern = "2026-07-28"
const serverInfo = { name: "orchestrino", version: "0.3.0" }
const capabilities = { tools: {} }
const instructions = "When the user asks for a swarm or arena, including by voice, call orchestrino_run once. Preserve exclusions, presets and the requested lead. All five includes a separate worker for the lead. For explicit team settings use orchestrino_team. Never forward chat history, shared messages or secrets. Never retry automatically."
const tools = [
  {
    name: "orchestrino_run",
    description: "Run one dictated or typed swarm or arena. 'Run a native swarm to …' or 'Run a swarm with Claude Code and OpenCode to …' delegates directly to both CLIs. The host leads, edits and tests. Ordinary teams support Neon, GPT, Claude, Grok and Copilot. Arenas are read-only.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["request"],
      properties: {
        request: { type: "string", minLength: 1, description: "The user's current request verbatim, including routing instructions." },
        context: { type: "string", description: "Only necessary, sanitized project details in plain text." },
        files: { type: "array", maxItems: 12,
          description: "Native swarm only. Selected sanitized source excerpts for both CLIs to inspect. 128 KiB total. Never include secrets.",
          items: { type: "object", additionalProperties: false, required: ["path", "text"], properties: {
            path: { type: "string", description: "Relative display name, e.g. src/main.rs" },
            text: { type: "string", description: "Contents or excerpt, supplied inline" },
          } } },
        dryRun: { type: "boolean", description: "Preview routing without calling models." },
      },
    },
  },
  {
    name: "orchestrino_status",
    description: "Check the five subscription routes and show a fix for each blocked route without calling models.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "orchestrino_team",
    description: "List, save, delete or switch default worker teams and default lead locally. Only on a direct user request. No agents run.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["request"],
      properties: { request: { type: "string", minLength: 1, description: "The user's exact team settings command, e.g. Show my teams or Set my default swarm team to fast." } },
    },
  },
]

const object = value => value !== null && typeof value === "object" && !Array.isArray(value)
const cache = { ttlMs: 0, cacheScope: "private" }
const content = (text, isError = false) => ({ content: [{ type: "text", text }], isError })

export function serve(handle, input = process.stdin, output = process.stdout) {
  const lines = createInterface({ input, terminal: false, crlfDelay: Infinity })
  const active = new Map()
  let initialized = false
  let closed = false

  function send(id, body) {
    if (!closed && !output.destroyed && !output.writableEnded)
      output.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n")
  }
  const fail = (id, code, message, data) => send(id, { error: { code, message, data } })

  lines.on("line", async line => {
    if (closed || !line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch { return fail(null, -32700, "Parse error") }
    if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(null, -32600, "Invalid request")
    const { id, method, params = {} } = msg
    if (id === undefined) {
      if (method === "notifications/cancelled") active.get(params?.requestId)?.abort()
      return
    }
    if (!(typeof id === "string" || Number.isSafeInteger(id)) || active.has(id))
      return fail(null, -32600, "Invalid or duplicate request ID")
    if (!object(params)) return fail(id, -32602, "Expected object params")

    // Legacy clients initialize once. Modern clients send a version with every request.
    const version = params._meta?.["io.modelcontextprotocol/protocolVersion"]
    if (version !== undefined && version !== modern)
      return fail(id, -32022, "Unsupported protocol version", { supported: [modern, ...legacy], requested: version })
    if (version && !object(params._meta["io.modelcontextprotocol/clientCapabilities"]))
      return fail(id, -32602, "Missing client capabilities")
    const meta = { resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } }
    const reply = result => send(id, { result: version ? { ...meta, ...result } : result })
    if (method === "ping") return reply({})
    if (!version && method === "initialize") {
      const protocolVersion = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0]
      initialized = true
      return reply({ protocolVersion, serverInfo, capabilities, instructions })
    }
    if (method === "server/discover" && version)
      return reply({ supportedVersions: [modern, ...legacy], capabilities, instructions, ...cache })
    if (!version && !initialized) return fail(id, -32602, "Initialize or send protocol metadata first")
    if (method === "tools/list") return reply(version ? { tools, ...cache } : { tools })
    if (method !== "tools/call") return fail(id, -32601, "Method not found")

    const { name, arguments: args = {} } = params
    const tool = tools.find(item => item.name === name)
    if (!tool) return fail(id, -32602, "Unknown tool")
    const fields = tool.inputSchema.properties
    if (!object(args) || Object.keys(args).some(k => !Object.hasOwn(fields, k) ||
      (fields[k].type === "array" ? !Array.isArray(args[k]) : typeof args[k] !== fields[k].type)))
      return reply(content("Unexpected argument or invalid argument type.", true))
    if (tool.inputSchema.required && !args.request?.trim())
      return reply(content("A nonempty request is required.", true))

    const controller = new AbortController()
    active.set(id, controller)
    try {
      const text = await handle(name, args, controller.signal)
      if (!controller.signal.aborted) reply(content(text))
    } catch (error) {
      if (!controller.signal.aborted) reply(content(error?.message ?? String(error), true))
    } finally {
      active.delete(id)
    }
  })

  const stop = () => lines.close()
  lines.once("error", stop)
  output.once("close", stop)
  output.once("error", stop)
  lines.once("close", () => {
    closed = true
    output.off("close", stop)
    output.off("error", stop)
    for (const controller of active.values()) controller.abort()
    active.clear()
  })
  return stop
}
