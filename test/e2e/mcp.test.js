'use strict';
// The MCP server as a coding tool runs it: a process of its own, talking to a RoundHouse that opens and closes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { startHub, waitFor } = require('../harness');

test('status, start with progress, ask, stop, why; RoundHouse closed and opened again', { timeout: 120000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-mcp-')); const file = path.join(dir, 'reply.txt'); const script = s => fs.writeFileSync(file, s);
  script('<<STEPS>>[{"think":"hm","text":"Paris, I think."}]');
  const hub = await startHub({ env: { FAKE_REPLY_FILE: file } });
  const p = spawn(process.execPath, [path.join(__dirname, '../../scripts/mcp.js')], { env: { ...process.env, ROUNDHOUSE_PORT: String(hub.port), ROUNDHOUSE_DATA: hub.data }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(async () => { p.kill(); await hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  let out = '', err = ''; const got = []; let buf = ''; p.stdout.on('data', c => { out += c; buf += c; const l = buf.split('\n'); buf = l.pop(); l.forEach(x => got.push(JSON.parse(x))); }); p.stderr.on('data', c => { err += c; });
  let n = 1; const send = m => p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const ask = async (method, params, ms = 60000) => { const id = n++; send({ id, method, params }); return waitFor(async () => got.find(m => m.id === id), ms, method); };
  const call = async (name, args = {}, more = {}) => (await ask('tools/call', { name, arguments: args, ...more })).result;

  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }); send({ method: 'notifications/initialized' });
  let r = await call('roundhouse_status'); assert.strictEqual(r.isError, false); assert.match(r.content[0].text, /No model is running/); assert.deepStrictEqual(r.structuredContent.running, []);
  r = await call('roundhouse_models'); const m = r.structuredContent.models[0]; assert.match(r.content[0].text, /fits in memory, on Fake engine/);
  r = await call('roundhouse_ask', { prompt: 'x' }); assert.strictEqual(r.isError, true); assert.ok(r.content[0].text.includes(`Start one with roundhouse_start first, for example "${m.name}"`), r.content[0].text);
  r = await call('roundhouse_start', { model: 'nothing' }); assert.strictEqual(r.isError, true); assert.match(r.content[0].text, /Open Models/);

  r = await call('roundhouse_start', { model: m.name }, { _meta: { progressToken: 'p1' } }); assert.match(r.content[0].text, /^Started\. /, r.content[0].text); assert.strictEqual(r.structuredContent.running.state, 'ready');
  const steps = got.filter(x => x.method === 'notifications/progress').map(x => x.params); assert.ok(steps.length && steps.every((s, i) => s.progressToken === 'p1' && (!i || s.progress > steps[i - 1].progress)), JSON.stringify(steps)); assert.match(steps[0].message, /^Loading /);

  r = await call('roundhouse_ask', { prompt: 'Capital of France?', system: 'Be short.' }); assert.match(r.content[0].text, /^From .+, a model running on this computer\. Check it before relying on it\.\n\nParis, I think\.$/); assert.strictEqual(r.structuredContent.answer, 'Paris, I think.');
  const port = (await hub.api('status')).instances.find(i => i.status === 'ready').port; const sent = (await (await fetch(`http://127.0.0.1:${port}/debug/body`)).json()).last; assert.strictEqual(sent.max_tokens, 2048); assert.deepStrictEqual(sent.messages.map(x => x.role), ['system', 'user']);
  script('half an <<CUT>>'); r = await call('roundhouse_ask', { prompt: 'x' }); assert.match(r.content[0].text, /not complete.*\n\nhalf/s);

  // a call the tool gave up on gets no answer, and the engine stops writing
  script(`<<SLOW:200>>\n${'word '.repeat(200)}`); const id = n++; send({ id, method: 'tools/call', params: { name: 'roundhouse_ask', arguments: { prompt: 'x' }, _meta: { progressToken: 'p2' } } });
  await waitFor(async () => got.find(x => x.params && x.params.progressToken === 'p2'), 10000, 'the answer to begin'); send({ method: 'notifications/cancelled', params: { requestId: id } });
  await ask('ping'); await new Promise(x => setTimeout(x, 1500)); assert.ok(!got.some(x => x.id === id));

  r = await call('roundhouse_stop', { model: 'other' }); assert.strictEqual(r.isError, true); r = await call('roundhouse_stop', { model: m.name }); assert.match(r.content[0].text, /^Stopped /);
  r = await call('roundhouse_why'); assert.strictEqual(r.isError, true); assert.match(r.content[0].text, /No model has failed/);

  await hub.api('engines/fake/defaults', { method: 'POST', body: { values: {}, extra: '--crash-at-start 3' } });
  r = await call('roundhouse_start', { model: m.id }); assert.strictEqual(r.isError, true); assert.match(r.content[0].text, /did not start on/);
  r = await call('roundhouse_why'); assert.strictEqual(r.isError, false, r.content[0].text); assert.match(r.content[0].text, /invalid magic number/);

  const key = hub.key; await hub.kill(); r = await call('roundhouse_status'); assert.match(r.content[0].text, /^RoundHouse is not running\. /);
  await hub.restart(); r = await call('roundhouse_status'); assert.strictEqual(r.isError, false, r.content[0].text);
  // another program on the port never gets the key
  fs.renameSync(path.join(hub.data, 'launch.key'), path.join(hub.data, 'kept')); fs.writeFileSync(path.join(hub.data, 'launch.key'), 'f'.repeat(64));
  r = await call('roundhouse_status'); assert.strictEqual(r.isError, true); assert.match(r.content[0].text, /not the RoundHouse of this user/); fs.renameSync(path.join(hub.data, 'kept'), path.join(hub.data, 'launch.key'));

  for (const k of [key, hub.key]) assert.ok(!out.includes(k) && !err.includes(k), 'the key is never told');
  assert.strictEqual(err, ''); const end = new Promise(x => p.on('exit', x)); p.stdin.end(); assert.strictEqual(await end, 0);
});
