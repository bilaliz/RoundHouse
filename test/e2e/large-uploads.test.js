'use strict';
// An upload that is too large is refused in words an app can read, on every kind of address: the connection is not cut
// while the app still sends. Each is asked several times at once, since a cut connection only shows now and then.
const test = require('node:test'), assert = require('node:assert'), http = require('http');
const { startHub, freePort } = require('../harness');

const send = (base, path, mb, chunked, headers = {}) => new Promise((resolve, reject) => {
  const q = http.request(base + path, { method: 'POST', agent: false, headers: { 'Content-Type': 'application/json', ...headers, ...(chunked ? {} : { 'Content-Length': mb << 20 }) } }, res => { let s = ''; res.on('data', c => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, s })); });
  q.on('error', e => reject(new Error(`${path} (${chunked ? 'chunked' : 'with its length'}): ${e.message}`))); const piece = Buffer.alloc(1 << 20, 97); let n = 0;
  const go = () => { while (n < mb) { n++; if (!q.write(piece)) return q.once('drain', go); } q.end(); }; go();
});

test('too large an upload is answered with the reason, never a cut connection', { timeout: 120000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  const key = { 'X-RoundHouse-Key': hub.key };
  for (const [path, mb, headers] of [['/v1/chat/completions', 70, {}], ['/v1/audio/transcriptions', 70, {}], ['/v1/messages', 70, {}], ['/api/chat', 70, {}], ['/api/loads/x', 20, key]]) {
    const all = await Promise.all([false, true, true].map(chunked => send(hub.base, path, mb, chunked, headers)));
    for (const r of all) { assert.strictEqual(r.status, 413, `${path}: ${r.s.slice(0, 200)}`); assert.match(r.s, /too large\. It can be up to \d+ MB/, path); }
  }
  assert.ok((await hub.api('status')).instances, 'it still answers');
});

test('from other devices too, after the key', { timeout: 120000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop()); const port = await freePort();
  const k = (await hub.api('network/enable', { method: 'POST', body: { port, bind: '127.0.0.1', name: 'a' } })).newKey.key;
  for (const r of await Promise.all([false, true, true].map(c => send(`http://127.0.0.1:${port}`, '/v1/chat/completions', 70, c, { Authorization: `Bearer ${k}` })))) { assert.strictEqual(r.status, 413, r.s.slice(0, 200)); assert.match(r.s, /too large/); }
});
