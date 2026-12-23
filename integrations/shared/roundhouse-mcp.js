#!/usr/bin/env node
'use strict';
// Starts RoundHouse's MCP server for a coding tool. A plugin is copied into the tool's own folder, away from RoundHouse,
// so this looks for the RoundHouse on this computer and runs its scripts/mcp.js with the same input and output:
//   1. where.json in RoundHouse's data folder, written each time RoundHouse starts (lib/features/where.js)
//   2. the RoundHouse this file is part of, when the plugin is used straight from its folder
//   3. the places the installers use
// When there is none it still answers as a server, and each tool says how to get RoundHouse.
// It reads no key: scripts/mcp.js does that itself, each time it needs it.
// The one source is integrations/shared/; node scripts/build-integrations.js copies it into each plugin.
const fs = require('fs');
const os = require('os');
const path = require('path');

const PAGE = 'https://github.com/bilaliz/RoundHouse';
const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };

// the same rule as lib/platform.js
function dataFolder(env, system, home) {
  if (env.ROUNDHOUSE_DATA) return path.resolve(env.ROUNDHOUSE_DATA.replace(/^~(?=[\\/]|$)/, home));
  if (system === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'RoundHouse');
  if (system === 'darwin') return path.join(home, 'Library', 'Application Support', 'RoundHouse');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'roundhouse');
}

function installPlaces(env, system, home) {
  if (system === 'win32') return [path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'RoundHouse')];
  if (system === 'darwin') return ['/Applications', path.join(home, 'Applications')].map(d => path.join(d, 'RoundHouse.app', 'Contents', 'Resources', 'app'));
  return ['/opt/roundhouse'];
}

// { script, node, port } of the RoundHouse to use, or { why } in words for the person.
function find({ env = process.env, system = process.platform, home = os.homedir(), here = __dirname, places = installPlaces(env, system, home) } = {}) {
  let note = null;
  try { note = JSON.parse(fs.readFileSync(path.join(dataFolder(env, system, home), 'where.json'), 'utf8')); } catch { /* never started, or an older one */ }
  const roots = [note && typeof note.root === 'string' && path.isAbsolute(note.root) ? note.root : null, path.resolve(here, '..', '..'), ...places].filter(Boolean);
  let old = false;
  for (const root of roots) {
    if (!isFile(path.join(root, 'server.js')) || !isFile(path.join(root, 'lib', 'installed.js'))) continue;
    const script = path.join(root, 'scripts', 'mcp.js');
    if (!isFile(script)) { old = true; continue; }
    const mine = !!note && root === note.root;
    const node = [mine && typeof note.node === 'string' ? note.node : null, path.join(root, 'node', system === 'win32' ? 'node.exe' : path.join('bin', 'node'))].find(n => n && isFile(n)) || process.execPath;
    if (node === process.execPath && +process.versions.node.split('.')[0] < 24) return { why: `RoundHouse needs Node.js 24 or later, and this tool started ${process.version}. Install a newer one from nodejs.org, then start this tool again.` };
    return { script, node, port: mine && Number.isInteger(note.port) ? note.port : null };
  }
  return { why: old
    ? 'The RoundHouse on this computer is too old for this. Open it, update it in Settings, then start this tool again.'
    : `RoundHouse was not found on this computer. It runs AI models here, on your own hardware. Get it at ${PAGE}, open it once, then start this tool again.` };
}

const none = { type: 'object', properties: {} };
const text = description => ({ type: 'string', description });
const TOOLS = [
  ['roundhouse_status', 'What RoundHouse is running on this computer, how fast, and how much memory is left.', none],
  ['roundhouse_models', 'The local models on this computer and whether each fits in memory.', none],
  ['roundhouse_start', 'Start a local model. Ask the person first.', { type: 'object', properties: { model: text('Name or id of the model') }, required: ['model'] }],
  ['roundhouse_stop', 'Stop a running local model. Ask the person first.', { type: 'object', properties: { model: text('Name or id of the running model') }, required: ['model'] }],
  ['roundhouse_ask', 'Ask a running local model one question and get its answer.', { type: 'object', properties: { prompt: text('Everything the model needs to know') }, required: ['prompt'] }],
  ['roundhouse_why', 'Why a local model did not start.', none],
].map(([name, description, inputSchema]) => ({ name, description, inputSchema }));

// The server for when there is no RoundHouse to run. "look" is asked again at each call, so the answer stays true.
function answer(message, look) {
  const { id, method, params } = message || {};
  if (id === undefined || id === null || typeof method !== 'string') return null;      // a notification, or an answer to nothing
  const ok = result => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({ protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'roundhouse', version: '0' } });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS });
  if (method === 'tools/call') {
    if (!TOOLS.some(t => t.name === (params && params.name))) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'There is no such tool.' } };
    const say = look().why || 'RoundHouse is on this computer now. Start this tool again to use it.';
    return ok({ content: [{ type: 'text', text: say }], isError: true });
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `${method} is not offered here.` } };
}

function main() {
  const found = find();
  if (found.why) {
    require('readline').createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return;
      let message; try { message = JSON.parse(line); } catch { process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'That line is not JSON.' } })}\n`); return; }
      const reply = answer(message, find); if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    });
    return;
  }
  const env = { ...process.env }; if (!env.ROUNDHOUSE_PORT && found.port) Object.assign(env, { ROUNDHOUSE_PORT: String(found.port), ROUNDHOUSE_PORT_NOTED: '1' });   // noted: RoundHouse may change it later
  const child = require('child_process').spawn(found.node, [found.script], { stdio: 'inherit', env, windowsHide: true });
  child.once('error', e => { console.error(`RoundHouse's tools could not start: ${e.message}`); process.exitCode = 1; });
  child.once('exit', code => { process.exit(code == null ? 1 : code); });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { child.kill(); });
}

module.exports = { find, answer, dataFolder, TOOLS };
if (require.main === module) main();
