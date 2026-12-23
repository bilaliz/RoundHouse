# RoundHouse inside coding tools

A person who works in Claude Code, Codex, Hermes or an editor should see and use RoundHouse there, without changing window.
Three things, in this order of value:

1. **See it.** What is running, how fast, how much memory is left, in the tool's own screen style.
2. **Use it.** Start and stop a model, and let the tool's assistant hand small jobs to a model on this computer.
3. **Run on it.** Use a local model as the tool's own model, for one session, without touching the tool's normal set-up.

## Parts

| Part | Where | What |
|---|---|---|
| Tools API | `lib/features/codingtools.js` | A small JSON API for panels and bridges (below) |
| MCP server | `lib/mcp.js`, `scripts/mcp.js` | A stdio MCP server without dependencies; works in every tool that takes MCP servers. Also offers a panel (MCP Apps) to tools that can draw one |
| Responses format | `lib/features/responses.js` | `/v1/responses` for every engine, translated to chat completions when the engine has no such address (Codex speaks only this) |
| Claude Code | `integrations/claude-code/` | A plugin: panel, status line, `/roundhouse`, the MCP server, one skill |
| Codex | `integrations/codex/` | A plugin: the MCP server, one skill; a model provider given at start |
| Hermes | `integrations/hermes/` | Two plugins, because Hermes loads model providers apart: a page, a status bar item, `/roundhouse`, the same six tools as native Hermes tools and one skill; and RoundHouse as a model provider |
| Any other tool | `integrations/agent-plugin/` | The open Agent Plugins layout (`plugin.json`, `mcp.json`, `skills/`) |
| Coding tools page | `public/features/codingtools.js` | Finds the tools on this computer. Connect, Disconnect, Open with a local model |

Marketplace files at the root of the repository point at these folders: `.claude-plugin/marketplace.json` (Claude Code) and
`.agents/plugins/marketplace.json` (Codex).

## Tools API

On RoundHouse's own address, with the same key and the same guard as the rest of `/api`. A bridge reads the key from
`launch.key` in the data folder each time it needs it. **The key is never written into another tool's settings, never put on a
command line, never logged and never given to a model.** The port is `ROUNDHOUSE_PORT`, else the one RoundHouse wrote
down in `where.json` when it started or when Settings changed it, else 7777; the data folder is found the way
the app finds it (`ROUNDHOUSE_DATA` for tests).

`GET /api/tools/summary`

```json
{ "app": { "version": "0.1.0", "url": "http://127.0.0.1:7777" },
  "memory": { "gpu": { "name": "24 GB graphics card", "usedMb": 7100, "totalMb": 24576, "busy": 0 }, "ram": { "usedMb": 24000, "totalMb": 65536 } },
  "running": [ { "id": "i1", "model": "Aurora-8B", "modelId": "ab12", "engine": "llama.cpp", "engineId": "llama-cpp", "state": "ready", "sinceMs": 60000, "tps": 64.6, "context": 8192, "name": "aurora-8b", "why": null } ],
  "models": [ { "id": "ab12", "name": "Aurora-8B", "engine": "llama.cpp", "engineId": "llama-cpp", "kind": "chat", "sizeMb": 5400, "fit": "fits", "lastTps": 64.6, "running": true,
                "context": 8192, "onDemandContext": 8192, "maxContext": 131072 } ] }
```

`state`: `starting`, `ready`, `failed`, `stopped`. `fit`: `fits`, `partly`, `no`, `unknown`. `name` is what goes in `"model"` at
`/v1`. `gpu` is `null` when there is none. A value that is not known is `null`, never a guess.

Each model has three context lengths, in tokens. They are read from settings and files; no engine is started or asked.

- `context`: what `POST /api/tools/start` would give it now, from the settings it would start with, else the engine's own
  default. `null` when neither names one; the engine then mostly uses the model's own limit.
- `onDemandContext`: the same for a request to `/v1` that has to load the model first. Load on demand goes by the engine order in
  Settings and by presets made for the model, so it can differ. `null` also when load on demand is off.
- `maxContext`: what the model was trained for, from its file.

A tool that needs the length before a model runs takes the running one's `context`, else `onDemandContext` (for a chat through
`/v1`), else `context`, else `maxContext`.

`POST /api/tools/start` `{ "model": "<id or name>", "engine": "<id>", "waitMs": 0 }` → `{ "running": <one item of running> }`
`POST /api/tools/stop` `{ "id": "<running id>" }` → `{ "ok": true }`
Errors: `{ "error": "<one plain sentence, with what to do next>" }` and a 4xx status. A model starts with the settings it would
start with from Home. Nothing here installs, downloads, deletes or changes a setting; for those the answer names the page to open.

## MCP tools

Few, because every tool description costs the person context: `roundhouse_status`, `roundhouse_models`, `roundhouse_start`,
`roundhouse_stop`, `roundhouse_ask` (one question to a local model, answer back), `roundhouse_why` (why a start failed).
When RoundHouse is not running, each answers with how to start it, never with a stack trace.

## Rules

- Connecting is the person's press of a button. It shows what will be added, uses the tool's own command, and Disconnect takes away
  exactly that. A tool's normal model and sign-in are never changed.
- Follow `docs/DESIGN.md` for RoundHouse's own page; inside another tool, use that tool's own parts and colours.
- Tests never touch the person's own `~/.claude`, `~/.codex`, Hermes or editor folders: they use a new, empty home
  (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `HERMES_HOME`).
