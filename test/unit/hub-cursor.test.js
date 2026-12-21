'use strict';
// The "next page" cursor of a Hugging Face search is fetched with the user's token. A cursor naming any other host
// must be refused before anything is fetched, so the token never goes to an address a caller made up.
const test = require('node:test');
const assert = require('node:assert');
const hub = require('../../lib/hub');

function watchFetch() {
  const seen = [];
  const real = global.fetch;
  global.fetch = async (url, opts) => {
    seen.push({ url: String(url), auth: opts && opts.headers && opts.headers.authorization });
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { seen, restore: () => { global.fetch = real; } };
}

test('a cursor on another host is refused and nothing is fetched', async () => {
  const f = watchFetch();
  try {
    for (const cursor of ['http://127.0.0.1:9999/steal', 'https://evil.example/api/models', 'https://huggingface.co.evil.example/x', '//evil.example/x', 'http://huggingface.co/api/models']) {
      await assert.rejects(hub.discover({ cursor }), e => e.status === 400, cursor);
    }
    assert.strictEqual(f.seen.length, 0);
  } finally { f.restore(); }
});

test('a Hugging Face cursor is still followed', async () => {
  const f = watchFetch();
  try {
    const cursor = 'https://huggingface.co/api/models?cursor=abc&limit=30';
    const r = await hub.discover({ cursor });
    assert.deepStrictEqual(r.results, []);
    assert.strictEqual(f.seen.length, 1);
    assert.strictEqual(f.seen[0].url, cursor);
  } finally { f.restore(); }
});

test('a relative cursor resolves to Hugging Face', async () => {
  const f = watchFetch();
  try {
    await hub.discover({ cursor: '/api/models?cursor=abc' });
    assert.strictEqual(new URL(f.seen[0].url).origin, 'https://huggingface.co');
  } finally { f.restore(); }
});
