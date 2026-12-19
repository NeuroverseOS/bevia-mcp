# goose recipes for Bevia

Five [goose](https://goose-docs.ai) recipes that use Bevia's tools. Each one starts Bevia's MCP server
(`npx -y @bevia/mcp`) as its only extension and talks to the free Bevia app on your own computer.

| Recipe | What it does |
|---|---|
| `remember-my-project.yaml` | Starts work on a project with a brief of what you already decided, and offers to keep new decisions |
| `what-did-i-decide.yaml` | Asks your own record what you decided about something, and when, with sources |
| `check-it-against-my-record.yaml` | Checks a claim against your notes, documents and AI chats |
| `pick-up-where-i-left-off.yaml` | A brief of where you left off, and one question worth answering next |
| `keep-this-decision.yaml` | Saves a decision into your World, in your words |

## Use one

You need the Bevia app open on the same computer (free, from https://www.bevia.co).

```bash
goose run --recipe what-did-i-decide.yaml --params topic="the pricing page"
```

If Bevia's tools are not paired yet, goose asks you for the port and one-time code Bevia shows under
**Settings → Share your World → Your AI apps → Somewhere else → Show a code**, and pairs once.

Each recipe was checked with `goose recipe validate` on goose 1.64.0 (2026-12-19).
