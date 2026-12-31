# Orchestrino native runtime

Pick the CLI that plans the work and reviews the answers. Your current client keeps control of edits, tests and approvals.

## Run it

On Linux, install current stable Rust, Cargo and C build tools, then run `bash setup.sh` from the checkout. Restart Codex or Claude Code. Add `--opencode` for the separate model-lead plugin. Repair and update retain native mode.

For a portable build, download your platform’s artifact from a successful [Native packages run](https://github.com/jameslcowan/orchestrino/actions/workflows/native.yml). Extract the archive and use `./orchestrino` or `.\orchestrino.exe` in it. Sign in to the clients you use. The binary includes the board. OpenCode model teams also need the supplied worker plugin and agents. On Linux, `bash setup.sh --opencode` handles their installation. Register the absolute executable path with argument `mcp` in any compatible host.

```sh
orchestrino doctor --compat
orchestrino harnesses
orchestrino preview "Have Claude Code lead a native swarm with all six harnesses to check the parser"
orchestrino run "Have OpenCode lead a native arena with Codex and Grok Build to compare two layouts"
orchestrino lead claude-code
orchestrino swarm "review the proposed schema"
orchestrino lead host
orchestrino usage
```

`orchestrino doctor --compat` looks for key options in the six clients’ help text. It runs in a temporary directory and sends no model prompts. A missing flag can also mean the client hides it. Use `orchestrino doctor` to check sign-ins and `orchestrino preview` to check a specific route.

A dictated lead overrides the default once. `orchestrino lead` shows the current default. Use `host`, `claude-code`, `opencode`, `codex`, `antigravity`, `grok`, `copilot` or an eligible [local adapter](../bridge/README.md#add-a-cli).

- **Swarm** divides a task. **Arena** compares independent proposals and requires at least two completed answers for a judgment.
- A named lead makes two additional calls. With all six workers, a lead also contributes independently, for eight calls total. Exclude a harness to prevent it from working or leading. Some clients share a subscription.
- **All six** requires the built-ins. **All available** includes eligible custom clients and reports skips. An unavailable lead stops the run. Check provider overage settings. No automatic paid fallback or replay.
- Native clients receive a brief and optional sanitized excerpts. They cannot add workers or grant permissions. Only the host applies changes. The plan and worker stages share a deadline with synthesis. Failed turns can leave drafts.

## Host and devices

`orchestrino board` serves the [private board](../ROUTING.md#local-work-board) on loopback. Use `orchestrino pair` for a local invitation or `orchestrino remote` for private device instructions. Add `--runner` for model-team launches and `--tailscale` after configuring device access. Native reports appear automatically. QR images and push alerts are built in. Use `orchestrino open` locally or save the private link from `orchestrino url --remote`.

The package matrix tests Linux x64, macOS Intel and Apple Silicon, and Windows x64. Board hosting and custom executable adapters require Unix permissions. On Windows, use a paired browser for the board. Packaged CLI smoke tests do not guarantee every provider CLI supports each OS.

The Rust host handles CLI and MCP calls, scheduling, subscription checks, model teams, board storage and device authentication. It runs without Node. Individual clients may have their own requirements.

## Resource limits

Run `orchestrino resources` to see busy slots and available memory. CLI, MCP and board processes share six client slots by default. Configure `ORCHESTRINO_MAX_PROCESSES` (1–32) consistently across hosts. Workers waiting for a slot still count against the run deadline.

On Linux the launch check reserves 10% of total memory or the smaller cgroup budget, bounded to 256–2048 MiB. Set `ORCHESTRINO_RESERVE_MIB` to change this threshold. It only checks before starting a process.

For hard limits on Linux with a systemd user manager, use `orchestrino guard run "…"`, `orchestrino guard board` or `orchestrino guard mcp`. Each guarded invocation and its descendants share a budget of 512 processes and threads (`ORCHESTRINO_MAX_TASKS`, 16–4096), 25% of physical memory (`ORCHESTRINO_RAM_PERCENT`, 5–80) and 256 MiB swap. Memory throttling starts at four fifths of the configured percentage. Separate invocations have separate budgets.

To keep the same limits across new terminal and MCP sessions on Linux, save a profile in `~/.config/orchestrino/resources.json` (or under `$XDG_CONFIG_HOME`) and restart your clients. Example for a workstation with ample memory and a systemd user manager:

```json
{"maxProcesses":3,"reserveMiB":8192,"guard":true,"maxTasks":512,"ramPercent":25}
```

Environment variables override individual numbers. Guarded commands run in `orchestrino.slice`. A systemd service already in that slice uses its existing limits. To share a total hard cap across the board and clients, set the same limits on the slice itself. Use a smaller reserve on smaller machines.

## Build and test

```sh
cargo test --locked --manifest-path native/Cargo.toml
cargo build --locked --release --manifest-path native/Cargo.toml
bash native/package.sh
```

Output lands in `native/target`. Tests use isolated clients. Real runs consume subscription allowance.
