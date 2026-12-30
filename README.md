# Orchestrino

Conduct a team of AI coding agents from one prompt. Choose who leads or let the task decide.

**First supported host** · OpenCode 2.6.7

```sh
bash install.sh --lead
opencode reload
```

| Say or type | Shortcut |
|---|---|
| Show my leads | `/leads` |
| Switch to Copilot | `/lead copilot` |
| Turn on auto routing | `/lead auto` |
| Run an arena to compare two designs | `/arena` |
| Have Claude lead a swarm to fix login | `/swarm` with Claude selected |
| Show my resets | `/limits` |

Connect accounts with `/connect`. The default panel uses GPT, Claude and Grok. Switching providers can share session history and consume plan credits.

[Setup and workflows](ROUTING.md) · [Portable routing core](core/README.md)
