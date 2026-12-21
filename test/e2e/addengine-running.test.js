'use strict';
// "Add an engine", way 1, end to end: a server that is already running (test/fake-openai.js) found among the ports of
// this computer, read (GET only), tried with one tiny request only when asked, and saved as a service RoundHouse only
// attaches to. Then its models are in the library, one starts, and a request through RoundHouse's own address reaches
// it. Nothing is sent to it before Try, no sign-in header ever, and an address on another computer is read only after
// the person confirms it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');

const fake = (port, args = []) => new Promise((resolve, reject) => {
  const c = spawn(process.execPath, [path.join(__dirname, '..', 'fake-openai.js'), '--port', String(port), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(c); }); c.once('exit', code => reject(new Error(`the fake server ended (${code})`)));
});
const seen = async port => (await (await fetch(`http://127.0.0.1:${port}/debug/requests`)).json()).requests;

test('a server that is already running: found, read, tried, saved, then used like any service', { timeout: 120000 }, async t => {
  const [port, keyed, empty] = [await freePort(), await freePort(), await freePort()];
  const a = await fake(port, ['--models', 'qwen-tiny,nomic-embed-text', '--owner', 'llamacpp']); t.after(() => a.kill());
  const b = await fake(keyed, ['--key', 'not-a-real-key']); t.after(() => b.kill());
  const hub = await startHub({ engines: ['fake'], env: { ROUNDHOUSE_ADDENGINE_PORTS: `${port},${keyed},${empty}` } });
  t.after(() => hub.stop());

  // found on this computer: only the ones that answer /v1/models with a list
  const f = await hub.api('addengine/found');
  assert.deepStrictEqual(f.found.map(x => [x.address, x.models]), [[`127.0.0.1:${port}`, 2]]);
  assert.deepStrictEqual(f.found[0].sample, ['qwen-tiny', 'nomic-embed-text']);

  // read: its models, a name to start from; GET only
  const r = await hub.api('addengine/server/read', { method: 'POST', body: { address: `localhost:${port}/v1` } });
  assert.strictEqual(r.address, `127.0.0.1:${port}`);
  assert.deepStrictEqual(r.models, [{ id: 'qwen-tiny', kind: 'chat' }, { id: 'nomic-embed-text', kind: 'embedding' }]);
  assert.strictEqual(r.name, `llama.cpp server at ${port}`);
  assert.deepStrictEqual((await seen(port)).map(x => x.method), ['GET', 'GET', 'GET']);   // found, read: /v1/models and /health

  // a key-protected server: said in plain words, and nothing more is sent to it
  await assert.rejects(hub.api('addengine/server/read', { method: 'POST', body: { address: `127.0.0.1:${keyed}` } }), e => e.status === 400 && /asks for a key/.test(e.body.error));
  // nothing answers
  await assert.rejects(hub.api('addengine/server/read', { method: 'POST', body: { address: `127.0.0.1:${empty}` } }), e => e.status === 404 && /Nothing answered/.test(e.body.error));
  // another computer: nothing is sent until the person confirms
  await assert.rejects(hub.api('addengine/server/read', { method: 'POST', body: { address: '192.0.2.7:8000' } }), e => e.status === 409 && e.body.confirm === true && /another computer/.test(e.body.error));
  // not an address RoundHouse takes
  for (const bad of ['https://127.0.0.1:8000', 'user:pw@127.0.0.1:8000', '127.0.0.1', '127.0.0.1:8000/v1?x=1']) await assert.rejects(hub.api('addengine/server/read', { method: 'POST', body: { address: bad } }), e => e.status === 400, bad);

  // Try it: exactly one small request, with no sign-in header and no Origin
  const before = (await seen(port)).length;
  const tr = await hub.api('addengine/server/try', { method: 'POST', body: { address: `127.0.0.1:${port}`, model: 'qwen-tiny' } });
  assert.strictEqual(tr.ok, true); assert.strictEqual(tr.said, 'Hello'); assert.strictEqual(tr.route, '/v1/chat/completions');
  const after = (await seen(port)).slice(before);
  const posts = after.filter(x => x.method === 'POST');
  assert.strictEqual(posts.length, 1);
  assert.deepStrictEqual(posts[0].body, { model: 'qwen-tiny', messages: [{ role: 'user', content: 'Say hello in one word.' }], max_tokens: 8, temperature: 0, stream: false });
  assert.ok(after.every(x => !x.auth && !x.origin && !x.cookie));
  await assert.rejects(hub.api('addengine/server/try', { method: 'POST', body: { address: `127.0.0.1:${port}`, model: 'not-listed' } }), e => e.status === 400);

  // saved: a service RoundHouse attaches to, checked like a shipped plug-in, with the record of the try
  const s = await hub.api('addengine/server/save', { method: 'POST', body: { address: `127.0.0.1:${port}`, name: 'My llama server' } });
  assert.strictEqual(s.engine, 'my-llama-server'); assert.strictEqual(s.verified, true);
  const file = JSON.parse(fs.readFileSync(path.join(hub.data, 'engines', 'my-llama-server.json'), 'utf8'));
  assert.strictEqual(file.kind, 'service');
  assert.deepStrictEqual(file.service.address, { candidates: [`http://127.0.0.1:${port}`], loopback: true });
  assert.strictEqual(file.service.attach, true);
  assert.deepStrictEqual(file.tasks, ['text-generation', 'feature-extraction'], 'its chat model and its embedding model go where they belong');
  assert.deepStrictEqual(file.install.manual, 'It was added as a server that was already running on this computer, so there was nothing to install.');
  assert.match(file.verified.what, /^listed 2 models at 127\.0\.0\.1:\d+\/v1\/models and answered a chat request for qwen-tiny at \/v1\/chat\/completions$/);
  assert.match(file.verified.on, /^\d{4}-\d{2}-\d{2}$/);
  // saved twice: the address is known now
  await assert.rejects(hub.api('addengine/server/save', { method: 'POST', body: { address: `127.0.0.1:${port}`, name: 'Again' } }), e => e.status === 409 && /already answers/.test(e.body.error));
  assert.deepStrictEqual((await hub.api('addengine/found')).found.map(x => x.known), ['My llama server']);
  assert.deepStrictEqual((await hub.api('status')).features.addengine.added, ['my-llama-server']);

  // used like any service: on the Engines page, its models in the library, one starts, a request reaches it
  const e = await waitFor(async () => { const x = (await hub.api('engines')).engines.find(y => y.id === 'my-llama-server'); return x && x.service && x.service.up && x; }, 20000, 'the new engine to answer');
  assert.strictEqual(e.attach, true); assert.strictEqual(e.broken, null);
  const lib = await waitFor(async () => { const l = await hub.api('library/rescan', { method: 'POST', body: {} }); return l.models.some(m => m.repo === 'qwen-tiny') && l; }, 20000, 'its models in the library');
  const model = lib.models.find(m => m.repo === 'qwen-tiny');
  const st = await hub.api('launch', { method: 'POST', body: { engine: 'my-llama-server', model: model.id, values: {}, extra: '', from: 'sheet', cleared: [] } });
  await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === st.instance.id).status === 'ready', 20000, 'ready');
  const ans = await (await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: st.instance.alias, messages: [{ role: 'user', content: 'hi' }], max_tokens: 4 }) })).json();
  assert.strictEqual(ans.choices[0].message.content, 'Hello');
  assert.strictEqual((await seen(port)).filter(x => x.method === 'POST').pop().body.model, 'qwen-tiny');
  await hub.api(`instances/${st.instance.id}/stop`, { method: 'POST' });
  // Stop sent nothing that changes the server (no POST)
  assert.strictEqual((await seen(port)).filter(x => x.method === 'POST').length, 2);
});
