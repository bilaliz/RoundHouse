'use strict';
// A service whose load returns before the model is in memory (Magnitude), end to end against test/fake-service.js
// (spec section 7, "where", "failed" and "waitSec"): the card turns ready only once the service lists the model as
// ready, a load the service reports as failed fails with its reason, one that never finishes fails after "waitSec",
// and Stop during the wait stops it.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');

test('a service load that finishes later: ready only when listed, failed with its reason, too slow, and Stop while waiting', { timeout: 180000 }, async t => {
  const svcPort = await freePort(); const svcUrl = `http://127.0.0.1:${svcPort}`;
  const hub = await startHub({ engines: ['fake-svc-wait'], config: { engines: { 'fake-svc-wait': { address: svcUrl } } } });
  t.after(() => hub.stop());
  const svc = spawn(process.execPath, [path.join(__dirname, '..', 'fake-service.js'), '--port', String(svcPort), '--model-path', path.join(hub.dir, 'models', 'tiny-test-Q4_K_M.gguf')], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => svc.kill());
  await new Promise((resolve, reject) => { svc.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); svc.once('exit', c => reject(new Error(`the fake service ended (${c})`))); });
  const fake = async (p, body) => (await fetch(`${svcUrl}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();

  const lib = await waitFor(async () => { const l = await hub.api('library/rescan', { method: 'POST', body: {} }); return l.models.some(m => m.services && m.services['fake-svc-wait'] && /tiny-test/i.test(m.name)) && l; }, 20000, 'the service to list the test model');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  const inst = id => hub.api('status').then(s => s.instances.find(i => i.id === id));
  const launch = async () => (await hub.api('launch', { method: 'POST', body: { engine: 'fake-svc-wait', model: model.id, values: {}, extra: '', from: 'sheet', cleared: [] } })).instance.id;
  const answers = async () => (await fake('/debug/loads')).stateAnswers.map(a => a['tiny:latest']);
  const ended = id => waitFor(async () => { const i = await inst(id); return i && (i.status === 'failed' || i.status === 'stopped') && i; }, 20000, 'the start to end');

  // loading for three polls, then ready: the card stays "starting" while the service says Loading
  await fake('/debug/next-load', { polls: 3, then: 'ready' });
  const a = await launch();
  await waitFor(async () => (await answers()).includes('Loading'), 10000, 'the service to say it is loading');
  assert.strictEqual((await inst(a)).status, 'starting', 'not ready while the service still loads it');
  await waitFor(async () => (await inst(a)).status === 'ready', 15000, 'ready once listed');
  const seen = await answers();
  assert.deepStrictEqual(seen.slice(-4), ['Loading', 'Loading', 'Loading', 'Ready'], 'ready on the first answer that lists it as ready');
  await hub.api(`instances/${a}/stop`, { method: 'POST' });

  // the service reports the load as failed, with its own reason
  await fake('/debug/next-load', { polls: 1, then: 'failed', reason: 'not enough graphics memory' });
  const b = await ended(await launch());
  assert.strictEqual(b.status, 'failed');
  assert.match(b.reason, /could not load .*: not enough graphics memory/);

  // never finishes: fails after waitSec (5 seconds) with a plain sentence
  await fake('/debug/next-load', { then: 'never' });
  const c = await ended(await launch());
  assert.strictEqual(c.status, 'failed');
  assert.match(c.reason, /did not finish loading .* within 5 seconds/);

  // Stop while it waits: stopped, and the service is asked to unload it
  await fake('/debug/next-load', { then: 'never' });
  const d = await launch();
  const before = (await answers()).length;
  await waitFor(async () => (await answers()).length > before && (await inst(d)).status === 'starting', 10000, 'the wait to begin');
  await hub.api(`instances/${d}/stop`, { method: 'POST' });
  const dd = await ended(d);
  assert.strictEqual(dd.status, 'stopped');
  const events = (await fake('/debug/loads')).events;
  assert.strictEqual(events[events.length - 1].op, 'unload');
});
