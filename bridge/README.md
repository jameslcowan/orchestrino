# Orchestrino bridge

Use Linux with Node 22+, Bash and GNU coreutils. OpenCode 2.6.7 is required for model teams and the OpenCode worker. Connect those subscriptions through `/connect`. For Claude, sign in to Claude Code and select **Claude Agent** in OpenCode.

Run `bash bridge/install.sh` from the checkout. It registers the server and skill for installed Codex and Claude Code clients. Restart those clients or register the printed stdio command in another MCP host. Reinstall after adding OpenCode for its guarded worker. No npm packages required.

## Native swarm

Your current MCP client leads. Claude Code (Opus) and OpenCode (Neon) are the default pair. Say “Utilize the swarms to review this” or choose the CLIs yourself.

> Preview a native swarm with all available harnesses to check the parser.

> Run a native swarm with Codex, Antigravity and Grok Build to review this diff.

> Use every harness except Copilot to check this change.

Run `node bridge/index.mjs harnesses` to check sign-ins. Named teams require every member. “All available” lists skipped clients and runs the rest. These choices are separate from saved model teams. Two CLIs can share one provider quota.

| CLI | Required connection |
| --- | --- |
| Claude Code | Claude subscription |
| OpenCode | Google AI Ultra with Orchestrino reader |
| Codex | ChatGPT allowance without extra credits |
| Copilot | GitHub CLI OAuth, premium quota and overages off |
| Antigravity (`agy`) | Google OAuth with Gemini quota |
| Grok Build (`grok`) | Unified SuperGrok via grok.com, allowance remaining, no prepaid balance, on-demand spend or auto top-up |

Only the host applies and tests changes. Send up to 12 sanitized inline `{path, text}` excerpts (128 KiB total). Built-ins use read-only temporary copies or inline data. The bridge removes staged files. OpenCode archives sessions. [Google's Ultra pilot](https://opencode.ai/docs/providers/#google) permits logging and human review.

Native workers have 300 seconds by default. Set MCP `timeoutSeconds` or `ORCHESTRINO_TIMEOUT_SECONDS` (10–1800) below your host's tool timeout. Successful replies survive sibling failures. The paired board shows the latest 50 runs. Private reports in `~/.local/share/orchestrino/runs/` persist until deleted, including incomplete drafts when available. Replies can quote inputs. Keep secrets out.

### Add a CLI

Install a trusted user-owned executable under `~/.config/orchestrino/harnesses/<name>` (lowercase slug, directory and file mode 700). `check` must print `{"subscription":true,"readOnly":true,"apiFallback":false}` after verification. `run` receives the brief on stdin, staged files under `inputs/` and returns text on stdout. The adapter enforces these guarantees itself. Installing one opts it into “all available”. Never install untrusted code.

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

The bridge checks sign-in types, model IDs and provider settings before dispatch and again in OpenCode. For ordinary model teams, a failed check or worker stops the run. Already dispatched requests can still use quota. The bridge cannot control host billing, plan limits or provider overages. Disable extra usage separately if you need a hard spend cap.

## Maintenance

- Check sign-ins with `node bridge/index.mjs status` or `/orchestrino-check` in OpenCode. Each blocked route gets a reason and a corrective action. Preview the lead, workers and reasons with `node bridge/index.mjs preview "Run an arena with all five to compare A and B"`.
- If a route is blocked, check sign-ins, API-key environment variables, custom endpoints and compaction models. New OpenCode provider formats may need a guard update.
- If Codex times out, set `tool_timeout_sec = 360` under `[mcp_servers.orchestrino]` in its user config. Headless clients must allow MCP requests through their approval policy.
- Rerun the installer after updates. Remove with `bash bridge/install.sh --remove`. Local edits stop the installer for review.
