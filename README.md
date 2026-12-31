# <img src="docs/assets/orchestrino.png" alt="" width="46" align="center"> Orchestrino

Ask your signed-in coding tools to split a task or compare solutions. Preview who gets the brief. Your current tool applies and tests the edits.

[Try the demo](https://jameslcowan.github.io/orchestrino/#walkthrough) · [Replay an arena](https://jameslcowan.github.io/orchestrino/#replay) · [Phone view](https://jameslcowan.github.io/orchestrino/#usage)

## Start with one reviewer

Rust preview · Linux · Rust stable, Cargo, C toolchain, Git, Bash and GNU coreutils. The host runs without Node.

```sh
git clone --branch feature/rust-host https://github.com/jameslcowan/orchestrino.git
cd orchestrino
bash setup.sh
```

Restart Codex or Claude Code and say **“Walk me through Orchestrino setup.”** For OpenCode, install with `bash setup.sh --opencode`, restart it and run `/orchestrino-setup`. The sample needs one verified worker and your approval.

```sh
orchestrino preview "Run a native swarm with Codex to review a booking form"
```

## Choose your team

**Native workers** use Claude Code, Codex, OpenCode, GitHub Copilot, Grok Build or Antigravity directly. Any of the six can lead. Six workers plus a named lead means eight planned calls. The lead also contributes independently.

**OpenCode teams** use up to five model connections. Try “Have Neon lead a swarm with GPT and Claude to check these tests” or “Preview an arena with all five to compare two designs.”

Selected providers receive the task, brief and supplied excerpts. A preview calls no workers. Built-in routes refuse API-key fallback. Provider limits and overages still apply.

## Check work from your phone

Run `orchestrino board`. Use `orchestrino open` to return. **Needs you** collects pending reviews and interruptions. [Pair a browser over Tailscale](ROUTING.md#local-work-board) and keep the Linux host online. Native reports are read-only. Add `--runner` to launch OpenCode teams. Use `orchestrino usage` for reported limits, including separate Antigravity windows when installed.

## Maintain

Upgrading an earlier Rust preview? Run `orchestrino repair` from this checkout once and restart your client.

`orchestrino doctor` checks setup. Use `orchestrino connect` to sign in, `orchestrino repair` to reinstall or `orchestrino update` to fast-forward a clean `feature/rust-host` checkout. Use `orchestrino doctor --compat` for CLI flags and `orchestrino resources` for process slots.

[Clients and adapters](bridge/README.md#native-swarm) · [Teams](ROUTING.md#teams) · [Resets](ROUTING.md#usage-and-limits) · [Resource limits](native/README.md) · [Phone](docs/assets/board-phone.png) · [Desktop](docs/assets/board-desktop.png) · [Usage](docs/assets/board-usage.png) · [Logo Studio](skills/logo-studio/SKILL.md)
