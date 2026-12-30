# Orchestrino

Run a swarm or arena from Claude Code, Codex or [OpenCode](https://opencode.ai/).

## Claude Code & Codex

Type or dictate **“Have Neon lead an arena with all five to compare these designs.”**

Use your OpenCode subscription sign-ins for Neon, ChatGPT, Claude, Grok and GitHub Copilot. The bridge stops on unverified routes. No API-key fallback. Provider usage limits and paid overages still apply.

```sh
git clone https://github.com/jameslcowan/orchestrino.git
cd orchestrino
bash bridge/install.sh
```

Linux · Node 22+ · OpenCode 2.6.7. Restart your client. [Routing, privacy and removal](bridge/README.md)

- **Swarm** splits a task. Your current client applies and tests requested edits.
- **Arena** compares independent proposals. A named lead or Auto judges them.

## OpenCode

Type or dictate **“Have Claude lead a swarm to fix the login bug.”** [Upgrading?](ROUTING.md#installation)

```sh
# From the same checkout
bash install.sh --lead
opencode reload
```

Connect GPT, Claude and Grok with `/connect`. Manage leads with `/leads`. Sharing history across providers can consume credits.

| Command | What it does |
|---|---|
| `/lead auto` | Route each task. Rate results with `/lead good` or `/lead bad`. |
| `/lead <name>` | Switch to `neon`, `gpt`, `claude`, `grok`, `copilot` or your alias. |
| `/arena` | Compare three independent proposals. |
| `/swarm` | Split the work, implement and verify. |
| `/council` | Debate a decision. |
| `/audit` | Find bugs, privacy risks and missing tests. |
| `/research` | Check sources in parallel. |
| `/delegate` | Ask one specialist. |
| `/stats` · `/limits` | View activity and available quota resets. |

[Routing, dictation and usage](ROUTING.md) · [Portable routing core](core/README.md)
