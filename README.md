# Orchestrino

Coordinate coding agents from **Claude Code, Codex or [OpenCode](https://opencode.ai/)**. Pick a lead or let Orchestrino choose by task. [Replay a real run](https://jameslcowan.github.io/orchestrino/#replay).

- **Swarm** splits the work across agents. One agent applies and tests the changes.
- **Arena** compares independent proposals and picks a winner or tie. No edits.

“All five” gives every subscription a worker, including the lead’s. Say “minus Grok” to exclude a provider or “without the lead” to keep it as judge only. [Save teams and switch defaults](ROUTING.md#teams).

## Setup

Connect your subscriptions in OpenCode with `/connect`, then clone the repo.

```sh
git clone https://github.com/jameslcowan/orchestrino.git
cd orchestrino
```

### Claude Code & Codex

On Linux with Node 22+ and OpenCode 2.6.7, run `bash bridge/install.sh`. Restart your client, then type or dictate a request.

> Have Neon lead an arena with all five to compare these designs.

> Have Claude lead a swarm with all five minus Grok to fix the parser.

Use Neon, ChatGPT, Claude, Grok and GitHub Copilot. The bridge stops if it can’t verify a subscription. No API-key fallback. Provider limits and paid overages still apply.

[Previews, privacy and removal](bridge/README.md)

### OpenCode

```sh
bash install.sh --lead
opencode reload
```

Use `/leads` to manage providers, `/lead auto` to route tasks and `/stats` or `/limits` to check usage. The default panel uses GPT, Claude and Grok.

[All six workflows](ROUTING.md#workflows) · [Upgrades and routing](ROUTING.md) · [Routing core](core/README.md)
