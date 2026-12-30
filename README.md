# Orchestrino

Coordinate coding agents in [OpenCode](https://opencode.ai/). Pick a lead or let Auto choose by task, availability and feedback. Only the lead edits files.

Type or dictate **“Have Claude lead a swarm to fix the login bug.”**

## Install

```sh
git clone https://github.com/jameslcowan/orchestrino.git
cd orchestrino
bash install.sh --lead
opencode reload
```

Tested on OpenCode 2.6.7. [Upgrading?](ROUTING.md#installation)

Connect GPT, Claude and Grok with `/connect` for the default panel. Manage leads with `/leads`. Switching providers can share history and consume credits.

## Commands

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
