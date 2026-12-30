# Routing

Run `bash install.sh --lead` from the checkout, then `opencode reload`. Add `--claude-search` to use [Claude for global web search](https://opencode.ai/docs/websearch/#claude-agent). Omit `--lead` for the six fixed-Neon Markdown workflows. Remove a previous install before changing modes.

## Choosing a lead

Start a fresh session before switching providers if the history is sensitive. The lead receives conversation context. Workers receive task briefs and may inspect project files.

- `/lead auto` enables local routing in this conversation. It starts with Neon when available. The connected leads at activation form the candidate pool. Run it again after connecting a provider.
- `/lead neon`, `/lead gpt`, `/lead claude` or `/lead grok` selects a fixed lead. Append `low`, `medium`, `high` or `xhigh` to control effort.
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

These are editable [routing rules](plugins/lead.js). An explicit rating shifts the score by two ranking positions, capped at three votes in either direction. Brief follow-ups stick with the previous eligible lead. Auto uses medium effort by default and extra-high for audits, swarms and complex briefs.

The plugin chooses before a new task. It leaves active turns, queued work and pinned workers alone. A worker may share the lead’s provider. Local state includes session choices, per-project ratings and cooldown times. OpenCode retains its own conversation history.

## Limits

Auto checks the model catalog and login metadata. It cannot see remaining subscription balances or enforce billing caps. When OpenCode reports a 429 or 402 through its retry hook, Auto temporarily skips that provider for new tasks. It never replays a failed task on another provider. Verify your Claude CLI login and overage settings. Native model selection and search can use metered routes.

## Voice and maintenance

With `--lead`, dictate into the normal OpenCode prompt and submit. No slash prefix required. The plugin reads submitted English text and never records audio.

- “Switch to G. P. T., extra high.” or “Make Claude the lead.” The selection stays in this session until changed.
- “Turn on auto routing.” Let the task choose the lead.
- “Run an arena to compare the two layouts.” Keep the current lead or Auto.
- “Have Claude lead a swarm to fix login.” Switch and run the task once.

Start with the request and name the lead you want. The [local rules](plugins/neon-requests/intent.js) recognize common phrasing. Questions like “What does swarm do?” pass through. Use an idle main session. A simple switch submitted with Enter in the terminal runs locally. Other clients may generate a brief acknowledgment.

Run `bash tests/install.sh` and `node --experimental-default-type=module --test tests/lead.mjs` to test without model calls. Uninstall with `bash install.sh --remove`, then reload. This preserves edited files and leaves OpenCode’s stored session data in place.
