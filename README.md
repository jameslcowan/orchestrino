# Orchestrino

Ask your coding agents for a second opinion, divide a task or compare proposals. Use the subscriptions you already have.

[Try the walkthrough](https://jameslcowan.github.io/orchestrino/#walkthrough) · [See the phone view](https://jameslcowan.github.io/orchestrino/#usage) · [Replay an arena](https://jameslcowan.github.io/orchestrino/#replay)

## Start with one client

Linux · Node 22+ · Bash · GNU coreutils

```sh
git clone https://github.com/jameslcowan/orchestrino.git
cd orchestrino
bash setup.sh
```

Restart Codex or Claude Code and say **“Walk me through Orchestrino setup.”** You can also run `orchestrino setup` in a terminal. Preview a sample with one verified client. Running it takes explicit approval and uses plan allowance.

For the OpenCode terminal, use `bash setup.sh --opencode`, then `/orchestrino-setup`. The installer selects this path automatically when OpenCode is present without Codex or Claude Code. Use `--dry-run` to inspect installation changes.

## Say it or type it

- **Native lead** · “Have Claude Code lead a native swarm with all six harnesses to review this diff.” Requires the [Rust runtime](native/README.md), installed with `bash setup.sh --native` on Linux.
- **Native swarm** · “Run a native swarm with Claude Code and Grok Build to review this diff.”
- **Swarm** · “Have Neon lead a swarm with GPT and Claude to fix the tests.”
- **Arena** · “Preview an arena with all five to compare two designs.”

Native workers use their own CLIs. Model teams use OpenCode connections. The bridge refuses API-key fallback. Plan limits and provider overages still apply.

## Use the board

Run `orchestrino board` with the Rust runtime or `node board/server.mjs` from a Linux checkout. Open the one-use link. Track work and resets from a [paired phone, tablet or computer](ROUTING.md#local-work-board). Launches are opt-in.

## Manage

```sh
orchestrino doctor     # Check installation and sign-ins
orchestrino connect    # Choose a provider to sign in
orchestrino repair     # Reapply the local checkout
orchestrino update     # Fast-forward a clean main checkout and reinstall
```

[Six CLIs and custom adapters](bridge/README.md#native-swarm) · [Teams and leads](ROUTING.md#teams) · [Usage and resets](ROUTING.md#usage-and-limits) · [Private board and phone pairing](ROUTING.md#local-work-board) · [Logo Studio skill](skills/logo-studio/SKILL.md)
