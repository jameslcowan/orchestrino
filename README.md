# Orchestrino

Coordinate **Neon, GPT, Claude, Grok and Copilot** from OpenCode, Claude Code or Codex. [Replay a real run](https://jameslcowan.github.io/orchestrino/#replay).

- **Swarm** divides a task among workers. The lead combines their answers.
- **Native swarm** lets Codex send work directly to Claude Code (Opus) and OpenCode (Neon) in parallel. Codex applies and tests the changes.
- **Arena** compares independent proposals and picks a winner or tie.

> Have Neon lead a swarm with all five minus Grok to fix the parser.

> Run a native swarm to fix the parser. Claude Code, propose the patch. OpenCode, find a regression test.

“All five” includes a separate worker on the lead subscription. Say “without the lead” to omit that worker. [Save teams and switch defaults](ROUTING.md#teams).

## Setup

Connect subscriptions in OpenCode with `/connect`, then choose your client.

```sh
git clone https://github.com/jameslcowan/orchestrino.git
cd orchestrino
```

**Claude Code or Codex** · Run `bash bridge/install.sh` and restart your client. Requires Linux, Node 22+ and OpenCode 2.6.7. The bridge stops on unverified routes. No API-key fallback. Plan limits and overages still apply. [Bridge guide](bridge/README.md)

**OpenCode** · Run `bash install.sh --lead`, then `opencode reload`. Try `/lead auto` or `/lead status`. [All six workflows](ROUTING.md#workflows)

**Usage** · Say “Show my usage” in OpenCode, run `/limits` or open the board. Check remaining quotas and reset times for all five plans. [Sources and limits](ROUTING.md#usage-and-limits)

## Run from your phone

The optional board syncs tasks across devices. Dictate a task, choose workers, watch progress and review results. Pair over Tailscale and opt into review alerts.

```sh
# After installing the bridge, with Node 22.13+
npm ci --prefix board --ignore-scripts
node board/server.mjs --runner
```

Open the single-use link printed on your host. Approval marks a proposal accepted. Your coding client handles edits and tests. [Phone setup and privacy](ROUTING.md#local-work-board) · [Interactive example](https://jameslcowan.github.io/orchestrino/#board)
