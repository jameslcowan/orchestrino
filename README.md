# Orchestrino

Ask your coding agents for a second opinion, divide a task or compare proposals. Use the subscriptions you already have.

[Try the walkthrough](https://jameslcowan.github.io/orchestrino/#walkthrough) · [See the phone view](https://jameslcowan.github.io/orchestrino/#usage) · [Replay an arena](https://jameslcowan.github.io/orchestrino/#replay)

## Start with one client

Rust preview · Linux · Current stable Rust and Cargo · C build tools · Bash · GNU coreutils

```sh
git clone --branch feature/rust-host https://github.com/jameslcowan/orchestrino.git
cd orchestrino
bash setup.sh
```

Restart Codex or Claude Code and say **“Walk me through Orchestrino setup.”** You can also run `orchestrino setup` in a terminal. Preview a sample with one verified client. Running it takes explicit approval and uses plan allowance.

For the OpenCode terminal, use `bash setup.sh --opencode`, then `/orchestrino-setup`. The installer selects this path automatically when OpenCode is present without Codex or Claude Code. Use `--dry-run` to inspect installation changes.

## Say it or type it

- **Native lead** · “Have Claude Code lead a native swarm with all six harnesses to review this diff.”
- **Native swarm** · “Run a native swarm with Claude Code and Grok Build to review this diff.”
- **Swarm** · “Have Neon lead a swarm with GPT and Claude to fix the tests.”
- **Arena** · “Preview an arena with all five to compare two designs.”

Native workers use their own CLIs. Model teams use OpenCode connections. The bridge refuses API-key fallback. Plan limits and provider overages still apply.

## Use the board

Run `orchestrino board` and pair once. Use `orchestrino open` to return or `orchestrino url --remote` for your [private phone link](ROUTING.md#local-work-board). **Needs you** collects pending reviews and interrupted runs. Launches are opt-in.

Preview with sample data · [Phone](docs/assets/board-phone.png) · [Desktop](docs/assets/board-desktop.png) · [Usage and resets](docs/assets/board-usage.png)

## Manage

```sh
orchestrino resources  # Check client slots and memory headroom
orchestrino doctor     # Check installation and sign-ins
orchestrino connect    # Choose a provider to sign in
orchestrino repair     # Reapply the local checkout
orchestrino update     # Fast-forward a clean main checkout and reinstall
```

[Portable builds and resource limits](native/README.md) · [Six CLIs and custom adapters](bridge/README.md#native-swarm) · [Teams and leads](ROUTING.md#teams) · [Usage and resets](ROUTING.md#usage-and-limits) · [Private board and phone pairing](ROUTING.md#local-work-board) · [Logo Studio skill](skills/logo-studio/SKILL.md)
