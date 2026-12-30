# Routing

## Installation

Run `bash install.sh --lead` from the checkout, then `opencode reload`. Add `--claude-search` to use [Claude for global web search](https://opencode.ai/docs/websearch/#claude-agent). Omit `--lead` for the six fixed-Neon Markdown workflows.

To upgrade from OpenCode Neon or change modes, run `bash install.sh --remove` before reinstalling. The installer preserves edited files. Resolve any reported conflicts, then run the install and reload commands above.

## Accounts and leads

Use [`/connect`](https://opencode.ai/docs/cli/providers/#accounts) to add an account, activate another login or disconnect one. Use `/models` for OpenCode's full catalog. The router only offers enabled models on OAuth or external sign-ins without a detected API key override. Check your provider's billing settings before using a new model.

In the terminal, say “Show my leads” or run `/leads`. Select **Add a lead**, choose a model and give it a short name. Say “Switch to” followed by that name. Choose a saved lead to change its model, remove its alias or include it in Auto. Removing an alias leaves its login and the currently selected model alone. The menu saves provider IDs, model IDs and Auto preferences in `opencode-leads.json` in the OpenCode configuration directory.

New and changed leads start in manual mode. GitHub Copilot defaults to GPT-5.3 Codex and requires an explicit choice. [Copilot can consume credits](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing). Added leads participate as fallbacks when included in Auto. Run “Turn on auto routing” again to admit a new or changed model in the current conversation.

## Choosing a lead

Start a fresh session before switching providers if the history is sensitive. The lead receives conversation context. Workers receive task briefs and may inspect project files.

- `/lead auto` enables local routing in this conversation. It starts with Neon when available. The eligible leads at activation form the candidate pool.
- `/lead neon`, `/lead gpt`, `/lead claude`, `/lead grok` or `/lead copilot` selects a fixed lead. Append `low`, `medium`, `high` or `xhigh` to control effort.
- `/lead status` shows the selection, reason and eligible leads. `/lead off` keeps the current model. Changing to a different model in [`/models`](https://opencode.ai/docs/models/#select) also overrides Auto.
- `/lead good` or `/lead bad` rates the last completed Auto task once. `/lead reset` clears this project's ratings for the last category.

## Defaults

| Task | First choice |
|---|---|
| Planning, arena, council, general | Gemini 4 Neon |
| Implementation, data, debugging | GPT-6.3 Astra |
| Audit and review | GPT-6.3 Astra |
| UI, UX and copy | Claude Opus |
| Public research | Grok 4.7 |

These are editable [routing rules](core/routing.mjs). An explicit rating shifts the score by two ranking positions, capped at three votes in either direction. Brief follow-ups stick with the previous eligible lead. Auto uses medium effort by default and extra-high for audits, swarms and complex briefs.

The plugin chooses before a new task. It leaves active turns, queued work and pinned workers alone. A worker may share the lead’s provider. Local state includes session choices, per-project ratings and cooldown times. OpenCode retains its own conversation history.

## Teams

Save worker lists once for Claude Code, Codex and OpenCode with `--lead`. The bridge supports swarm and arena. OpenCode also supports audit and council. Research keeps its two web specialists, and delegate takes one specialist.

| Say it | OpenCode command |
|---|---|
| Show my teams | `/team list` |
| Save team fast with GPT, Claude and Copilot | `/team save fast gpt claude copilot` |
| Set my default swarm team to fast | `/team default swarm fast` |
| Use team all by default | `/team default all all` |
| Set my default lead to Neon | `/team lead neon` |
| Reset my default lead | `/team lead auto` |
| Reset my swarm team | `/team reset swarm` |
| Delete team fast | `/team delete fast` |

The same settings commands work in a shell with `node bridge/index.mjs team` in place of `/team`. Settings live in the user's Orchestrino config directory (`~/.config/orchestrino/teams.json` by default). They contain names only. Saving an existing name replaces its members. Deleting a team clears its default assignments. `all` and `standard` are built in.

**For one run**, put the worker list and any exclusions before the task.

- “Have Neon lead a swarm with all five minus Grok and Copilot to check this diff.” Neon, GPT and Claude work independently. Neon also leads.
- “Run an arena with team fast to compare these designs.” Use the saved team once.
- “Have Neon lead an arena with all five without the lead to compare these designs.” Four workers and a separate judge.

All five includes a separate worker on the lead subscription. This can use more quota. A named lead takes precedence over a default. A specific worker list replaces the workflow default, then exclusions apply. At least two workers must remain. Excluded providers cannot lead, so a conflict stops dispatch. In OpenCode, an active session choice with `/lead` takes precedence over the saved default. A one-off roster never updates saved settings.

Preview in Claude Code or Codex by saying “Preview an arena with all five minus Grok to compare layouts.” In OpenCode use `/team preview arena with all five minus Grok to compare layouts`. The preview explains the lead choice, worker list and exclusions without launching workers. Your chat client may still use its own quota.

OpenCode's `/lead status` explains the last Auto choice and lists current limits on eligibility, including cooldowns and manual-only models. The bridge checks the selected subscriptions and stops on a blocked route. Run `/orchestrino-check` in OpenCode with the bridge installed, or `node bridge/index.mjs status` from the checkout, for a fix per blocked subscription. These checks cannot predict remaining quota.

## Workflows

`/arena` compares independent proposals, three by default. `/swarm` splits the task and has one lead integrate it. `/council` runs a debate, `/audit` reviews the work, `/research` checks sources and `/delegate` calls one specialist. The [workers](agents) have fixed models. Changing leads leaves the panel unchanged. Use `/delegate copilot` to request Copilot as a worker.

## Usage and limits

| In the terminal | What opens |
|---|---|
| “Show my providers” | `/connect` account management |
| “Show my usage” | `/stats` OpenCode activity |
| “Show my resets” | `/limits` seven-day activity and available native CLI limits |
| “Show my OpenCode limits” | `/usage` OpenCode Go and Console budgets |

The optional `./usage.mjs` command shows the breakdown by model with Node 22+. The report queries OpenCode stats, the Codex app server and Grok's usage command on demand. Each CLI uses its own login, which can differ from the selected OpenCode account. Unknown means no reliable figure was returned. The report never sends a model prompt or reads credential files.

Auto checks the model catalog and login metadata. It cannot see remaining subscription balances or enforce billing caps. When OpenCode reports a 429 or 402 through its retry hook, Auto temporarily skips that provider for new tasks. It never replays a failed task on another provider. Verify your Claude CLI login and overage settings. Native model selection and search can use metered routes.

## Local work board

From the checkout, run `node board/server.mjs` and open [the board](http://127.0.0.1:4727/). Stop with Ctrl+C. The optional server listens on loopback only. Use it on a trusted machine since other local users could access its read-only activity endpoint.

1. Create a card. Pick a workflow, lead and worker group. **Copy request** and paste it into your client to start the work.
2. Drag a card between columns or open its title to change status. Cards stay in this browser’s local storage. Clearing site data removes them.
3. Refresh for sign-in checks, seven-day OpenCode activity and available native limits. The board never dispatches agents. A successful session does not mark a task done.

Recent sessions reads up to 50 Orchestrino session records from the local OpenCode 2.6.7 database with Node’s read-only SQLite support (Node 22.13+). It skips titles, messages and file paths. Each bridge lead and worker has its own session. A missing database or unsupported schema leaves the board usable without history.

## Voice and maintenance

With `--lead`, use your system dictation shortcut in the normal OpenCode prompt and submit. No slash prefix required. The plugin reads submitted English text and never records audio.

- “Switch to G. P. T., extra high.” or “Make Claude the lead.” The selection stays in this session until changed.
- “Turn on auto routing.” Let the task choose the lead.
- “Run an arena to compare the two layouts.” Keep the current lead or Auto.
- “Have Claude lead a swarm to fix login.” Switch and run the task once.

Start with the request and name the lead you want. The [local rules](core/intent.mjs) recognize common phrasing. Questions like “What does swarm do?” pass through. Use an idle main session. A simple switch submitted with Enter in the terminal runs locally. Other clients may generate a brief acknowledgment.

Run `bash tests/install.sh` and `node --experimental-default-type=module --test tests/*.mjs` to test without model calls. Uninstall with `bash install.sh --remove`, then reload. This preserves edited files, lead preferences and OpenCode session data.
