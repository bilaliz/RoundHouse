'use strict';
// The knowledge dictionary as the window gets it: one JSON behind the sign-in, cached by the browser until it changes.
const test = require('node:test');
const assert = require('node:assert');
const { startHub } = require('../harness');

test('/api/glossary serves the dictionary once, behind the sign-in, and answers 304 while it has not changed', { timeout: 60000 }, async t => {
  const hub = await startHub();
  t.after(() => hub.stop());
  assert.strictEqual((await fetch(`${hub.base}/api/glossary`)).status, 401, 'behind the sign-in');
  const headers = { 'X-RoundHouse-Key': hub.key };
  const r = await fetch(`${hub.base}/api/glossary`, { headers });
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const etag = r.headers.get('etag'); assert.match(etag, /^"g[0-9a-f]{16}"$/);
  const d = await r.json();
  assert.ok(d.entries.some(e => e.id === 'gguf') && d.templates.quant && d.categories.length);
  const again = await fetch(`${hub.base}/api/glossary`, { headers: { ...headers, 'If-None-Match': etag } });
  assert.strictEqual(again.status, 304);
  // the hints under "How it answers" come with the answer settings, so they never depend on the dictionary loading
  const ans = await hub.api('answers');
  assert.strictEqual(ans.hints.temperature, d.entries.find(e => e.id === 'temperature').text);
  assert.deepStrictEqual(Object.keys(ans.hints).sort(), ['frequency_penalty', 'max_tokens', 'min_p', 'presence_penalty', 'reasoning_effort', 'repeat_penalty', 'seed', 'stop', 'system', 'temperature', 'top_k', 'top_p']);
  // the page's own code carries the reader and the popover
  const js = await (await fetch(`${hub.base}/app.js`)).text();
  assert.ok(js.includes('window.SBGlossaryReader = api') && js.includes('window.SBGlossary = {'));
  assert.ok(js.indexOf('---- features/glossary-reader.js ----') < js.indexOf('---- features/glossary.js ----'), 'the reader loads first');
});
