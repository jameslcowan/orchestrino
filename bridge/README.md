# Claude Code & Codex

Use an existing OpenCode 2.6.7 installation on Linux with Node 22+, Bash and GNU coreutils. Connect subscription accounts through OpenCode's `/connect`. For Claude, sign in to Claude Code and select **Claude Agent** in OpenCode.

Run `bash bridge/install.sh` from the checkout and restart the client. It registers a local MCP server and a skill for installed clients, plus a guarded OpenCode worker. It requires no npm packages or running terminal window. The separate OpenCode lead plugin is optional.

## Native swarm

Sign into Claude Code with your Claude plan and connect Google AI Ultra in OpenCode. Tested with Claude Code 2.1.354 and OpenCode 2.6.7 on Linux. Open a new Codex session and dictate either example.

> Preview a native swarm to check the parser.

> Run a swarm with Claude Code and OpenCode to fix the parser. Claude Code, propose the patch. OpenCode, find a regression test.

“Run a native swarm to …” is the short form. Your host leads. The bridge checks both subscriptions first, then starts `claude -p` (Opus) and `opencode run` (Neon) in parallel. You get two named reports. Only the host edits and tests. This pair is fixed and independent of saved teams. Use ordinary swarms for other combinations.

The host can pass up to 12 sanitized text excerpts (128 KiB total) in `files` as `{path, text}` entries. Workers can search and read a temporary copy. No shell, writes or nested agents. The bridge deletes the copy after each run. OpenCode retains an archived session. [Google's Ultra pilot](https://opencode.ai/docs/providers/#google) permits logging and human review. Keep sensitive code out of the brief and excerpts.

## Say it or type it

Use your usual dictation shortcut. The client receives text and may ask for tool approval.

- “Preview an arena with all five to compare SQLite and Postgres.”
- “Have Claude lead a swarm with GPT and Copilot to fix the parser.”
- “Run an arena with all five to compare the two designs.”
- “Check my Orchestrino sign-ins.”

Name participants immediately after **swarm** or **arena**. **All five** means five parallel workers, followed by a fresh lead session. The lead subscription is used twice. Include “without the lead” to use the previous four-worker behavior. The default panel remains GPT, Claude and Grok unless you change it. The chat client stays in charge of edits.

Use [team settings](../ROUTING.md#teams) for permanent choices. Say “Show my teams” or run `node bridge/index.mjs team list`. Use `orchestrino_team` only for explicit settings requests, and `orchestrino_run` for a single workflow. Restart clients after upgrading the bridge to refresh tool discovery.

## What leaves your machine

Each selected provider gets the task and any relevant excerpts the host includes. The lead also receives the proposals. OpenCode retains archived sessions locally. Keep secrets out of requests. Ordinary bridge workers have no tools. Arenas are read-only. In swarms only the host can edit and test.

The bridge checks sign-in types, model IDs and provider settings before dispatch and again in OpenCode. A failed check or failed worker stops the run. Already dispatched requests can still use quota. The bridge cannot control host billing, plan limits or provider overages. Disable extra usage separately if you need a hard spend cap.

## Maintenance

- Check sign-ins with `node bridge/index.mjs status` or `/orchestrino-check` in OpenCode. Each blocked route gets a reason and a corrective action. Preview the lead, workers and reasons with `node bridge/index.mjs preview "Run an arena with all five to compare A and B"`.
- If a route is blocked, check sign-ins, API-key environment variables, custom endpoints and compaction models. New OpenCode provider formats may need a guard update.
- If Codex times out, set `tool_timeout_sec = 360` under `[mcp_servers.orchestrino]` in its user config. Headless clients must allow MCP requests through their approval policy.
- Rerun the installer after updates. Remove with `bash bridge/install.sh --remove`. Local edits stop the installer for review.
