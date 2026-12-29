'use strict';
// A service that says which models it holds only while it runs: its Start button on the Engines page starts it, and its models
// can be chosen from then on.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, freePort, waitFor } = require('../harness');
const { openWindow } = require('../window');

test('Start on a service that is not running', { timeout: 90000 }, async t => {
  const port = await freePort(), url = `http://127.0.0.1:${port}`; const svc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake-svc.json'), 'utf8'));
  svc.service.start = { command: ['{exe}', path.join(__dirname, '..', 'fake-service.js'), '--port', String(port)], background: true, waitSec: 20 };
  const hub = await startHub({ engines: [svc, 'fake'], config: { engines: { 'fake-svc': { address: url } } } });
  t.after(async () => { try { process.kill((await (await fetch(`${url}/debug/pid`)).json()).pid); } catch { /* ended */ } await hub.stop(); });
  const has = async () => (await hub.api('library')).models.filter(m => m.services && m.services['fake-svc']).length; assert.strictEqual(await has(), 0);
  const W = await openWindow(hub); t.after(() => W.close()); W.get("go('engines')");
  const b = await W.until(() => W.doc.querySelector('.svc-start'), 'its Start button'); assert.strictEqual(W.doc.querySelectorAll('.svc-start').length, 1, 'only on the service');
  b.click(); await W.until(() => /is running, with 2 models/.test(W.doc.getElementById('toasts').textContent), 'it to run'); assert.strictEqual(await has(), 2);
  await W.until(() => !W.doc.querySelector('.svc-start'), 'the button to go');
  await assert.rejects(hub.api('engines/fake/start', { method: 'POST' }), e => e.status === 400);
  await waitFor(async () => (await hub.api('engines')).engines.find(e => e.id === 'fake-svc').service.up, 5000, 'its state');
});
