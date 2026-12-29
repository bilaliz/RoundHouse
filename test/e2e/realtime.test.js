'use strict';
// Live voice at /v1/realtime: the connection goes to the model that talks live and nowhere else, keys stay here, and a page of
// another website is refused. The stand-in answers every message with what it was asked and what it was given at the start.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { startHub, waitFor } = require('../harness');

async function setup(t, env) {
  const hub = await startHub({ engines: ['fake'], env }); t.after(() => hub.stop()); const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await waitFor(async () => (await hub.api('status')).instances.some(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready'); await waitFor(async () => instance.id in (await hub.api('status')).features.hearing, 20000, 'what it can');
  const status = async () => (await hub.api('status')).features;
  // the answer to a try to connect: its number, and the reason when it is refused
  const knock = (path, headers = {}) => new Promise((ok, no) => { const r = http.request({ host: '127.0.0.1', port: hub.port, path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', ...headers } });
    r.on('upgrade', (x, s) => { s.destroy(); ok({ code: 101 }); }); r.on('response', x => { let b = ''; x.on('data', d => { b += d; }).on('end', () => ok({ code: x.statusCode, says: JSON.parse(b).error.message })); }); r.on('error', no); r.end(); });
  return { hub, instance, status, knock };
}

test('a live conversation goes through as it is, and only to a model that talks', { timeout: 60000 }, async t => {
  const H = await setup(t, { FAKE_AUDIO_IN: 'live' }); assert.equal((await H.status()).hearing[H.instance.id], 'live');
  const ws = new WebSocket(`ws://127.0.0.1:${H.hub.port}/v1/realtime?model=${encodeURIComponent(H.instance.alias)}&duplex=1`, ['realtime', 'openai-insecure-api-key.secret']); const got = []; let wake;
  ws.onmessage = e => { got.push(JSON.parse(e.data)); if (wake) wake(); }; const next = async n => { while (got.length < n) await new Promise(r => { wake = r; }); return got[n - 1]; };
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = e => no(e.error || new Error('not opened')); }); assert.equal(ws.protocol, 'realtime');
  const first = await next(1); assert.equal(first.url, '/v1/realtime?duplex=1', 'the name of the model is RoundHouse\'s'); const sent = JSON.stringify(first.headers); assert.ok(!/secret|cookie|roundhouse|origin/i.test(sent), sent);
  ws.send(JSON.stringify({ type: 'session.update', n: 1 })); assert.deepEqual((await next(2)).echo, { type: 'session.update', n: 1 });
  const big = 'a'.repeat(300000); ws.send(JSON.stringify({ audio: big })); assert.equal((await next(3)).echo.audio.length, 300000);
  const shut = new Promise(r => { ws.onclose = r; }); ws.close(); await shut;
  await waitFor(async () => (await H.hub.api('metrics/requests')).requests.some(r => /realtime/.test(r.path || '')), 5000, 'it in the request log');
  // no name needed with one that talks
  assert.equal((await H.knock('/v1/realtime')).code, 101);
});

test('other websites, other addresses and models that do not talk are refused', { timeout: 60000 }, async t => {
  const H = await setup(t, { FAKE_AUDIO_IN: 'live' }); const at = '/v1/realtime', own = `http://127.0.0.1:${H.hub.port}`;
  assert.equal((await H.knock(at, { Origin: own })).code, 101, 'its own page');
  for (const h of [{ Origin: 'https://evil.example' }, { Origin: 'http://127.0.0.1:3000' }, { 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'null' }]) assert.equal((await H.knock(at, h)).code, 403, JSON.stringify(h));
  assert.equal((await H.knock(at, { Host: 'evil.example' })).code, 403); assert.equal((await H.knock('/v1/chat/completions')).code, 404); assert.match((await H.knock(`${at}?model=nobody`)).says, /No running model is named "nobody"/);
  const D = await setup(t, {}); assert.match((await D.knock(at)).says, /No model that talks live/); const no = await D.knock(`${at}?model=${encodeURIComponent(D.instance.alias)}`); assert.equal(no.code, 400); assert.match(no.says, /does not talk live/);
});
