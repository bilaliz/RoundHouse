'use strict';
// Starts a real RoundHouse on a spare port with its own throw-away data, engine and model folders.
// Nothing touches the user's own data folder, model folders, Startup folder or GitHub.
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });

// The smallest GGUF file the library accepts: a header, two metadata values and no tensors.
function tinyGguf(file, name = 'Tiny Test Model', arch = 'llama') {
  const parts = [];
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); parts.push(b); };
  const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); parts.push(b); };
  const str = s => { const b = Buffer.from(s, 'utf8'); u64(b.length); parts.push(b); };
  parts.push(Buffer.from('GGUF')); u32(3); u64(0); u64(2);
  str('general.architecture'); u32(8); str(arch);
  str('general.name'); u32(8); str(name);
  parts.push(Buffer.alloc(64));
  fs.writeFileSync(file, Buffer.concat(parts));
}

// files: { 'updates/releases.json': text, … } written into the data folder before it starts
async function startHub({ engines = ['fake'], config = {}, env: extraEnv = {}, accounts = null, files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-e2e-'));
  const data = path.join(dir, 'data'), engDir = path.join(dir, 'engines'), models = path.join(dir, 'models');
  for (const d of [data, engDir, models]) fs.mkdirSync(d, { recursive: true });
  for (const id of engines) {
    const m = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `${id}.json`), 'utf8'));
    m.command = m.command.map(x => (x === '{script}' ? path.join(__dirname, 'fake-engine.js') : x));
    fs.writeFileSync(path.join(engDir, `${id}.json`), JSON.stringify(m, null, 2));
  }
  tinyGguf(path.join(models, 'tiny-test-Q4_K_M.gguf'));
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({
    roots: [models], engines: {}, launches: {}, defaults: {}, chat: {},
    updates: { auto: false }, autostart: { startupDir: path.join(dir, 'startup'), models: [] }, community: { on: false, asked: true },
    ...config,
  }, null, 2));
  if (accounts) fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify(accounts));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(data, rel)), { recursive: true }); fs.writeFileSync(path.join(data, rel), text); }
  const port = await freePort();
  const env = { ...process.env, ...extraEnv, ROUNDHOUSE_DATA: data, ROUNDHOUSE_ENGINES: engDir, ROUNDHOUSE_PORT: String(port), ROUNDHOUSE_FAKE_NODE: process.execPath, FAKE_SPEED: '0.01' };
  let child = null, log = '';
  const base = `http://127.0.0.1:${port}`;
  // started again on the same port and data (after a quit, or after kill() ended it outright): restart()
  const launch = async () => {
    child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
    for (let i = 0; ; i++) {
      try { const r = await fetch(`${base}/api/ping`); if (r.ok) break; } catch { /* not yet */ }
      if (child.exitCode != null || i > 100) throw new Error(`RoundHouse did not start:\n${log}`);
      await new Promise(r => setTimeout(r, 100));
    }
  };
  const ended = () => new Promise(r => (child.exitCode != null || child.signalCode != null ? r() : child.once('exit', r)));
  await launch();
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
  return { base, port, key, api, stop, log: () => log, dir, data, restart: launch, exited: ended, kill: async () => { child.kill(); await ended(); } };
}

const waitFor = async (fn, ms = 20000, what = 'condition') => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise(r => setTimeout(r, 100)); }
};

module.exports = { startHub, tinyGguf, waitFor, freePort };
