# Routing

## Installation

Run `bash setup.sh` for the CLI and bridge. Include `--opencode` for the switchable OpenCode lead plugin. Use `--bridge` to skip the lead plugin. When OpenCode is present, the bridge installs its guarded worker and reloads the configuration. Restart your client, then say “Walk me through Orchestrino setup.” OpenCode also accepts `/orchestrino-setup` in the terminal. Skip the example to finish without a worker call.

For the standalone OpenCode plugin, run `bash install.sh --lead` and `opencode reload`. Add `--claude-search` for [Claude web search](https://opencode.ai/docs/websearch/#claude-agent). Omit `--lead` for six fixed-Neon Markdown workflows. The first-review dialog needs the bridge.

Repeat the same installation to resume or upgrade. Unmodified managed files update in place. Inspect conflicts before changing modes. For a deliberate mode change run `bash install.sh --remove` first. The installer preserves edited files.

## Accounts and leads

Use [`/connect`](https://opencode.ai/docs/cli/providers/#accounts) to add an account, activate another login or disconnect one. Use `/models` for OpenCode's full catalog. The router only offers enabled models on OAuth or external sign-ins without a detected API key override. Check your provider's billing settings before using a new model.

In the terminal, say “Show my leads” or run `/leads`. Select **Add a lead**, choose a model and give it a short name. Say “Switch to” followed by that name. Choose a saved lead to change its model, remove its alias or include it in Auto. Removing an alias leaves its login and the currently selected model alone. The menu saves provider IDs, model IDs and Auto preferences in `opencode-leads.json` in the OpenCode configuration directory.

New and changed leads start in manual mode. GitHub Copilot defaults to GPT-5.3 Codex and requires an explicit choice. [Copilot can consume credits](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing). Added leads participate as fallbacks when included in Auto. Run “Turn on auto routing” again to admit a new or changed model in the current conversation.

## Choosing a lead

For a **native harness** lead, use the [Rust runtime](native/README.md) and `orchestrino lead claude-code`. A named native lead plans and synthesizes. The following commands select a **model** within OpenCode.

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

The same settings commands work in a shell with `orchestrino team` in place of `/team`. Settings live in the user's Orchestrino config directory (`~/.config/orchestrino/teams.json` by default). They contain names only. Saving an existing name replaces its members. Deleting a team clears its default assignments. `all` and `standard` are built in.

**For one run**, put the worker list and any exclusions before the task.

- “Have Neon lead a swarm with all five minus Grok and Copilot to check this diff.” Neon, GPT and Claude work independently. Neon also leads.
- “Run an arena with team fast to compare these designs.” Use the saved team once.
- “Have Neon lead an arena with all five without the lead to compare these designs.” Four workers and a separate judge.

All five includes a separate worker on the lead subscription. This can use more quota. A named lead takes precedence over a default. A specific worker list replaces the workflow default, then exclusions apply. At least two workers must remain. Excluded providers cannot lead, so a conflict stops dispatch. In OpenCode, an active session choice with `/lead` takes precedence over the saved default. A one-off roster never updates saved settings.

Preview in Claude Code or Codex by saying “Preview an arena with all five minus Grok to compare layouts.” In OpenCode use `/team preview arena with all five minus Grok to compare layouts`. The preview explains the lead choice, worker list and exclusions without launching workers. Your chat client may still use its own quota.

OpenCode's `/lead status` explains the last Auto choice and lists current limits on eligibility, including cooldowns and manual-only models. The bridge checks the selected subscriptions and stops on a blocked route. Run `/orchestrino-check` in OpenCode with the bridge installed, or `orchestrino status` from the checkout, for a fix per blocked subscription. These checks cannot predict remaining quota.

## Workflows

`/arena` compares independent proposals, three by default. `/swarm` splits the task and has one lead integrate it. `/council` runs a debate, `/audit` reviews the work, `/research` checks sources and `/delegate` calls one specialist. The [workers](agents) have fixed models. Changing leads leaves the panel unchanged. Use `/delegate copilot` to request Copilot as a worker.

## Usage and limits

The [Google AI Ultra pilot](https://aistudio.google.com/docs/google-ai-plan-in-other-apps) for eligible third-party apps is scheduled through January 9, 2027. Check eligibility before using Neon. Antigravity has a separate allowance. The Rust host reads its reported windows from [`agy usage --json`](https://antigravity.google/docs/cli/commands/usage/) when installed. This adds a usage reading only. OpenCode still has five model choices.

| In the terminal | What opens |
|---|---|
| “Show my providers” | `/connect` account management |
| “Show my stats” | `/stats` OpenCode activity |
| “Show my usage” or “Show my resets” | `/limits` plan allowances, reset times and seven-day activity |
| “Show my OpenCode limits” | `/usage` OpenCode Go and Console budgets |

The board shows resets in your device’s time zone. OpenCode’s `/limits` and `orchestrino usage` show UTC. Seven-day token totals include cache and count only OpenCode activity. Each provider measures its own subscription across the apps covered by that plan.

| Plan | Where the reading comes from |
|---|---|
| Neon | [Google AI Ultra](https://aistudio.google.com/docs/google-ai-plan-in-other-apps#faq-quota-meter) monthly allowance shared by eligible coding apps |
| GPT | Codex CLI rate limits for the current login |
| Claude | [Claude Code](https://code.claude.com/docs/en/commands#usage) session, weekly and reported model limits |
| Grok | [Grok Build](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/extensions/billing.rs) current usage period through the signed-in client |
| Copilot | [GitHub Copilot](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/plugin/provider/github-copilot.ts) monthly AI credits or premium requests on GitHub.com |

Install the current bridge or lead plugin and reload OpenCode. The plugin uses OpenCode’s active OAuth connections for Google, xAI and GitHub.com. It queries fixed provider endpoints and returns only summaries. Native CLI accounts can differ from OpenCode. Usage checks send no model prompts. Missing data stays unknown if the provider changes an interface, the account needs sign-in or the CLI lacks support. The Claude usage control and several provider endpoints are version-dependent.

Auto checks the model catalog and login metadata. Displayed quotas do not control routing or enforce billing caps. When OpenCode reports a 429 or 402 through its retry hook, Auto temporarily skips that provider for new tasks. It never replays a failed task on another provider. Verify your Claude CLI login and overage settings. Native model selection and search can use metered routes.

## Local work board

Use **Usage & resets** or add `#usage` to your paired board address. Each plan shows its lowest reported remaining allowance and local reset time. Tap it for other windows, source and OpenCode activity. Refresh manually or enable minute updates while the view is visible. Missing balances stay unknown and past resets need a fresh reading. The public demo uses fictional data.

The board is optional. Keep the Linux host awake and connected. Use a modern browser on iOS, Android, Windows, macOS or Linux. Only the host needs the coding tools. Windows hosting is unsupported. macOS hosting is unverified.

**Find** (or `/`) filters by task, workflow or agent. Escape clears the filter. Choose **Move** on an unlocked task to change columns without dragging. **Theme** follows your system unless you choose Dark or Light in this browser. Reduced motion follows your device.

### Start on the host

After setup, start the embedded board on the host.

```sh
orchestrino board
```

Open the single-use link in the terminal and confirm your device. For a new link, run `orchestrino pair` in another terminal on the same machine. Use `orchestrino open` to return to [localhost:4727](http://localhost:4727/). A previous pairing at 127.0.0.1 belongs to that address. Keep pairing links private. Stop with Ctrl+C.

- QR images and background alerts are built in. Save the private address from `orchestrino url --remote` after setting up Tailscale. It contains no invitation.
- For launches, install the [bridge](bridge/README.md), check subscriptions with `orchestrino status` and add `--runner` to the start command.

If you used the old board, visit the original address in the original browser and choose **Import**. It copies cards by ID, skips duplicates and leaves your browser data intact. Browser storage belongs to its [original address](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage).

### Pair a phone

1. Sign in to Tailscale with the same personal account on the host and phone. Use an untagged host with MagicDNS. Check [Tailscale HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates) before enabling it. A public certificate log records your machine’s DNS name.
2. Run `orchestrino remote` for your private address. Restart the board with `orchestrino board --tailscale`. Add `--runner` only if paired devices should be able to launch work.
3. Verify that port 8443 is unused in `tailscale serve status`. In another terminal run `tailscale serve --bg --https=8443 http://127.0.0.1:4727`. Use [Serve](https://tailscale.com/docs/features/tailscale-serve) only. Do not use Funnel or publish the board on the internet.
4. From **Devices** in your paired host browser, choose **Pair a device**. Open the private invitation or scan the optional QR code on your phone, tablet or other computer. Confirm there. Each invitation is valid once for 10 minutes. A new invitation replaces the previous unused code for that address.
5. Use your browser’s **Install** or **Add to Home Screen** action. If the installed app has separate storage, generate another invitation and enter its code in the app. The bell enables alerts. On [iOS and iPadOS 16.4+](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/), open the installed app to request push permission.

Paired devices can read cards and results, spend subscription quota when the runner is enabled, and make decisions. Sessions last 30 days. Revoke a device under **Devices** on the host. To disable sharing, remove only this route with `tailscale serve --https=8443 off` and restart without `--tailscale`. Pairing the board is separate from Codex remote control.

### Follow a task

1. Choose **Usage & resets**. Tap the refresh icon to update readings. The host caches results for 15 seconds. Returning to the app refreshes readings older than a minute.
2. Choose **New task**. Type or dictate using your keyboard. Supported browsers can also use **Dictate** after confirmation. Speech services may process your audio. Review the text before saving.
3. Pick a swarm or arena, a lead and a team. Default uses your saved settings. Auto selects by task. You can explicitly choose two to five workers.
4. **Preview** shows the selected team and why. Choose **Launch** within two minutes to confirm that version of the card. The host checks subscriptions before dispatch. Workers see the title and brief. The lead also sees the proposals. Keep private material out of the brief.
5. Swipe between columns or tap a column name. Each list scrolls independently. The visible board follows live changes. If a task moves out of view, tap the shortcut to find it. One board job runs at a time. A local stop can leave provider work in flight. Interrupted jobs are never automatically replayed.
6. Open the review banner or notification. **Approve** moves a card to Done. **Reject** returns it to To do. The first decision wins. Unanswered reviews expire after 24 hours. History preserves previous runs. A board run cannot read a repository, edit files or run shell commands. Review the output before copying it to your coding client.

### Data and troubleshooting

- The host stores cards, briefs, results, device sessions and push settings in `~/.local/share/orchestrino/board/board.sqlite`, a private local file. It is separate from OpenCode’s own archived sessions. Deleting a card removes its board history. Treat the host and its backups as sensitive.
- Native swarms and arenas appear as read-only cards. Tap one for the reports and lead decision. Complete runs move to Done. Partial or stopped runs appear in Review. Only board proposals require approval. Recent OpenCode sessions are separate activity records.
- **Usage & resets** shows the countdown and local reset time for each reported plan window. The seven-day OpenCode token count is a rolling activity total. Plan resets do not clear it.
- Background alerts are optional and depend on browser support, permissions and connectivity. The browser’s push service delivers an encrypted run ID. Notifications contain no task text. The board also lists pending reviews. No offline edits or cached result pages.
- If a device goes offline, reconnect and check the saved state before launching or deciding again. If an edit conflicts with a newer version, reopen the card. No silent overwrite.
- The public GitHub site is an illustration. It never connects to the private board.

## Voice and maintenance

With `--lead`, use your system dictation shortcut in the normal OpenCode prompt and submit. No slash prefix required. The plugin reads submitted English text and never records audio.

- “Switch to G. P. T., extra high.” or “Make Claude the lead.” The selection stays in this session until changed.
- “Turn on auto routing.” Let the task choose the lead.
- “Run an arena to compare the two layouts.” Keep the current lead or Auto.
- “Have Claude lead a swarm to fix login.” Switch and run the task once.

Start with the request and name the lead you want. The [local rules](core/intent.mjs) recognize common phrasing. Questions like “What does swarm do?” pass through. Use an idle main session. A simple switch submitted with Enter in the terminal runs locally. Other clients may generate a brief acknowledgment.

Test offline with `cargo test --locked --manifest-path native/Cargo.toml`, `bash tests/install.sh` and `bash tests/bridge-install.sh`. The separate client and browser tests use `node --experimental-default-type=module --test tests/*.mjs`. Uninstall with `bash install.sh --remove`, then reload. This preserves edited files, lead preferences and OpenCode session data.
