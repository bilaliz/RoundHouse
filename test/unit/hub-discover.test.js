'use strict';
// What the two sites are asked for on the Models page's Discover tab: the kind of model, the format, and one engine's models.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const hub = require('../../lib/hub');

const engine = id => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8'));
async function asked(o, answer = []) {
  const real = global.fetch; let seen = null;
  global.fetch = async (url, opts) => { seen = { url: new URL(String(url)), body: opts && opts.body ? JSON.parse(opts.body) : null }; return new Response(JSON.stringify(seen.body ? { Data: { Model: { TotalCount: answer.length, Models: answer } } } : answer), { headers: { 'content-type': 'application/json' } }); };
  try { const out = await hub.discover(o); return { ...seen, out, hf: k => seen.url.searchParams.getAll(k), ms: () => Object.fromEntries((seen.body.Criterion || []).map(c => [c.category, c.values.join()])) }; } finally { global.fetch = real; }
}
const ms = o => asked({ source: 'modelscope', ...o });

test('ModelScope is asked for the kind of model and the order chosen, as Hugging Face is', async () => {
  const kinds = { text: 'text-generation', vision: 'image-text-to-text', image: 'text-to-image-synthesis', speech: 'auto-speech-recognition', voice: 'text-to-speech', embed: 'sentence-embedding' };
  for (const [task, name] of Object.entries(kinds)) assert.deepStrictEqual((await ms({ task })).ms(), { tasks: name }, task);
  assert.deepStrictEqual((await ms({ task: 'text', format: 'gguf' })).ms(), { libraries: 'gguf', tasks: 'text-generation' });
  assert.deepStrictEqual([(await ms({ sort: 'trendingScore' })).body.SortBy, (await ms({ sort: 'likes' })).body.SortBy], ['Default', 'StarsCount']);
  const { out } = await asked({ source: 'modelscope' }, [{ Path: 'a', Name: 'b', Tasks: [{ Name: 'voice-activity-detection' }] }, { Path: 'a', Name: 'c', Tasks: [{ Name: 'chat' }] }, { Path: 'a', Name: 'd' }]);
  assert.deepStrictEqual(out.results.map(r => r.task), ['voice-activity-detection', 'text-generation', null], 'a kind no engine here knows is not taken for a chat model');
});

test('one engine: both sites are asked for its models', async () => {
  const basalt = engine('basalt'), llama = engine('llama-cpp');
  // a tag of its own says what they are; the kind would hide those that name none, or that see pictures too
  assert.deepStrictEqual((await ms({ engine: basalt })).ms(), { tags: 'basalt' }); const h = await asked({ engine: basalt }); assert.deepStrictEqual([h.hf('filter'), h.hf('pipeline_tag')], [['basalt'], []]);
  assert.deepStrictEqual((await ms({ engine: basalt, task: 'vision', q: 'qwen' })).ms(), { tags: 'basalt', tasks: 'image-text-to-text' });
  // a file type many engines read says nothing about the kind
  assert.deepStrictEqual((await ms({ engine: llama })).ms(), { libraries: 'gguf', tasks: 'text-generation' }); const l = await asked({ engine: llama, format: 'gguf' }); assert.deepStrictEqual([l.hf('filter'), l.hf('pipeline_tag')], [['gguf'], ['text-generation']]);
  // one that runs only what its makers publish
  const ds4 = await asked({ engine: engine('ds4') }, [{ id: 'antirez/x' }]); assert.deepStrictEqual([ds4.hf('author'), ds4.out.results[0].madeFor], [['antirez'], 'ds4']);
  assert.strictEqual(hub.engineSpec(engine('ollama'), 'text'), null); await assert.rejects(hub.discover({ engine: engine('ollama') }), e => e.status === 400);
});

test('a choice counts as saved only when its files are in the folder its download goes to', t => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'rh-held-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const one = { files: [{ path: 'sub/A.gguf' }] }, folder = { folder: true, files: [{ path: 'config.json' }] };
  assert.deepStrictEqual(hub.held(one, dir, new Set()), { saved: false, have: false }); assert.deepStrictEqual(hub.held(one, dir, new Set(['a.gguf'])), { saved: false, have: true }, 'in the library, in another folder');
  assert.deepStrictEqual(hub.held(folder, dir, new Set(['config.json'])), { saved: false, have: false }); assert.deepStrictEqual(hub.held({ files: [] }, dir, new Set()), { saved: false, have: false });
  fs.mkdirSync(path.join(dir, 'sub')); fs.writeFileSync(path.join(dir, 'sub', 'A.gguf'), 'x'); assert.deepStrictEqual(hub.held(one, dir, new Set()), { saved: true, have: true }); assert.strictEqual(hub.held(one, null, new Set()).saved, false);
});
