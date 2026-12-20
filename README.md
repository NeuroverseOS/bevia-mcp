# @bevia/mcp

Private AI memory from your own notes, documents and AI chats, kept on your computer. Connect any AI app that speaks
MCP (Claude Desktop, Claude Code, Cursor, VS Code, LM Studio and others) to **Bevia on your computer**: your AI asks
your memory and gets context back with the source and date of every piece. It never gets the whole World.

Bevia is a free desktop app (Mac and Windows). It reads what you point it at (folders, documents, an Obsidian vault,
your AI chats) and keeps the meaning as a personal knowledge base, a local-first second brain, each piece linked to
where it came from.

You need the free Bevia app from [bevia.co](https://bevia.co), open on the same computer.

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-neuroverseos-bevia-mcp-e7129820/badge.svg)](https://www.tensorblock.co/mcp/servers/github-neuroverseos-bevia-mcp-e7129820)

[![Bevia MCP server on Glama](https://glama.ai/mcp/servers/NeuroverseOS/bevia-mcp/badges/score.svg)](https://glama.ai/mcp/servers/NeuroverseOS/bevia-mcp)

## Try it on Glama

Bevia's listing on Glama, https://glama.ai/mcp/servers/NeuroverseOS/bevia-mcp, lets you browse its tools and quality
score before you install anything, and test the server online with the
[MCP Inspector](https://glama.ai/mcp/inspector). Answers need the Bevia app on your computer.

## Add it to your AI app

Add an MCP server that runs:

```
npx -y @bevia/mcp
```

For example, in an app that uses an `mcpServers` config file:

```json
{
  "mcpServers": {
    "bevia": { "command": "npx", "args": ["-y", "@bevia/mcp"] }
  }
}
```

(Some AI apps, like Claude Desktop, Cursor and LM Studio, can be connected from inside Bevia with one button, with
no code. Use this package for any other app.)

In Claude Code, install it as a plugin:

```
/plugin install bevia --marketplace NeuroverseOS/bevia-mcp
```

## Pair it once

1. In Bevia, open **Settings → Share your World → Your AI apps** and open **Somewhere else → Another app: pair it with a one-time code**.
2. Choose how long the key lasts (1, 7, 30 or 90 days) and what the app may do, then press **Show a code**.
3. In your AI app, ask it to connect to Bevia. It calls `bevia_pair` and asks you for the **port** and **code** on the
   card.

Or pair from a terminal instead:

```
npx @bevia/mcp pair <port> <code>
```

The code works once. The key is saved in `~/.bevia/mcp.json`, readable only by you.

## What your AI can do

| Tool | What it does |
|---|---|
| `bevia_pair` | Connects this AI app to Bevia with the port and code Bevia shows. |
| `bevia_ask` | Asks your World a question. Answers come with their sources. |
| `bevia_brief` | A short brief before starting work on something. |
| `bevia_check` | Does your record back up a claim, or push back? |
| `bevia_coach` | One question worth answering next. |
| `bevia_keep` | Keeps a note, or a chat, in your World. |
| `bevia_status` | Is Bevia open, which World is it, and how far has reading got? |

Bevia decides what each tool returns; this package only carries the messages.

## Good to know

- It talks only to `127.0.0.1`, the Bevia app on your own computer. Nothing goes to a server of ours.
- Before it sends its key, the program on Bevia's port has to prove it is the Bevia that gave the key (it answers a
  fresh random value that only that Bevia can answer). Another program sitting on the port gets nothing.
- No account, no payment, no API key. By default, asking makes no AI call on Bevia's side: your AI app writes the
  answer from what Bevia returns. Inside the app, Bevia reads with the AI you choose, a model on your computer or your
  own key.
- The key ends on the date you chose. Renew it, or turn it off, in **Settings → Share your World → Keys**. When a key stops working, the
  package says so and offers `bevia_pair` again.
- Each World pairs its own apps. If Bevia has a different World open, pair again from that World.

MIT licensed.
