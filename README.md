# Orchestrino

Coordinate **Neon, GPT, Claude, Grok and Copilot** from OpenCode, Claude Code or Codex. [Replay a real run](https://jameslcowan.github.io/orchestrino/#replay).

- **Swarm** divides a task among workers. The lead combines their answers.
- **Native swarm** runs your chosen CLIs in parallel. Your current client applies and tests the changes.
- **Arena** compares independent proposals and picks a winner or tie.

> Have Neon lead a swarm with all five minus Grok to fix the parser.

> Run a native swarm to fix the parser. Claude Code, propose the patch. OpenCode, find a regression test.

> Run a native swarm with all available harnesses minus Copilot to review the diff.

[Six built-in CLIs and custom adapters](bridge/README.md#native-swarm) · Check availability with `node bridge/index.mjs harnesses`.

“All five” includes a separate worker on the lead subscription. Say “without the lead” to omit that worker. [Save teams and switch defaults](ROUTING.md#teams).

## Setup

Sign in to the CLIs you use. For model teams, connect subscriptions in OpenCode with `/connect`.

```sh
git clone https://github.com/jameslcowan/orchestrino.git
cd orchestrino
```

**Claude Code, Codex or another MCP host** · Run `bash bridge/install.sh` on Linux with Node 22+. Restart registered clients or use the printed stdio command. No API-key fallback. Plan limits and overages still apply. [Bridge guide](bridge/README.md)

**OpenCode** · Run `bash install.sh --lead`, then `opencode reload`. Try `/lead auto` or `/lead status`. [All six workflows](ROUTING.md#workflows)

**Usage** · Say “Show my usage” in OpenCode, run `/limits` or open the board. Check remaining quotas and reset times for all five plans. [Sources and limits](ROUTING.md#usage-and-limits)

## Run from your phone

The optional board syncs tasks and recovers native worker replies, including partial results. Dictate a task, choose workers, watch progress and review results. Pair over Tailscale and opt into review alerts.

```sh
# After installing the bridge, with Node 22.13+
npm ci --prefix board --ignore-scripts
node board/server.mjs --runner
```

Open the single-use link printed on your host. Approval marks a proposal accepted. Your coding client handles edits and tests. [Phone setup and privacy](ROUTING.md#local-work-board) · [Interactive example](https://jameslcowan.github.io/orchestrino/#board)
