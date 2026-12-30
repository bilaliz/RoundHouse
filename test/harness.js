'use strict';
// Starts a real RoundHouse on a spare port with its own throw-away data, engine and model folders.
// Nothing touches the user's own data folder, model folders, Startup folder or GitHub.
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');

// A free port that stays free until the test uses it: from 20000 to 31999, below the ports that Windows, Linux and macOS
// hand to every outgoing connection (a port the system picks itself can be given to one a moment later), and never twice.
const givenPorts = new Set();
const canListen = port => new Promise(resolve => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen(port, '127.0.0.1', () => s.close(() => resolve(true))); });
async function freePort() {
  for (let k = 0; k < 200; k++) { const p = 20000 + Math.floor(Math.random() * 12000); if (givenPorts.has(p)) continue; givenPorts.add(p); if (await canListen(p)) return p; }
  throw new Error('no free port from 20000 to 31999');
}

// The smallest GGUF file the library accepts: a header, two metadata values and no tensors.
// more: { context, layers }, written into its metadata as real files have them
function tinyGguf(file, name = 'Tiny Test Model', arch = 'llama', more = {}) {
  const nums = [['context_length', more.context], ['block_count', more.layers]].filter(([, v]) => v);
  const parts = [];
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); parts.push(b); };
  const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); parts.push(b); };
  const str = s => { const b = Buffer.from(s, 'utf8'); u64(b.length); parts.push(b); };
  parts.push(Buffer.from('GGUF')); u32(3); u64(0); u64(2 + nums.length);
  str('general.architecture'); u32(8); str(arch);
  str('general.name'); u32(8); str(name);
  for (const [k, v] of nums) { str(`${arch}.${k}`); u32(4); u32(v); }
  parts.push(Buffer.alloc(64));
  fs.writeFileSync(file, Buffer.concat(parts));
}

// The same with a shape RoundHouse can work out memory from: { name, layers, kvHeads, ctx }; each layer has 32 heads of 128,
// so a token of context takes layers * kvHeads * 512 bytes in full precision (32 layers, 8 heads: 128 KB).
function shapedGguf(file, { name = 'Shaped Test Model', layers = 32, kvHeads = 8, ctx = 131072 } = {}) {
  const parts = []; const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); parts.push(b); }, u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); parts.push(b); };
  const str = s => { const b = Buffer.from(s, 'utf8'); u64(b.length); parts.push(b); };
  const kv = { 'llama.block_count': layers, 'llama.attention.head_count': 32, 'llama.attention.head_count_kv': kvHeads, 'llama.embedding_length': 4096, 'llama.context_length': ctx };
  parts.push(Buffer.from('GGUF')); u32(3); u64(0); u64(2 + Object.keys(kv).length);
  str('general.architecture'); u32(8); str('llama'); str('general.name'); u32(8); str(name);
  for (const [k, v] of Object.entries(kv)) { str(k); u32(4); u32(v); }
  parts.push(Buffer.alloc(64)); fs.writeFileSync(file, Buffer.concat(parts));
}

// engines: names in test/fixtures, or whole plug-ins
// files: { 'updates/releases.json': text, … } written into the data folder before it starts
// ownPort: it finds its port itself, in port.txt, instead of being told by ROUNDHOUSE_PORT (then hub.base and hub.port follow it)
async function startHub({ engines = ['fake'], config = {}, env: extraEnv = {}, accounts = null, files = {}, ownPort = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-e2e-'));
  const data = path.join(dir, 'data'), engDir = path.join(dir, 'engines'), models = path.join(dir, 'models');
  for (const d of [data, engDir, models]) fs.mkdirSync(d, { recursive: true });
  for (const id of engines) {
    const m = typeof id === 'object' ? id : JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `${id}.json`), 'utf8'));
    if (Array.isArray(m.command)) m.command = m.command.map(x => (x === '{script}' ? path.join(__dirname, 'fake-engine.js') : /^\{script:[\w.-]+\}$/.test(x) ? path.join(__dirname, x.slice(8, -1)) : x));
    // "videosOf": the shipped plug-in whose "videos" block this stand-in is driven with, so the shipped blocks are what is tested
    if (m.videosOf) { m.videos = JSON.parse(fs.readFileSync(path.join(ROOT, 'engines', `${m.videosOf}.json`), 'utf8')).videos; delete m.videosOf; }
    fs.writeFileSync(path.join(engDir, `${typeof id === 'object' ? m.id : id}.json`), JSON.stringify(m, null, 2));
  }
  tinyGguf(path.join(models, 'tiny-test-Q4_K_M.gguf'));
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({
    roots: [models], engines: {}, launches: {}, defaults: {}, chat: {},
    updates: { auto: false }, autostart: { startupDir: path.join(dir, 'startup'), models: [] }, community: { on: false, asked: true },
    ...config,
  }, null, 2));
  // marked as scanned already: 30 s after a first start the app looks for engines on the whole computer and tries each one,
  // and a test copy must leave the real ones alone
  fs.writeFileSync(path.join(data, 'engine-scan.json'), JSON.stringify({ at: Date.now(), copies: [] }));
  if (accounts) fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify(accounts));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(data, rel)), { recursive: true }); fs.writeFileSync(path.join(data, rel), text); }
  // engines start from port 17801 (the app's own start at 7801), so a test never takes a port a real model is given
  const env = { ...process.env, ROUNDHOUSE_ENGINE_PORTS: '17801', ...extraEnv, ROUNDHOUSE_DATA: data, ROUNDHOUSE_ENGINES: engDir, ROUNDHOUSE_FAKE_NODE: process.execPath, ROUNDHOUSE_COMFY_FIND: extraEnv.ROUNDHOUSE_COMFY_FIND ?? path.join(dir, 'comfy'), FAKE_SPEED: '0.01' };
  let child = null, log = '', port = 0, base = '';
  // Ready when this hub itself says it is listening: an answer on the port alone could come from another program
  // that took the port first. That port taken is tried again on another port (freePort only says it was free a moment ago).
  // restart() starts it again on the same port and data (after a quit, or after kill() ended it outright).
  const portFile = path.join(data, 'port.txt'), follow = () => { if (ownPort) { port = +fs.readFileSync(portFile, 'utf8'); base = `http://127.0.0.1:${port}`; } };
  const launch = async () => {
    follow(); const own = { ...env }; if (ownPort) delete own.ROUNDHOUSE_PORT; else own.ROUNDHOUSE_PORT = String(port);
    child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env: own, stdio: ['ignore', 'pipe', 'pipe'] });
    const mine = child; let said = '';
    await new Promise((resolve, reject) => {
      const look = d => { log += d; said += d; if (said.includes(`running at ${base}`)) { mine.stdout.off('data', look); resolve(); } };
      mine.stdout.on('data', look); mine.stderr.on('data', d => { log += d; said += d; });
      mine.once('exit', code => reject(Object.assign(new Error(`RoundHouse did not start (code ${code}):\n${said}`), { inUse: /is in use/.test(said) })));
    });
    child.stdout.on('data', d => { log += d; });
  };
  const ended = () => new Promise(r => (child.exitCode != null || child.signalCode != null ? r() : child.once('exit', r)));
  for (let k = 0; ; k++) {
    port = await freePort(); base = `http://127.0.0.1:${port}`; if (ownPort) fs.writeFileSync(portFile, `${port}\n`);
    try { await launch(); break; } catch (e) { if (!e.inUse || k >= 5) throw e; }
  }
  const key = fs.readFileSync(path.join(data, 'launch.key'), 'utf8').trim();
  const api = async (p, { method = 'GET', body } = {}) => {
    const r = await fetch(`${base}/api/${p}`, { method, headers: { 'X-RoundHouse-Key': key, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
    if (!r.ok) { const e = new Error(`${method} /api/${p} → ${r.status}: ${text.slice(0, 300)}`); e.status = r.status; e.body = json; throw e; }
    return json;
  };
  const stop = async () => {
    try { for (const i of (await api('status')).instances || []) await api(`instances/${i.id}/stop`, { method: 'POST' }).catch(() => {}); } catch { /* already down */ }
    child.kill(); await ended();
    // Windows keeps files locked for a moment after a process ends
    for (let i = 0; i < 20; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise(r => setTimeout(r, 250)); } }
  };
  return { get base() { return base; }, get port() { return port; }, follow, key, api, stop, log: () => log, dir, data, restart: launch, exited: ended, kill: async () => { child.kill(); await ended(); } };
}

const waitFor = async (fn, ms = 20000, what = 'condition') => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise(r => setTimeout(r, 100)); }
};

module.exports = { startHub, tinyGguf, shapedGguf, waitFor, freePort };
