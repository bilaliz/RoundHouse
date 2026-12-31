'use strict';
// Home shows how fast each running model is, live, and a press turns to the next figure.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

test('Home shows the speed of a running model now, and a press turns through the other figures', { timeout: 90000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => m.format === 'gguf');
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'the engine to be ready');
  const W = await openWindow(hub, { view: 'home' }); t.after(() => W.close());
  const btn = () => W.doc.querySelector('.yard-speed'), says = () => btn()?.textContent || '';
  await W.until(() => /No answers yet/.test(says()), 'the empty figure');
  const stats = async () => (await hub.api('status')).features.metrics.instances[instance.id];
  const ask = (max, words) => fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: instance.alias, stream: true, max_tokens: max, messages: [{ role: 'user', content: words }] }) }).then(r => r.text());
  const going = ask(200, Array.from({ length: 300 }, (_, k) => `a${k}`).join(' '));
  const now = await waitFor(async () => { const s = await stats(); return s && s.now && s.now.tps && s.now; }, 5000, 'a speed while it writes');
  assert.equal(now.answers, 1); assert.ok(now.tps > 15 && now.tps < 75, `the engine writes 50 a second at most: ${now.tps}`);
  await W.until(() => /tok\/sNow$/.test(says()) && btn().classList.contains('live'), 'the live figure');
  await going; await ask(20, 'b c d');
  const s = await stats(); assert.equal(s.now, undefined, 'no longer busy'); assert.equal(s.speed.n, 2);
  for (const k of ['last', 'median', 'average', 'wait', 'read']) assert.ok(s.speed[k] > 0, `${k}: ${s.speed[k]}`);
  await W.until(() => /tok\/sLast answer$/.test(says()), 'the last answer');
  for (const w of ['Typical', 'Average', 'First word', 'Reads prompts', 'Last answer']) { btn().click(); assert.ok(says().endsWith(w), `${says()} should be ${w}`); assert.match(says(), /^\d/); }
  btn().click(); assert.equal(W.w.localStorage.getItem('sb.speedFigure'), 'median', 'the choice is kept'); assert.deepEqual(W.errors, []);
});

test('an empty piece sent at once is not the first word, and an answer without token counts still gets a speed', { timeout: 60000 }, async t => {
  const ctx = { DATA: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'sb-mx-')), PORT: 1, runner: { list: () => [{ id: 'i' }] }, engines: { load: () => [] } };
  const f = require('../../lib/features/metrics')(ctx), at = Date.now() - 3000;
  const x = { instance: 'i', engine: 'e', model: 'm', path: '/v1/chat/completions', method: 'POST', stream: true, startedAt: at, status: 200, client: 'curl/8' };
  f.requestStarted(x); assert.ok(f.status().instances.i.now.waitedMs >= 3000, 'reading the prompt');
  x.meter.add(Buffer.from('data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n')); assert.equal(x.meter.firstAt, null);
  for (let k = 0; k < 40; k++) x.meter.add(Buffer.from('data: {"choices":[{"delta":{"content":"word"}}]}\n\n'));
  x.firstAt = Date.now() - 1000; x.endedAt = Date.now(); x.whole = true; f.afterRequest(x);
  const s = f.status().instances.i; assert.equal(s.now, undefined); assert.ok(Math.abs(s.speed.last - 40) < 2, `${s.speed.last}`);
});
