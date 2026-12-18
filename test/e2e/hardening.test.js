'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { startHub, waitFor, freePort } = require('../harness');

test('the window, the gateway and the network address are hardened', { timeout: 90000 }, async t => {
  const netPort = await freePort();
  const hub = await startHub({ config: { network: { enabled: true, port: netPort, keys: [] } } });
  t.after(() => hub.stop());

  await t.test('the window is served with a strict content policy', async () => {
    const r = await fetch(`${hub.base}/`);
    const csp = r.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src 'self'/); assert.match(csp, /object-src 'none'/); assert.match(csp, /frame-ancestors 'none'/);
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  });

  await t.test('ping proves it holds the key, without giving it away', async () => {
    const nonce = crypto.randomBytes(18).toString('base64url');
    const r = await (await fetch(`${hub.base}/api/ping?nonce=${nonce}`)).json();
    const want = crypto.createHmac('sha256', hub.key).update(`switchboard-ping:${nonce}`).digest('hex');
    assert.strictEqual(r.proof, want);
    assert.ok(!JSON.stringify(r).includes(hub.key));
    const plain = await (await fetch(`${hub.base}/api/ping`)).json();
    assert.strictEqual(plain.proof, undefined);
  });

  await t.test('engines never get Switchboard\'s sign-in headers or cookies', async () => {
    const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
    const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
    await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready');
    const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-switchboard-key': hub.key, 'x-switchboard-session': 'abc', cookie: 'a=b', 'proxy-authorization': 'Basic x' },
      body: JSON.stringify({ model: instance.alias, messages: [{ role: 'user', content: 'hi' }], max_tokens: 4 }) });
    assert.strictEqual(r.status, 200); await r.text();
    const seen = (await (await fetch(`http://127.0.0.1:${instance.port}/debug/headers`)).json()).last;
    for (const h of ['x-switchboard-key', 'x-switchboard-session', 'cookie', 'proxy-authorization']) assert.ok(!(h in seen), `${h} reached the engine`);
  });

  await t.test('the network address listens on this computer only, and refuses keys in the address', async () => {
    const view = await hub.api('network');
    assert.strictEqual(view.bind, '127.0.0.1'); assert.strictEqual(view.urlKeys, false);
    const { newKey } = await hub.api('network/keys', { method: 'POST', body: { name: 'Test' } });
    await waitFor(async () => (await hub.api('network')).state === 'on', 10000, 'listener');
    const inPath = await fetch(`http://127.0.0.1:${netPort}/key/${newKey.key}/v1/models`);
    assert.strictEqual(inPath.status, 401); assert.strictEqual((await inPath.json()).error.code, 'url_keys_off');
    const header = await fetch(`http://127.0.0.1:${netPort}/v1/models`, { headers: { authorization: `Bearer ${newKey.key}` } });
    assert.strictEqual(header.status, 200);
    assert.strictEqual(header.headers.get('access-control-allow-origin'), '*');   // the network address is for apps, with a key
  });
});
