'use strict';
// "Publish this speed", from the Speed test to a stand-in for the community site: the row shown is the row sent, one at
// a time, and everyday sharing stays off throughout.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const { startHub, tinyGguf, waitFor } = require('../harness');
const { openWindow } = require('../window');

// what the collection does, as the app sees it: it keeps rows by setup and id. say: what it answers next
async function collector() {
  const c = { rows: new Map(), calls: [], say: null };
  const server = http.createServer((req, res) => {
    let text = ''; req.on('data', d => { text += d; }); req.on('end', () => {
      const body = JSON.parse(text || '{}'); c.calls.push({ path: req.url, body });
      const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (c.say === 'down') return req.socket.destroy();
      if (c.say === 'busy') return send(429, { error: 'Too many rows today.' });
      if (req.url === '/v1/forget') { let n = 0; for (const [k, v] of [...c.rows]) if (v.install === body.install && (!body.ids || body.ids.includes(k))) { c.rows.delete(k); n++; } return send(200, { deleted: n }); }
      if (c.say === 'refuse') return send(200, { accepted: 0, refused: body.rows.map(r => ({ id: r.id, why: 'That speed is out of range.' })) });
      for (const r of body.rows) c.rows.set(r.id, { ...r, install: body.install });
      send(200, { accepted: body.rows.length, refused: [] });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return Object.assign(c, { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); }) });
}

// a hub with a stand-in for llama.cpp and an engine of the person's own, a public model, and a card whose memory goes up when a model starts
async function hubWith(t, env, open = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-pub-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const models = path.join(dir, 'hub', 'models--bartowski--Example-8B-GGUF', 'snapshots', 'a1'); fs.mkdirSync(models, { recursive: true });
  tinyGguf(path.join(models, 'Example-8B-Q4_K_M.gguf'), 'Example 8B');
  const memory = path.join(dir, 'memory.json'); const card = usedMb => fs.writeFileSync(memory, JSON.stringify({ gpus: [{ name: 'GeForce RTX 4090', totalMb: 24564, usedMb, watts: 310 }] })); card(1000);
  const fake = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake.json'), 'utf8'));
  const hub = await startHub({ engines: [{ ...fake, id: 'llama-cpp', name: 'llama.cpp', version: ['--version'], readback: { http: 'GET /props', context: 'default_generation_settings.n_ctx' }, options: [{ flag: '--ctx-size', type: 'number' }, { flag: '--flash-attn', type: 'text' }, { flag: '--api-key', type: 'text' }] }, 'fake'], config: { roots: [path.join(dir, 'hub')] }, env: { ROUNDHOUSE_MEMORY: memory, ...env } });
  t.after(() => hub.stop());
  if (open) fs.writeFileSync(path.join(hub.data, 'open-repos.json'), JSON.stringify({ 'bartowski/example-8b-gguf': 1 }));   // shown by Hugging Face without a sign-in
  const model = (await hub.api('library')).models.find(m => /Example/.test(m.name));
  const speed = async (engines, more = {}) => {
    card(1000);
    const { run } = await hub.api('evals/runs', { method: 'POST', body: { models: engines.map(engine => ({ model: model.id, engine })), suites: [{ id: 'gen-speed', n: 6 }], seed: 3, ...more } });
    await waitFor(async () => (await hub.api('status')).instances.some(i => i.status === 'starting' || i.status === 'ready'), 20000, 'the model to start'); card(9000);
    return waitFor(async () => { const r = await hub.api(`evals/runs/${run.id}`); return r.run.state !== 'running' && r; }, 180000, 'the test to finish');
  };
  return { hub, speed };
}
const config = hub => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8')).community;
const POST = body => ({ method: 'POST', body });

test('one speed is published, published again, taken back, refused and forgotten; everyday sharing stays off', { timeout: 420000 }, async t => {
  const c = await collector(); t.after(() => c.close());
  const { hub, speed } = await hubWith(t, { ROUNDHOUSE_COMMUNITY_URL: c.url });
  const x = await speed(['llama-cpp', 'fake']); const id = x.run.id;
  assert.deepStrictEqual(x.publish.models.map(p => p.state), ['ready', 'no'], JSON.stringify([x.publish, x.run.models.map(m => [m.error, m.ran])])); assert.match(x.publish.models[1].why, /Only engines that come with RoundHouse/);
  await assert.rejects(hub.api(`community/bench/${id}/1`), e => e.status === 409);
  const several = await speed(['llama-cpp'], { parallel: 2, suites: [{ id: 'gen-speed', n: 2 }] }); assert.match(several.publish.models[0].why, /2 questions at a time/);

  const { row } = await hub.api(`community/bench/${id}/0`);
  assert.deepStrictEqual([row.v, row.engine.id, row.model, row.gpu, row.onGpu, row.test], ['bench/1', 'llama-cpp', { repo: 'bartowski/Example-8B-GGUF', quant: 'Q4_K_M', format: 'gguf' }, { name: 'RTX 4090', mem: '24GB' }, true, { name: 'pp512-tg128', reads: 3, writes: 3 }]);
  const s = x.run.models[0].scores['gen-speed']; assert.deepStrictEqual([row.write, row.read, row.firstMs], [s.tg, s.pp, s.ttft], 'the figures the page shows');
  assert.deepStrictEqual(row.settings, { context: 4096, parallel: 1, cards: 1, place: 'direct' }, 'what the engine reports, and nothing it does not say'); assert.deepStrictEqual([row.total, row.peakMb, row.watts], [row.write, 8000, 310]); assert.ok(row.loadMs > 0 && Number.isInteger(row.loadMs));
  assert.strictEqual((await hub.api(`community/bench/${id}/0`)).named, null, 'the model is public: there is nothing to choose');
  assert.strictEqual(c.calls.length, 0, 'looking sends nothing');
  const state = async () => (await hub.api(`evals/runs/${id}`)).publish.models[0]; const publish = (r = row) => hub.api('community/bench', POST({ test: id, k: 0, row: r }));

  // not reached, or an error: nothing changes, and it says so
  for (const [say, why] of [['down', /could not be reached.*Nothing was published/], ['busy', /Too many rows today.*Nothing was published/]]) { c.say = say; await assert.rejects(publish(), e => e.status === 502 && why.test(e.body.error)); assert.strictEqual((await state()).state, 'ready'); }
  c.say = 'refuse'; assert.strictEqual((await publish()).published, false);
  assert.deepStrictEqual(await state(), { state: 'refused', why: 'That speed is out of range.' }); assert.strictEqual((await hub.api('community')).speeds.length, 0);
  c.say = null; await assert.rejects(publish({ ...row, write: 9999 }), e => e.status === 409, 'only the row that was shown');

  const sent = c.calls.length; assert.strictEqual((await publish()).published, true); assert.strictEqual(c.calls.length, sent + 1);
  const { path: at, body } = c.calls.at(-1); assert.strictEqual(at, '/v1/bench'); assert.deepStrictEqual(Object.keys(body), ['install', 'secret', 'rows']); assert.deepStrictEqual(body.rows, [row], 'exactly the row shown');
  await publish(); assert.strictEqual(c.rows.size, 1, 'publishing twice replaces it');
  assert.strictEqual((await state()).state, 'published');

  // the page: Published on the one, the reason on the other; the sheet shows the row
  const w = await openWindow(hub, { view: 'tests' }); t.after(() => w.close());
  (await w.until(() => w.button('Past results'), 'the list of tests')).click(); w.doc.querySelectorAll('.ev-run').at(-1).click();
  await w.until(() => /Published/.test(w.text()), 'the published speed'); assert.match(w.text(), /Only engines that come with RoundHouse/);
  w.button('Take it back').click(); await w.until(() => w.button('Publish this speed'), 'the button again');
  assert.deepStrictEqual([c.calls.at(-1).path, c.calls.at(-1).body.ids, c.rows.size], ['/v1/forget', [row.id], 0]);
  w.button('Publish this speed').click(); await w.until(() => w.doc.querySelector('.sheet .cm-json'), 'the sheet'); assert.deepStrictEqual(JSON.parse(w.doc.querySelector('.sheet .cm-json').textContent), row);
  assert.match(w.doc.querySelector('.sheet').textContent, /will be public on the community site/); assert.match(w.doc.querySelector('.cm-facts').textContent, /Most graphics memory used8,000 MB.*310 watts.*Context length4,096 tokens.*On this system directly/); assert.ok(!w.doc.querySelector('.sheet .cm-check'));
  w.button('Publish').click(); await w.until(() => c.rows.size === 1 && !w.doc.querySelector('.sheet'), 'the speed to be sent');

  // taking back while it cannot be reached changes nothing; the same for everything
  c.say = 'down';
  await assert.rejects(hub.api('community/bench/forget', POST({ id: row.id })), e => /could not be reached.*still published/.test(e.body.error));
  await assert.rejects(hub.api('community/forget', POST({})), e => /could not be reached.*Nothing was deleted/.test(e.body.error));
  const st = await hub.api('community'); assert.deepStrictEqual(st.speeds.map(p => [p.id, p.engine, p.write, p.read]), [[row.id, 'llama.cpp', row.write, row.read]]);
  assert.deepStrictEqual([config(hub).on, config(hub).asked, st.sentCount], [false, true, 0], 'everyday sharing is as it was');
  c.say = null; const before = config(hub).install; await hub.api('community/forget', POST({}));
  assert.deepStrictEqual([c.rows.size, (await hub.api('community')).speeds.length, (await state()).state], [0, 0, 'ready']); assert.notStrictEqual(config(hub).install, before, 'a new, unlinked setup');
  assert.ok(!c.calls.some(r => r.path === '/v1/compat'), 'no everyday row was ever sent');
});

test('publishing does not answer the question about everyday sharing, and nothing shows while the collection is not open', { timeout: 120000 }, async t => {
  const { hub, speed } = await hubWith(t, { ROUNDHOUSE_COMMUNITY_URL: '' });
  const x = await speed(['llama-cpp']); assert.strictEqual(x.publish, null); assert.strictEqual(x.run.models[0].ran.source, 'shipped', 'what it needs is kept all the same');
  await assert.rejects(hub.api(`community/bench/${x.run.id}/0`), e => e.status === 400 && /not open yet/.test(e.body.error));
  const w = await openWindow(hub, { view: 'tests' }); t.after(() => w.close()); (await w.until(() => w.button('Past results'), 'the list of tests')).click(); w.doc.querySelector('.ev-run').click();
  await w.until(() => w.doc.querySelector('.ev-speed'), 'the figures'); assert.ok(!/publish/i.test(w.doc.querySelector('.ev-table').textContent));
  assert.strictEqual(config(hub).install, undefined, 'no setup number is made');
  // the collection opens, and nobody was asked about everyday sharing
  const c = await collector(); t.after(() => c.close());
  await hub.kill(); const file = path.join(hub.data, 'config.json'); const cfg = JSON.parse(fs.readFileSync(file, 'utf8')); fs.writeFileSync(file, JSON.stringify({ ...cfg, community: { endpoint: c.url } })); await hub.restart();
  const { row } = await hub.api(`community/bench/${x.run.id}/0`); await hub.api('community/bench', POST({ test: x.run.id, k: 0, row }));
  const st = await hub.api('community'); assert.deepStrictEqual([c.rows.size, st.on, st.asked, st.joinedAt], [1, false, false, null]);
});

test('a model RoundHouse does not know to be public is named only when the person ticks it', { timeout: 120000 }, async t => {
  const c = await collector(); t.after(() => c.close());
  const { hub, speed } = await hubWith(t, { ROUNDHOUSE_COMMUNITY_URL: c.url }, false);
  const x = await speed(['llama-cpp']), { row, named } = await hub.api(`community/bench/${x.run.id}/0`);
  assert.strictEqual(row.model.repo, null); assert.ok(!/bartowski|Example/.test(JSON.stringify(row))); assert.deepStrictEqual(named, { ...row, model: { repo: 'bartowski/Example-8B-GGUF', quant: 'Q4_K_M', format: 'gguf' } });
  await assert.rejects(hub.api('community/bench', POST({ test: x.run.id, k: 0, row: named })), e => e.status === 409, 'the name is never sent without the tick');
  const w = await openWindow(hub, { view: 'tests' }); t.after(() => w.close()); (await w.until(() => w.button('Past results'), 'the list of tests')).click(); w.doc.querySelector('.ev-run').click();
  await w.until(() => w.button('Publish this speed'), 'the button'); w.button('Publish this speed').click(); await w.until(() => w.doc.querySelector('.sheet .cm-check input'), 'the choice');
  assert.deepStrictEqual(JSON.parse(w.doc.querySelector('.sheet .cm-json').textContent), row, 'not ticked to begin with');
  const box = w.doc.querySelector('.sheet .cm-check input'); box.checked = true; box.fire('change'); assert.deepStrictEqual(JSON.parse(w.doc.querySelector('.sheet .cm-json').textContent), named);
  w.button('Publish').click(); await w.until(() => c.rows.size === 1, 'the speed to be sent'); assert.deepStrictEqual(c.calls.at(-1).body.rows, [named]);
});
