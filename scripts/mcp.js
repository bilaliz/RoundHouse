'use strict';
// Starts RoundHouse's MCP server for a coding tool: node scripts/mcp.js (lib/mcp.js, docs/CODING-TOOLS.md).
// ROUNDHOUSE_PORT and ROUNDHOUSE_DATA are needed only when they are set for RoundHouse too.
// stdout carries the protocol and nothing else, so anything printed by mistake goes to stderr.
for (const k of ['log', 'info', 'debug']) console[k] = console.error;
// the last answer is on its way before the program ends (writing to a pipe is not immediate on Windows)
require('../lib/mcp').serve({ input: process.stdin, output: process.stdout, onEnd: () => process.stdout.write('', () => process.exit(0)) });
