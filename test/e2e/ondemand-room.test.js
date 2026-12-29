'use strict';
// Load on demand makes room on the graphics cards: which models it stops for a new one, and which it leaves running. The
// need is the sum the start sheet uses, so the context counts, and so does every card the engine uses.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { startHub, waitFor, shapedGguf } = require('../harness');

const A = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake-a.json'), 'utf8'));
const SPLIT = { flag: '--split-mode', type: 'enum', choices: ['none', 'layer', 'row'], desc: 'How to split the model across the cards.' };
const one = { ...A, id: 'one-card', name: 'One card' }, all = { ...A, id: 'all-cards', name: 'All cards', options: [...A.options, SPLIT] };
// a token of context takes 128 KB in full precision: 32K is 4 GB, 64K 8 GB, 128K 16 GB; 0.8 GB to work in comes on top
const K = n => ({ '--ctx-size': String(n * 1024) });

// free: the free GB of each 24 GB card
async function setup(t, { engine = one, free }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-room-')); const memory = path.join(dir, 'memory.json'), lib = path.join(dir, 'lib'); fs.mkdirSync(lib);
  const cards = list => fs.writeFileSync(memory, JSON.stringify({ gpus: list.map(gb => ({ name: 'Test card', totalMb: 24576, usedMb: (24 - gb) * 1024 })), ram: { totalMb: 65536, freeMb: 49152 } }));
  cards(free);
  for (const n of ['old', 'older', 'new']) shapedGguf(path.join(lib, `${n}-Q4_K_M.gguf`), { name: n });
  const hub = await startHub({ engines: [engine], config: { roots: [lib] }, env: { ROUNDHOUSE_MEMORY: memory, ROUNDHOUSE_SWEEP_MS: '400' } });
  t.after(async () => { await hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const models = (await hub.api('library')).models; const id = n => models.find(m => m.file && path.basename(m.file).startsWith(`${n}-`)).id;
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 20000, 'the engine');
  const preset = (n, values) => hub.api('presets', { method: 'POST', body: { name: `ask-${n}`, engine: engine.id, model: id(n), values } });
  const ask = async n => { const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: `ask-${n}`, max_tokens: 2, messages: [{ role: 'user', content: 'hi' }] }) }); assert.strictEqual(r.status, 200, await r.text()); };
  const running = async () => { const l = (await hub.api('status')).instances.filter(i => i.status === 'ready').map(i => i.model); return ['old', 'older', 'new'].filter(n => l.includes(id(n))); };
  // the model by its own name, with "Best for this computer", which takes what is free
  const best = async () => { await hub.api(`engines/${engine.id}/defaults`, { method: 'POST', body: { values: {}, preset: { id: 'best', shown: {} } } }); return models.find(m => m.id === id('new')).name; };
  const post = name => fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: name, max_tokens: 2, messages: [{ role: 'user', content: 'hi' }] }) }).then(async r => { await r.text(); return r.status; });
  const context = async () => { const i = (await hub.api('status')).instances.find(x => x.status === 'ready'); return i && +i.values['--ctx-size']; };
  return { hub, id, preset, ask, running, cards, best, post, context };
}

test('the context counts: a small file with a long context makes room', { timeout: 60000 }, async t => {
  const H = await setup(t, { free: [6] }); await H.preset('old', K(64)); await H.preset('new', K(128));
  await H.ask('old'); await H.ask('new');
  assert.deepStrictEqual(await H.running(), ['new']); assert.match(H.hub.log(), /stopping old.* to make room for new/);
});

test('what fits beside it leaves it running', { timeout: 60000 }, async t => {
  const H = await setup(t, { free: [6] }); await H.preset('old', K(64)); await H.preset('new', K(32));
  await H.ask('old'); await H.ask('new'); assert.deepStrictEqual(await H.running(), ['old', 'new']);
});

test('several cards: all of them for an engine that divides a model, else the first', { timeout: 120000 }, async t => {
  for (const [engine, free, want] of [[all, [10, 10], ['old', 'new']], [one, [10, 10], ['new']], [all, [1, 20], ['old', 'new']], [one, [1, 20], ['new']]]) {
    await t.test(`${engine.name}, ${free.join(' and ')} GB free`, async t => {
      const H = await setup(t, { engine, free }); await H.preset('old', K(64)); await H.preset('new', K(128));
      await H.ask('old'); await H.ask('new'); assert.deepStrictEqual(await H.running(), want);
    });
  }
});

test('a model that shrinks to fit is not squeezed in beside an idle one', { timeout: 120000 }, async t => {
  for (const [free, want] of [[3, ['new']], [12, ['old', 'new']]]) {
    await t.test(`${free} GB free`, async t => {
      const H = await setup(t, { free: [free] }); await H.preset('old', K(64)); await H.ask('old');
      await H.hub.api(`engines/${one.id}/defaults`, { method: 'POST', body: { values: {}, preset: { id: 'best', shown: {} } } });
      const name = (await H.hub.api('library')).models.find(m => m.id === H.id('new')).name;
      const r = await fetch(`${H.hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: name, max_tokens: 2, messages: [{ role: 'user', content: 'hi' }] }) }); assert.strictEqual(r.status, 200, await r.text());
      assert.deepStrictEqual(await H.running(), want);
    });
  }
});

test('stopped first: the least recently used, but not one that is off the card', { timeout: 60000 }, async t => {
  const H = await setup(t, { free: [6] }); await H.preset('older', { ...K(8), '--n-gpu-layers': '0' }); await H.preset('old', K(64)); await H.preset('new', K(128));
  await H.ask('older'); await H.ask('old'); await H.ask('new');
  assert.deepStrictEqual(await H.running(), ['older', 'new']);
});

test('a model that a person started is left alone, and one for the processor stops nothing', { timeout: 60000 }, async t => {
  const H = await setup(t, { free: [6] }); await H.preset('older', K(64)); await H.preset('new', { ...K(128), '--n-gpu-layers': '0' });
  await H.hub.api('launch', { method: 'POST', body: { engine: one.id, model: H.id('old'), values: K(64) } });
  await waitFor(async () => (await H.running()).includes('old'), 20000, 'old to run');
  await H.ask('older'); await H.ask('new'); assert.deepStrictEqual(await H.running(), ['old', 'older', 'new']);
});

test('two asked for at the same moment: the second waits until the first has answered, then takes its place', { timeout: 60000 }, async t => {
  const H = await setup(t, { free: [6] }); await H.preset('old', K(64)); await H.preset('new', K(128));
  await Promise.all([H.ask('old'), H.ask('new')]);                                  // both are answered
  assert.strictEqual((await H.running()).length, 1, 'never both on a card with room for one'); assert.match(H.hub.log(), /to make room for/);
});

test('two that fit beside each other both stay', { timeout: 60000 }, async t => {
  const H = await setup(t, { free: [20] }); await H.preset('old', K(32)); await H.preset('new', K(32));
  await Promise.all([H.ask('old'), H.ask('new')]); assert.deepStrictEqual(await H.running(), ['old', 'new']);
});

test('memory that is being given back is waited for before a model is sized', { timeout: 60000 }, async t => {
  const H = await setup(t, { free: [2.5] }); const name = await H.best(); await H.hub.api('status');
  const steps = [[800, 6], [2600, 12], [4600, 23]].map(([ms, gb]) => setTimeout(() => H.cards([gb]), ms)); t.after(() => steps.forEach(clearTimeout));
  assert.strictEqual(await H.post(name), 200); assert.ok(await H.context() >= 32768, `${await H.context()}`); assert.match(H.hub.log(), /Waited \d+ s for graphics memory/);
});

test('one that started small on a full card is started again when there is room, and no request is lost', { timeout: 90000 }, async t => {
  for (const always of [false, true]) await t.test(always ? 'asked all the time' : 'in a pause', async t => {
    const H = await setup(t, { free: [2.5] }); const name = await H.best(); assert.strictEqual(await H.post(name), 200); const small = await H.context(); assert.ok(small < 20000, `${small}`);
    await new Promise(r => setTimeout(r, 1500)); assert.strictEqual(await H.context(), small, 'left alone while the card is full');
    let on = always; const said = []; const asking = [1, 2, 3].map(async () => { while (on) said.push(await H.post(name)); });
    H.cards([20]); await waitFor(async () => await H.context() >= 32768, 40000, 'the larger context'); on = false; await Promise.all(asking);
    assert.ok(said.every(x => x === 200), said.join(' ')); if (always) assert.ok(said.length > 5); assert.strictEqual(await H.post(name), 200); assert.match(H.hub.log(), /There is room for \d+K now, so it starts again/);
    assert.strictEqual((await H.hub.api('status')).instances.filter(i => i.status === 'ready').length, 1);
  });
});
