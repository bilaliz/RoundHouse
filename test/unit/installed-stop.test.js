'use strict';
// Stopping a copy before it is updated or removed (lib/installed.js): a slow answer is not taken for no answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto'), fs = require('fs'), http = require('http'), os = require('os'), path = require('path');
const { stop } = require('../../lib/installed');

const KEY = 'test-key';
// a stand-in for a running RoundHouse. slow: how long each address takes; stays: it never ends
async function copy(t, { slow = {}, stays = false, key = KEY, app } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rh stop ')); fs.writeFileSync(path.join(data, 'launch.key'), KEY); const said = [];
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), what = u.pathname.replace('/api/', ''); said.push(what);
    const wait = Array.isArray(slow[what]) ? slow[what].shift() : slow[what]; if (wait) await new Promise(r => setTimeout(r, wait));
    const say = x => { res.setHeader('Connection', 'close'); res.end(JSON.stringify(x)); };
    if (what === 'ping') return say({ ok: true, app: 'roundhouse', proof: crypto.createHmac('sha256', key).update(`roundhouse-ping:${u.searchParams.get('nonce')}`).digest('hex') });
    if (what === 'about') return say({ app: app || data });
    say({ ok: true }); if (!stays) server.close();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); const { port } = server.address();
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(data, { recursive: true, force: true }); });
  return { said, data, stop: more => stop({ port, data, root: data, patience: 3000, each: 200, ...more }) };
}

test('a copy that is busy, and answers late, is still stopped', async t => {
  await Promise.all([{ ping: [3500] }, { about: [5500] }].map(async slow => {
    const a = await copy(t, { slow }); assert.equal(await a.stop({ patience: undefined, each: undefined }), true); assert.ok(a.said.includes('quit'), `${Object.keys(slow)}: ${a.said.join(' ')}`);
  }));
  const b = await copy(t, { slow: { ping: [600, 600] } }); assert.equal(await b.stop(), true); assert.ok(b.said.includes('quit'), 'asked again');
});
test('a copy that is slow to end is waited for, and one that does not end is said to be running', async t => {
  const a = await copy(t, { stays: true }); assert.equal(await a.stop({ patience: 700 }), false); assert.ok(a.said.includes('quit'));
});
test('a copy that never answers is said to be running while its process is there', async t => {
  const a = await copy(t, { slow: { ping: 5000 } }), note = x => fs.writeFileSync(path.join(a.data, 'where.json'), JSON.stringify({ root: a.data, pid: process.pid, ...x }));
  note(); assert.equal(await a.stop({ patience: 500 }), false);
  note({ root: os.tmpdir() }); assert.equal(await a.stop({ patience: 500 }), true, 'the note is of another copy'); note({ pid: 2 ** 30 }); assert.equal(await a.stop({ patience: 500 }), true, 'it has ended');
});
test('another program, another copy and no program are left alone', async t => {
  const other = await copy(t, { key: 'another' }); assert.equal(await other.stop(), true); assert.deepEqual(other.said, ['ping']);
  const elsewhere = await copy(t, { app: os.tmpdir() }); assert.equal(await elsewhere.stop(), true); assert.ok(!elsewhere.said.includes('quit'));
  const none = await copy(t); const s = http.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const { port } = s.address(); await new Promise(r => s.close(r));
  const from = Date.now(); assert.equal(await none.stop({ port }), true); assert.ok(Date.now() - from < 2900, 'nothing there is known at once');
});
