# OpenCode Neon

One lead coordinates GPT, Claude and Grok. Only the lead edits files.

| Command | Result |
|---|---|
| `/arena` | Three proposals scored against one rubric |
| `/swarm` | GPT and Claude plan, the lead edits, Grok checks |
| `/council` | Three perspectives and a rebuttal |
| `/audit` | Bugs, privacy risks and missing tests |
| `/research` | Two researchers and a fact check with sources |
| `/delegate` | One specialist, chosen by you or the lead |

Connect Google AI Ultra, ChatGPT, Claude Agent and xAI in [OpenCode](https://opencode.ai/docs/providers/). Tested on 2.6.7.

```sh
git clone https://github.com/jameslcowan/opencode-neon.git
cd opencode-neon
bash install.sh --lead
opencode reload
```

**Switch leads** between tasks with `/lead neon`, `/lead claude`, `/lead gpt` or `/lead grok`. Effort defaults to medium. Try `/lead neon xhigh`, then `/arena JSON or TOML for CLI settings?`

All six commands follow the session model. [`/models`](https://opencode.ai/docs/models/#select) also works and may include metered routes. Omit `--lead` for fixed Neon and Markdown only.

`--claude-search` pins [global search](https://opencode.ai/docs/websearch/#claude-agent) to Claude. Before reinstalling, run `bash install.sh --remove`.

**Privacy** · Switching can share session history with another provider. [Google’s Ultra pilot](https://opencode.ai/docs/providers/#google) permits human review. Plan limits apply.
