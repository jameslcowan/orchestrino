# Orchestrino native runtime

Pick the CLI that plans the work and reviews the answers. Your current client keeps control of edits, tests and approvals.

## Run it

On Linux, install Rust with Cargo and Node 24, then run `bash setup.sh --native` from the checkout. Restart Codex or Claude Code. Add `--opencode` for the separate model-lead plugin. Repair and update retain native mode.

For a portable build, download your platform’s artifact from a successful [Native packages run](https://github.com/jameslcowan/orchestrino/actions/workflows/native.yml). Extract both archives, keep the folder together and use `./orchestrino` or `.\orchestrino.exe` in it. Node and signed-in clients are still required. Register the absolute executable path with argument `mcp` in any compatible host.

```sh
orchestrino harnesses
orchestrino preview "Have Claude Code lead a native swarm with all six harnesses to check the parser"
orchestrino run "Have OpenCode lead a native arena with Codex and Grok Build to compare two layouts"
orchestrino lead claude-code
orchestrino swarm "review the proposed schema"
orchestrino lead host
orchestrino usage
```

A dictated lead overrides the default once. `orchestrino lead` shows the current default. Use `host`, `claude-code`, `opencode`, `codex`, `antigravity`, `grok`, `copilot` or an eligible [local adapter](../bridge/README.md#add-a-cli).

- **Swarm** divides a task. **Arena** compares independent proposals and requires at least two completed answers for a judgment.
- A named lead makes two additional calls. With all six workers, a lead also contributes independently, for eight calls total. Exclude a harness to prevent it from working or leading. Some clients share a subscription.
- **All six** requires the built-ins. **All available** includes eligible custom clients and reports skips. An unavailable lead stops the run. Check provider overage settings. No automatic paid fallback or replay.
- Native clients receive a brief and optional sanitized excerpts. They cannot add workers or grant permissions. Only the host applies changes. The plan and worker stages share a deadline with synthesis. Failed turns can leave drafts.

## Host and devices

`orchestrino board` serves the [private board](../ROUTING.md#local-work-board) on loopback. Use `orchestrino pair` for a local invitation or `orchestrino remote` for private device instructions. Add `--runner` for model-team launches and `--tailscale` after configuring device access. Native reports appear automatically. QR images and push alerts need the optional packages installed in the runtime’s board folder.

The package matrix tests Linux x64, macOS Intel and Apple Silicon, and Windows x64. Board hosting and custom executable adapters require Unix permissions. On Windows, use a paired browser for the board. Packaged CLI smoke tests do not guarantee every provider CLI supports each OS.

Rust runs the CLI, MCP server, supervision, native scheduling, journals and HTTP listener. Node adapters share the existing provider checks, OpenCode model teams, SQLite store and device authentication. Native reports remain in the same private run directory as the existing bridge.

## Build and test

```sh
cargo test --locked --manifest-path native/Cargo.toml
cargo build --locked --release --manifest-path native/Cargo.toml
node native/package.mjs
```

Packaging takes tracked assets from Git HEAD. Output lands in `native/target`. Tests use isolated clients. Real runs consume subscription allowance.
