'use strict';
// "Share" in the real window: a comparison is measured, its post is shown and changed, and the links follow. Nothing is
// opened and nothing is sent.
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

test('a comparison can be shared: the person sees the post, changes it, and the links carry what they wrote', { timeout: 90000 }, async t => {
  const hub = await startHub({ env: { FAKE_TG_TPS: '1000', FAKE_PP_TPS: '1000000' } }); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { run } = await hub.api('compare/runs', { method: 'POST', body: { pairs: [{ model: model.id, engine: 'fake' }], text: 'My private question', maxTokens: 64 } });
  const done = await waitFor(async () => { const r = (await hub.api(`compare/runs/${run.id}`)).run; return r.state !== 'running' && r; }, 60000, 'the comparison');
  assert.strictEqual(done.pairs[0].state, 'done', done.pairs[0].error); assert.ok(done.machine && done.machine.ramMb > 0, 'the computer is noted'); assert.deepStrictEqual(Object.keys(done.machine).sort(), ['gpus', 'ramMb']);

  const W = await openWindow(hub, { view: 'tests' }); t.after(() => W.close());
  const $ = s => W.doc.querySelector(s), button = (text, within = W.doc) => within.querySelectorAll('button').find(b => b.textContent.trim() === text);
  (await waitFor(async () => button('Past results'), 10000, 'the past results')).click(); $('.ev-run').click();
  (await waitFor(async () => button('Share'), 10000, 'the Share button')).click();
  await waitFor(async () => $('.sh-sheet'), 5000, 'the Share window');
  const link = name => $('.sh-form').querySelectorAll('a').find(a => a.textContent === `Open on ${name}`), href = a => new URL(a.href || a.getAttribute('href'));
  const post = $('.sh-text'); assert.match(post.value, /tokens\/s/i); assert.doesNotMatch(post.value, /private question/); assert.match(post.value, /\*\*Hardware:\*\*/);

  post.enter(`My words.\n\n${post.value}`);
  let u = href(link('Reddit')); assert.strictEqual(u.pathname, '/r/LocalLLaMA/submit'); assert.match(u.searchParams.get('text'), /^My words\./);
  $('.sh-form input').enter('r/ollama'); assert.strictEqual(href(link('Reddit')).pathname, '/r/ollama/submit');

  const sw = $('.sh-own input'); sw.checked = false; sw.fire('change');
  assert.match($('.sh-text').value, /^My words\./, 'their words stay'); assert.doesNotMatch($('.sh-text').value, /Hardware/);
  button('Short post').click();
  for (const [name, host] of [['X', 'x.com'], ['Bluesky', 'bsky.app'], ['Threads', 'www.threads.com']]) { u = href(link(name)); assert.strictEqual(u.host, host); assert.strictEqual(u.searchParams.get('text'), $('.sh-text').value); }
  $('.sh-text').enter('x'.repeat(290)); assert.match($('.sh-over').textContent, /^Too long for X$/);
  assert.ok($('.sh-form').querySelectorAll('a').every(a => a.getAttribute('rel') === 'noopener noreferrer'));
});
