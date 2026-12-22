# RoundHouse for other coding tools

The same tools and skill in the open [Agent Plugins](https://agent-plugins.org/specification) layout, for Cursor and any other
tool that reads it: `plugin.json`, `mcp.json` and `skills/`.

## What you see

Six tools from RoundHouse: what is running and how fast, which models fit, start, stop, ask one, and why a start failed. And
a short skill about when a local model is a sensible helper.

## Install

Add this folder as a plugin, the way your tool describes it. A tool that takes MCP servers but no plugins needs only this,
with the full path to the file:

    { "mcpServers": { "roundhouse": { "command": "node", "args": ["<this folder>/roundhouse-mcp.js"] } } }

You need [RoundHouse](https://github.com/bilaliz/RoundHouse), opened once, and Node.js as `node` on your PATH.

## Remove

Remove the plugin, or that entry, in your tool. Nothing else was changed.
