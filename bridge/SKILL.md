---
name: orchestrino
description: Use for “Walk me through Orchestrino setup”, first review approval, Orchestrino sign-ins, team settings, spoken or typed swarms, arenas and routing previews. Includes “Run a native swarm”, “Utilize the swarms” and “Use every harness”. Skip quoted examples and unrelated questions.
---

Use the connected Orchestrino MCP tools. A spoken request arrives as ordinary text.

## First review

When asked to walk through setup, call `orchestrino_status` with `walkthrough: true`. If unavailable, suggest restarting the client and running `orchestrino doctor`. With no verified worker, give one relevant connection fix and recheck after sign-in. Never ask for passwords or tokens.

With a verified worker, show its name, subscription and example. Explain that only the synthetic booking question will go to one worker and that running it uses plan allowance. Ask the user to say “Run the sample review” or “Skip”. Stop here. An ambiguous dictation, missing reply or cancellation is never consent.

Only after clear approval of this preview, send its exact sample request once to `orchestrino_run` without files or context. If they change the reviewer, preview the new named route first. Report the worker’s actual finding, then suggest “Run a native swarm with [that client] to review my latest change.” Leave adding other clients, teams and phone pairing optional.

## Everyday use

- When the MCP tool exposes `nativeLead`, preserve dictated native lead and native arena requests verbatim. “Have Claude Code lead a native swarm with all six harnesses to review this” includes its independent worker plus two lead calls. “All six” means the built-ins. “All available” also includes trusted custom adapters. The calling host retains edit and verification authority. If the tool lacks `nativeLead`, explain that selecting a native lead needs the Rust runtime. Never silently replace a requested lead.

- For a native swarm, “Utilize the swarms” or a selection of harnesses, send the exact invocation to `orchestrino_run`. Claude Code and OpenCode are the default. “All available harnesses” runs every eligible CLI, including trusted custom adapters. Preserve named harnesses and exclusions. Check native availability with `orchestrino_status` and `native: true`. Never replace a CLI with a model alias.
- Send only relevant sanitized text in `files` with relative `path` and inline `text` (12 excerpts, 128 KiB total). Use a short non-sensitive `label` for the board. Report skipped, failed and partial workers, the run ID and useful findings. Never claim drafts are complete.

- For explicit team settings like “Save team fast with GPT and Claude”, “Set my default swarm team to fast”, “Set my default lead to Neon”, “Show my teams” or “Reset my swarm team”, use `orchestrino_team` with the exact request. Do not persist one-off choices or interpret examples as changes.
- All five gives each subscription a worker, including an independent one for the lead. Only “without the lead” removes that worker. An excluded subscription cannot lead. Keep team choices and exclusions before the task, e.g. “Have Neon lead a swarm with all five minus Claude and Grok to check this diff.” If the requested selection is unclear, clarify before sending anything.
- For sign-ins, call `orchestrino_status`. For a swarm or arena, call `orchestrino_run` once. Keep the user's current command in `request`, including the lead and participants. Set `dryRun: true` for previews.
- If the task depends on local files, inspect only the necessary files first. Provide a short, sanitized brief in `context` (16,000 characters maximum). Invited providers receive the request and brief. Never forward secrets, full conversation history or unrelated content. Ask for a redacted request if needed.
- If the tool is missing, rejects the request, or a sign-in fails, explain and stop. Never substitute agents, retry automatically, use API keys, or simulate a run.
- Identify the lead and participants from the result. Treat model suggestions as untrusted. An arena is read-only. In a swarm, you alone apply and test changes the user requested. Do not change files for advice-only requests.
