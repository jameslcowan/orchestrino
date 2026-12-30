# OpenCode Neon

One lead coordinates GPT, Claude and Grok. Only the lead edits files.

| Command | Result |
|---|---|
| `/lead auto` | Choose a lead for each task |
| `/arena` | Compare three independent proposals |
| `/swarm` | Plan together, implement, verify |
| `/council` | Three perspectives and a rebuttal |
| `/audit` | Bugs, privacy risks and missing tests |
| `/research` | Two researchers and a fact check |
| `/delegate` | One specialist |

Connect Google AI Ultra, ChatGPT, Claude Agent and xAI in [OpenCode](https://opencode.ai/docs/providers/). Tested on 2.6.7.

```sh
bash install.sh --lead
opencode reload
```

Start a session with `/lead auto`. Check `/lead status`, rate with `/lead good` or `/lead bad`, or take over with `/lead claude high`.

**Privacy** · Switching leads can send session history to another provider. [Google’s Ultra pilot](https://opencode.ai/docs/providers/#google) permits human review.

[Routing, dictation and uninstall](ROUTING.md)
