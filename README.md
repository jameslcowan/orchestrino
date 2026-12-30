# Orchestrino

Conduct a team of AI coding agents from one OpenCode prompt. Gemini 4 Neon coordinates GPT, Claude and Grok and handles all edits.

| Command | Result |
|---|---|
| `/arena` | Three proposals scored against one rubric |
| `/swarm` | GPT and Claude plan, Neon edits, Grok checks |
| `/council` | Three perspectives and a rebuttal |
| `/audit` | Bugs, privacy risks and missing tests |
| `/research` | Two researchers and a fact check with sources |
| `/delegate` | One specialist, chosen by you or Neon |

Connect Google AI Ultra, ChatGPT, Claude Agent and xAI in [OpenCode](https://opencode.ai/docs/providers/). Tested on 2.6.7.

```sh
git clone https://github.com/jameslcowan/orchestrino.git
cd orchestrino
bash install.sh
opencode reload
```

Try `/arena JSON or TOML for CLI settings?`

`/research` uses your search provider. To pin [Claude search](https://opencode.ai/docs/websearch/#claude-agent) globally, install with `--claude-search`. Copilot is opt-in via `/delegate copilot …`.

Uninstall with `bash install.sh --remove`, then reload.

**Privacy** · Multiple providers can see code. [Google’s Ultra pilot](https://opencode.ai/docs/providers/#google) permits human review. Plan limits apply.
