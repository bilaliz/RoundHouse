'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { crossSiteCheck, PASSED } = require('../../lib/guard');

const crossSite = crossSiteCheck(['http://127.0.0.1:7777', 'http://localhost:7777']);
const req = headers => ({ headers });
const url = p => new URL(`http://127.0.0.1:7777${p}`);

test('requests from another website to the API are refused', () => {
  assert.strictEqual(crossSite(req({ 'sec-fetch-site': 'cross-site' }), url('/api/status')), true);
  assert.strictEqual(crossSite(req({ 'sec-fetch-site': 'same-site' }), url('/v1/chat/completions')), true);
  assert.strictEqual(crossSite(req({ origin: 'https://evil.example' }), url('/ollama/api/tags')), true);
});

test('own pages, apps and plain page loads are allowed', () => {
  assert.strictEqual(crossSite(req({ 'sec-fetch-site': 'same-origin' }), url('/api/status')), false);
  assert.strictEqual(crossSite(req({}), url('/v1/models')), false);                                    // an app, not a browser
  assert.strictEqual(crossSite(req({ origin: 'http://localhost:7777' }), url('/api/status')), false);
  assert.strictEqual(crossSite(req({ 'sec-fetch-site': 'cross-site' }), url('/')), false);            // opening the app from a link
});

test('only model addresses are passed on to engines', () => {
  for (const p of ['/v1/chat/completions', '/v1/completions', '/v1/embeddings', '/v1/models', '/v1/models/qwen',
    '/v1/responses', '/v1/audio/speech', '/v1/audio/music', '/v1/documents', '/v1/images/generations', '/v1/rerank']) assert.ok(PASSED.test(p), p);
  for (const p of ['/v1/load_lora_adapter', '/v1/admin', '/v1/models/a/b', '/v1/../api/status', '/metrics', '/v1/chat/completions/x', '/slots'])
    assert.ok(!PASSED.test(p), p);
  for (const p of ['/v1/videos', '/v1/videos/video_0a1b', '/v1/videos/video_0a1b/content']) assert.ok(PASSED.test(p), p);
  for (const p of ['/v1/videos/', '/v1/videos/a/remix', '/v1/videos/a/content/x', '/v1/videos/../content', '/v1/videos/a%2Fb']) assert.ok(!PASSED.test(p), p);
});
