# <img src="docs/assets/orchestrino.png" alt="" width="46" align="center"> Orchestrino

Ask your signed-in coding tools to split a task or compare solutions. Preview who gets the brief. Your current tool applies and tests the edits.

[Try the demo](https://jameslcowan.github.io/orchestrino/#walkthrough) · [Replay an arena](https://jameslcowan.github.io/orchestrino/#replay) · [Phone view](https://jameslcowan.github.io/orchestrino/#usage)

## Start with one reviewer

Linux · Node 22+, Git, Bash and GNU coreutils. [Rust preview without a Node host](https://github.com/jameslcowan/orchestrino/tree/feature/rust-host#readme)

```sh
git clone https://github.com/jameslcowan/orchestrino.git
cd orchestrino
bash setup.sh
```

Restart Codex or Claude Code and say **“Walk me through Orchestrino setup.”** For OpenCode, install with `bash setup.sh --opencode`, restart it and run `/orchestrino-setup`. The sample needs one verified worker and your approval.

```sh
orchestrino preview "Run a native swarm with Codex to review a booking form"
```

## Choose your team

**Native workers** use Claude Code, Codex, OpenCode, GitHub Copilot, Grok Build or Antigravity directly. The default host runs native swarms. For native arenas and named leads, install [the Rust option](native/README.md) with `bash setup.sh --native` (Rust, Cargo and Node 24). Six workers plus a named lead means eight planned calls. The lead also contributes independently.

**OpenCode teams** use up to five model connections. Try “Have Neon lead a swarm with GPT and Claude to check these tests” or “Preview an arena with all five to compare two designs.”

Selected providers receive the task, brief and supplied excerpts. A preview calls no workers. Built-in routes refuse API-key fallback. Provider limits and overages still apply.

## Check work from your phone

Run `node board/server.mjs` from the checkout (Node 24 recommended) or `orchestrino board` with the Rust option. [Pair a browser over Tailscale](ROUTING.md#local-work-board) and keep the Linux host online. Native reports are read-only. Add `--runner` to launch OpenCode teams.

## Maintain

`orchestrino doctor` checks setup. Use `orchestrino connect` to sign in, `orchestrino repair` to reinstall or `orchestrino update` to fast-forward a clean `main` checkout.

[Clients and adapters](bridge/README.md#native-swarm) · [Teams](ROUTING.md#teams) · [Resets](ROUTING.md#usage-and-limits) · [Native runtime](native/README.md) · [Logo Studio](skills/logo-studio/SKILL.md)
