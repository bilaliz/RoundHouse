'use strict';
// Update all (lib/features/updates/all.js): one engine after the other, each on its own: a failure or a running model stops only that one.
const test = require('node:test');
const assert = require('node:assert/strict');
const make = require('../../lib/features/updates/all');

function world(over = {}) {
  const w = { log: [], running: new Set(over.running || []), now: 0, most: 0, jobs: {}, seq: 0 };
  const u = (id, more) => ({ id, name: id.toUpperCase(), how: 'zip', installed: true, newer: true, canInstall: true, have: '1', latest: '2', ...more });
  const engines = Object.fromEntries((over.engines || [u('a'), u('b'), u('c')]).map(e => [e.id, e]));
  w.all = make({ fail: (m, status) => Object.assign(new Error(m), { status }), summary: async () => ({ engines }), busy: id => w.running.has(id),
    ctx: { runner: { list: () => [...w.running].map(id => ({ id: `i-${id}`, engine: id, status: 'ready' })) }, stopModel: async id => { w.log.push(`stop ${id}`); w.running.delete(id.slice(2)); } },
    planFor: async id => { if (over.plan && over.plan[id] instanceof Error) throw over.plan[id]; return { version: '2.0', total: 5, ...((over.plan || {})[id] || {}) }; },
    install: async id => { w.log.push(`update ${id}`); w.now++; w.most = Math.max(w.most, w.now); const j = w.jobs[id] = { id: String(++w.seq), step: 'downloading' };
      setTimeout(() => { w.now--; if ((over.breaks || []).includes(id)) Object.assign(j, { step: 'failed', error: 'It did not start.' }); else j.step = 'done'; j.endedAt = 1; }, 30); return { job: { id: j.id } }; },
    currentJob: id => w.jobs[id], active: j => !!j && !j.endedAt }); w.u = u; w.engines = engines;
  w.ended = async () => { while (!w.all.view().endedAt) await new Promise(r => setTimeout(r, 20)); return Object.fromEntries(w.all.view().items.map(i => [i.id, i.error ? `${i.state}: ${i.error}` : i.state])); }; return w;
}

test('one after the other, and one that fails does not stop the next', async () => {
  const w = world({ breaks: ['b'] }); const v = await w.all.start(); assert.deepEqual(v.items.map(i => i.id), ['a', 'b', 'c']);
  await assert.rejects(w.all.start(), e => e.status === 409, 'only once at a time');
  assert.deepEqual(await w.ended(), { a: 'done', b: 'failed: It did not start.', c: 'done' }); assert.equal(w.most, 1); assert.deepEqual(w.log, ['update a', 'update b', 'update c']);
});
test('an engine that runs a model is left out, unless its models may be stopped', async () => {
  let w = world({ running: ['b'] }); await w.all.start(); assert.deepEqual(await w.ended(), { a: 'done', b: 'skipped: A model was running on it.', c: 'done' }); assert.ok(w.running.has('b'));
  w = world({ running: ['b'] }); await w.all.start({ stop: true }); assert.equal((await w.ended()).b, 'done'); assert.deepEqual(w.log, ['update a', 'stop i-b', 'update b', 'update c']);
});
test('only what RoundHouse can update by itself, and never one the person went back from', async () => {
  const w = world({ engines: [], plan: { d: { terminal: { say: '' } }, e: new Error('No download for this computer yet.') } });
  for (const x of [w.u('a'), w.u('b', { canInstall: false, note: 'It has an installer.' }), w.u('c', { previous: { newer: true } }), w.u('d'), w.u('e'), w.u('f', { newer: false }), w.u('g', { installed: false })]) w.engines[x.id] = x;
  const l = await w.all.list(); assert.deepEqual(l.items.map(i => i.id), ['a', 'd', 'e']); assert.deepEqual(l.hand.map(i => i.id), ['b']); assert.equal(l.items[2].skip, 'No download for this computer yet.');
  await w.all.start(); assert.deepEqual(w.all.view().items.map(i => [i.state !== 'skipped', i.out]), [[true, false], [false, true], [false, true]], 'left out at once, so they are not counted'); assert.equal(w.all.locked(), true);
  await w.ended(); assert.deepEqual(w.log, ['update a']); assert.equal(w.all.locked(), false);
  await assert.rejects(world({ engines: [] }).all.start(), /No engine has an update/);
});
// Sophon and vLLM-Omni bring a vLLM of their own, KTransformers an SGLang: neither is the engine itself
test('vLLM and SGLang in WSL look in their own environment first, and never in another engine\'s', () => {
  const fs = require('fs'), path = require('path'), read = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
  for (const [f, name, skip] of [['engines/vllm-wsl.json', 'vllm', ['sophon', 'vllm-omni']], ['lib/features/updates.js', 'vllm', ['sophon', 'vllm-omni']], ['engines/sglang-wsl.json', 'sglang', ['ktransformers']], ['engines/sglang-diffusion-wsl.json', 'sglang', ['ktransformers']]]) {
    const lines = read(f).split('\n').filter(l => l.includes(`~/venvs/*/bin/${name}`)); assert.ok(lines.length, f);
    for (const l of lines) { assert.ok(l.includes(`~/venvs/${name}/bin/${name} ~/venvs/*/bin/${name}`), f); for (const s of skip) assert.match(l, new RegExp(`case [^;]*\\*/venvs/${s}/\\*[^;]*\\) continue`), `${f}: ${s}`); }
  }
});
test('stopping lets the one under way finish', async () => {
  const w = world(); await w.all.start(); w.all.halt(); assert.deepEqual(await w.ended(), { a: 'done', b: 'skipped: You stopped before it.', c: 'skipped: You stopped before it.' }); w.all.clear(); assert.equal(w.all.view(), null);
});
