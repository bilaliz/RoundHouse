'use strict';
// The plugins for coding tools against a real RoundHouse, and, where Claude Code or Codex is on this computer, in the
// tool itself: checked, its own tests run, added and installed. Each tool gets a new, empty home, so the person's own
// settings are neither read nor changed. No sign-in and no model is involved.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { registerHooks } = require('module');
const { pathToFileURL } = require('url');
const { spawn, spawnSync } = require('child_process');
const { startHub, waitFor } = require('../harness');
const platform = require('../../lib/platform');
const ROOT = path.join(__dirname, '..', '..');
const scratch = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-tools-')); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })); return d; };

test('an installed copy of the launcher finds the RoundHouse that runs', async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  const file = path.join(hub.data, 'where.json'); await waitFor(() => fs.existsSync(file), 10000, 'where.json');
  const text = fs.readFileSync(file, 'utf8'), where = JSON.parse(text);
  assert.deepEqual(Object.keys(where), ['root', 'node', 'version', 'port', 'pid']); assert.equal(where.port, hub.port); assert.ok(platform.samePath(path.resolve(where.root), ROOT)); assert.ok(!text.includes(hub.key));

  const copy = path.join(scratch(t), 'cache', 'x', 'roundhouse-mcp.js'); fs.mkdirSync(path.dirname(copy), { recursive: true }); fs.copyFileSync(path.join(ROOT, 'integrations', 'codex', 'roundhouse-mcp.js'), copy);
  const env = { ...process.env, ROUNDHOUSE_DATA: hub.data }; delete env.ROUNDHOUSE_PORT;
  const child = spawn(process.execPath, [copy], { env, stdio: ['pipe', 'pipe', 'pipe'] }); t.after(() => child.kill());
  let out = '', err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
  const ask = async (id, method, params) => { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); return waitFor(() => out.split('\n').slice(0, -1).map(l => JSON.parse(l)).find(m => m.id === id), 15000, `${method} (${err})`); };
  const hello = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }); assert.ok(hello.result.capabilities.tools);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const { result: { tools } } = await ask(2, 'tools/list', {});
  assert.deepEqual(tools.map(x => x.name).sort(), ['roundhouse_ask', 'roundhouse_models', 'roundhouse_start', 'roundhouse_status', 'roundhouse_stop', 'roundhouse_why']);
  const said = await ask(3, 'tools/call', { name: 'roundhouse_status', arguments: {} });
  assert.ok(!said.result.isError, JSON.stringify(said)); assert.match(said.result.content[0].text, /No model is running/); assert.match(said.result.content[0].text, new RegExp(`:${hub.port}\\b`));
  assert.ok(!(out + err).includes(hub.key));
  const ended = new Promise(r => child.once('exit', r)); child.stdin.end(); await ended;
});

// The panel's own code (hooks/api.ts and words.ts), given the files and the network of this computer in place of Claude
// Code's, against the real tools API. How it is drawn is tested by the plugin's own tests.
test('the Claude Code panel reads, starts, asks and stops in a real RoundHouse', async t => {
  registerHooks({ resolve: (what, at, next) => next(/^\.\/\w+$/.test(what) && /integrations.claude-code.hooks/.test(at.parentURL || '') ? `${what}.ts` : what, at) });
  const load = f => import(pathToFileURL(path.join(ROOT, 'integrations', 'claude-code', 'hooks', f)).href);
  const api = await load('api.ts'), words = await load('words.ts');
  const hub = await startHub(); t.after(() => hub.stop());
  await waitFor(() => fs.existsSync(path.join(hub.data, 'where.json')), 10000, 'where.json');
  const sent = [];
  const $ = {
    env: { get: async k => ({ ROUNDHOUSE_DATA: hub.data })[k] }, fs: { read: async p => fs.readFileSync(p, 'utf8') },
    http: { fetch: async (url, { timeoutMs, ...o } = {}) => { assert.ok(url.startsWith(`${hub.base}/`), 'only the RoundHouse of this test is asked'); sent.push({ url, key: (o.headers || {})['X-RoundHouse-Key'] }); const r = await fetch(url, { ...o, signal: AbortSignal.timeout(timeoutMs) }); return { ok: r.ok, status: r.status, text: await r.text() }; } },
  };
  const see = async state => waitFor(async () => { const v = await api.look($); assert.equal(v.kind, 'open', JSON.stringify(v)); return v.summary.running.some(r => r.state === state) && v; }, 20000, state);

  let v = await api.look($); assert.equal(v.kind, 'open', JSON.stringify(v)); assert.ok(v.summary.memory.totalMb > 0); assert.equal(words.statusText(v), undefined);
  const [m] = words.startable(v.summary); assert.match(m.name, /tiny-test/i); assert.match(words.asText(v), /No model is running\./);

  await api.start($, m.id, m.engineId); v = await see('ready');
  const [r] = v.summary.running; assert.match(words.statusText(v), /tiny-test/i); assert.deepEqual(words.startable(v.summary), []);
  assert.ok(await api.ask($, r.name, 'hi'));
  await api.stop($, r.id); v = await api.look($); assert.equal(words.statusText(v), undefined); assert.equal(words.startable(v.summary).length, 1);
  await assert.rejects(api.stop($, 'nope'), /not running any more/);

  await hub.api('engines/fake/defaults', { method: 'POST', body: { values: {}, extra: '--crash-at-start 3' } });
  await api.start($, m.id, m.engineId); v = await see('failed'); assert.ok(v.summary.running[0].why); assert.match(words.asText(v), /Failed with .+\. ./);
  assert.ok(sent.every(x => x.url.startsWith(`${hub.base}/`) && !x.url.includes(hub.key))); assert.ok(sent.some(x => x.key === hub.key)); assert.ok(sent.filter(x => /\/api\/ping|\/v1\//.test(x.url)).every(x => !x.key));
  assert.ok(!JSON.stringify(v).includes(hub.key));
  await hub.kill(); assert.equal((await api.look($)).kind, 'closed');
});

// Runs a tool with a new home and nothing of this session's own settings or sign-ins.
function tool(name, home) {
  const exe = (platform.WIN ? ['.exe', '.cmd'] : ['']).map(e => platform.onPath(name + e)).find(Boolean); if (!exe) return null;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|CODEX|OPENAI|AI_AGENT)/i.test(k)));
  Object.assign(env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  fs.mkdirSync(env.CODEX_HOME, { recursive: true });
  const viaShell = platform.WIN && /\.(cmd|bat)$/i.test(exe), quote = s => (viaShell ? `"${s}"` : s);
  return (...args) => { const r = spawnSync(quote(exe), args.map(quote), { cwd: home, env, shell: viaShell, encoding: 'utf8', timeout: 60000, windowsHide: true }); assert.equal(r.status, 0, `${name} ${args.join(' ')}\n${r.stdout}\n${r.stderr}`); return r.stdout + r.stderr; };
}
const PLUGIN = path.join(ROOT, 'integrations', 'claude-code');

test('Claude Code takes the plugin, and the plugin passes its own tests', t => {
  const claude = tool('claude', scratch(t)); if (!claude) return t.skip('Claude Code is not on this computer');
  assert.match(claude('plugin', 'validate', PLUGIN), /Validation passed/); assert.match(claude('plugin', 'validate', ROOT), /Validation passed/);
  assert.match(claude('plugin', 'test', PLUGIN), /\b0 fail\b/);
  claude('plugin', 'marketplace', 'add', ROOT); claude('plugin', 'install', 'roundhouse@roundhouse'); assert.match(claude('plugin', 'list'), /roundhouse@roundhouse/);
  claude('plugin', 'uninstall', 'roundhouse@roundhouse'); claude('plugin', 'marketplace', 'remove', 'roundhouse'); assert.doesNotMatch(claude('plugin', 'list'), /roundhouse@roundhouse/);
});

test('Codex takes the plugin and lists its server', t => {
  const codex = tool('codex', scratch(t)); if (!codex) return t.skip('Codex is not on this computer');
  codex('plugin', 'marketplace', 'add', ROOT); codex('plugin', 'add', 'roundhouse@roundhouse');
  assert.match(codex('plugin', 'list'), /roundhouse@roundhouse\s+installed, enabled/); assert.match(codex('mcp', 'list'), /roundhouse\s+node\s+\.\/roundhouse-mcp\.js/);
  codex('plugin', 'remove', 'roundhouse@roundhouse'); codex('plugin', 'marketplace', 'remove', 'roundhouse'); assert.doesNotMatch(codex('mcp', 'list'), /roundhouse-mcp/);
});
