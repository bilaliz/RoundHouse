'use strict';
// Videos (spec section 34) without a server: which provider is used, the plug-in block's check and requests, reading an
// upload and an answer, ranges, and the Videos tab drawn into a stand-in page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os'), vm = require('vm'), http = require('http');
const { PassThrough } = require('stream');
const V = require('../../public/features/media-videos.js');
const H = require('../../lib/videos/http');
const block = require('../../lib/videos/block');
const videos = require('../../lib/videos');
const { file } = require('../fake-video');

const ROOT = path.join(__dirname, '..', '..');
const plugin = id => JSON.parse(fs.readFileSync(path.join(ROOT, 'engines', `${id}.json`), 'utf8'));
const tick = ms => new Promise(r => { setTimeout(r, ms); });
const until = async fn => { for (let k = 0; k < 400; k++) { const v = await fn(); if (v) return v; await tick(20); } throw new Error('waited too long'); };

test('the provider: the driver first, then the adapter, then the plug-in\'s own block; none is said as none', () => {
  const own = { videos: { x: 1 } }, drv = { limits() {} }, ada = { limits() {} }, blk = { limits() {} };
  const get = (o, t = { engine: 'e', kind: 'service' }) => videos.providerFor(t, { manifestOf: () => own, blockOf: () => blk, ...o });
  assert.strictEqual(get({ driverOf: () => ({ videos: drv }), adapterOf: () => ({ videos: ada }) }), drv);
  assert.strictEqual(get({ driverOf: () => ({ videos: drv }), adapterOf: () => ({ videos: ada }) }, { engine: 'e', kind: 'process' }), drv, 'a process plug-in may name a driver too (spec section 35)');
  assert.strictEqual(get({ driverOf: () => ({}), adapterOf: () => ({ videos: ada }) }), ada);
  assert.strictEqual(get({ driverOf: () => null, adapterOf: () => null }), blk); assert.strictEqual(get({}), blk, 'no adapters in this RoundHouse');
  assert.strictEqual(get({ manifestOf: () => ({}) }), null); assert.strictEqual(get({ manifestOf: () => null }), null);
});

test('a stand-in provider from start to file: kept without the words, counted once, cancelled only its own', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-videos-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inst = { id: 'i1', engine: 'e', engineName: 'Stand-in', modelName: 'Clip', alias: 'clip', kind: 'process', status: 'ready' }; const seen = []; let looks = 0; const cancelled = [];
  const prov = { limits: async () => ({ image: 'no', seconds: [1, 8] }), create: async (x, job) => { seen.push(job); return { id: `job${seen.length}` }; }, status: async (x, id) => (id === 'job1' && ++looks > 1 ? { status: 'completed' } : { status: 'in_progress', progress: 50 }),
    content: async () => ({ type: 'video/mp4', buf: file('x') }), cancel: async (x, id) => { cancelled.push(id); return true; } };
  const count = []; const make = () => videos.create({ dir, runner: { list: () => [inst] }, manifestOf: () => ({ id: 'e' }), adapterOf: () => ({ videos: prov }), started: j => count.push(['start', j.id]), ended: j => count.push(['end', j.status]) });
  const store = make(); const ask = body => store.start({ target: inst, request: videos.readRequest({ parsed: body, type: 'application/json' }) });
  const j = await ask({ prompt: 'secret words', seconds: 3 }); assert.deepStrictEqual(seen[0], { prompt: 'secret words', seconds: 3 });
  await until(() => j.status === 'completed'); assert.ok(fs.readFileSync(path.join(dir, `${j.id}.mp4`)).equals(file('x')));
  assert.ok(!fs.readFileSync(path.join(dir, 'jobs.json'), 'utf8').includes('secret')); assert.deepStrictEqual(count.map(c => c[0]), ['start', 'end']);
  await assert.rejects(ask({ prompt: 'x', seconds: 9 }), /from 1 to 8 seconds/); await assert.rejects(ask({ prompt: 'x', steps: 5 }), /does not take steps/);
  await assert.rejects(ask({ prompt: 'x', input_reference: `data:image/png;base64,${Buffer.from('89504e470d0a1a0a00000000', 'hex').toString('base64')}` }), /from words only/);
  const more = []; for (let k = 0; k < 8; k++) more.push(await ask({ prompt: 'x' }));
  await assert.rejects(ask({ prompt: 'x' }), e => e.status === 429);
  const res = () => { const r = { headersSent: false, writeHead(c) { r.code = c; }, end(b) { r.body = b && JSON.parse(b); } }; return r; };
  const r = res(); await store.handle({ req: { method: 'DELETE', headers: {} }, res: r, url: new URL(`http://x/v1/videos/${more[0].id}`) }); assert.strictEqual(r.body.deleted, true); assert.deepStrictEqual(cancelled, ['job2']);
  // another key asks for the same id: the answer for an id that does not exist
  const a = res(), b = res(); await store.handle({ req: { method: 'GET', headers: {} }, res: a, url: new URL(`http://x/v1/videos/${j.id}`), owner: 'k2' }); await store.handle({ req: { method: 'GET', headers: {} }, res: b, url: new URL('http://x/v1/videos/video_none'), owner: 'k2' });
  assert.strictEqual(a.code, 404); assert.deepStrictEqual(a.body, b.body);
  for (const m of more) if (m.status !== 'failed') await store.handle({ req: { method: 'DELETE', headers: {} }, res: res(), url: new URL(`http://x/v1/videos/${m.id}`) });
  const status = prov.status; prov.status = async () => ({ status: 'failed', error: 'Prompt "red fox" was refused' }); const f = await ask({ prompt: 'red fox' }); await until(() => f.status === 'failed'); assert.strictEqual(f.error, 'Prompt "…" was refused'); prov.status = status;
  store.quit(); const again = make(); const c = res(); await again.handle({ req: { method: 'GET', headers: {} }, res: c, url: new URL(`http://x/v1/videos/${j.id}`) }); assert.strictEqual(c.body.status, 'completed', 'read again at the start');
});

test('every shipped "videos" passes the check, and the loader refuses a wrong one with the reason', () => {
  const withVideos = fs.readdirSync(path.join(ROOT, 'engines')).map(f => f.replace(/\.json$/, '')).filter(id => plugin(id).videos);
  assert.deepStrictEqual(withVideos.sort(), ['lemonade', 'localai', 'localai-docker', 'sd-cpp', 'sglang-diffusion', 'sglang-diffusion-docker', 'sglang-diffusion-wsl', 'vllm-omni', 'vllm-omni-docker', 'vllm-omni-wsl', 'xinference', 'xinference-wsl']);
  for (const id of withVideos) { assert.strictEqual(V.check(plugin(id).videos), null, id); assert.ok(plugin(id).videos.checked, `${id} says which version it was read from`); }
  const good = plugin('vllm-omni').videos; const bad = (o, re) => assert.match(String(V.check({ ...good, ...o })), re);
  bad({ create: { http: 'POST http://evil.example/x', as: 'json' } }, /create/); bad({ create: { http: 'POST /../x', as: 'json' } }, /create/); bad({ content: { http: 'GET /v1/{secret}' } }, /content/);
  bad({ status: { ...good.status, http: 'GET /v1/videos' } }, /status/); bad({ names: { prompt: '__proto__.x y' } }, /names/); bad({ surprise: 1 }, /surprise/); bad({ limits: { steps: [9, 1] } }, /limits/); bad({ answer: { body: true } }, /one long call/);
  assert.match(V.check([]), /object/);
  const E = require('../../lib/engines'); const here = v => { const { platforms, ...m } = plugin('localai-docker'); return E._normalize({ ...m, ...(v ? { videos: v } : {}) }, 'x.json'); };   // on whatever system the test runs
  assert.ok(here().videos); assert.throws(() => here({ create: {} }), /Its "videos" "create" needs/);
});

test('Xinference: its settings go as JSON text, a picture goes to the other address, and a size cannot go with it', async t => {
  const got = []; const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-vb-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const srv = http.createServer((req, res) => { const c = []; req.on('data', x => c.push(x)); req.on('end', () => { const body = Buffer.concat(c); if (req.method === 'GET') { res.end(JSON.stringify({ model_ability: ['text2video', 'image2video'] })); return; }
    got.push({ url: req.url, body: /json/.test(req.headers['content-type']) ? JSON.parse(body) : H.parseForm(body, req.headers['content-type']) }); res.end(JSON.stringify({ created: 1, data: [{ url: null, b64_json: file('x').toString('base64') }] })); }); });
  await new Promise(r => { srv.listen(0, '127.0.0.1', r); }); t.after(() => srv.close());
  const p = block.make(plugin('xinference'), { tmp }); const target = { id: 'i', kind: 'process', alias: 'wan', host: '127.0.0.1', port: srv.address().port };
  assert.strictEqual((await p.limits(target)).image, 'optional');
  const a = await p.create(target, { prompt: 'p', seconds: 2, fps: 8, size: '640x480', seed: 3 }); await until(async () => (await p.status(target, a.id)).status === 'completed');
  assert.strictEqual(got[0].url, '/v1/video/generations'); assert.strictEqual(typeof got[0].body.kwargs, 'string');
  assert.deepStrictEqual(JSON.parse(got[0].body.kwargs), { width: 640, height: 480, num_frames: 17, fps: 8, seed: 3 });
  const image = { buf: Buffer.from('89504e47', 'hex'), type: 'image/png' };
  await assert.rejects(p.create(target, { prompt: 'p', size: '640x480', image }), /together with a start picture/);
  await p.create(target, { prompt: 'p', image }); await until(() => got.length === 2); assert.strictEqual(got[1].url, '/v1/video/generations/image'); assert.ok(got[1].body.files.image.buf.equals(image.buf)); p.quit();
});

test('small parts: a form both ways, pictures and videos known by their bytes, ranges, base64 out of a stream cut anywhere', async () => {
  const buf = Buffer.from('a\r\n--b\r\n\0\xff', 'latin1'); const f = H.buildForm({ prompt: 'zwei Möwen\r\nam Meer' }, { input_reference: { buf, type: 'image/png', filename: 'a.png' } });
  const back = H.parseForm(f.body, f.type); assert.strictEqual(back.fields.prompt, 'zwei Möwen\r\nam Meer'); assert.ok(back.files.input_reference.buf.equals(buf));
  assert.throws(() => H.parseForm(Buffer.from('nothing'), 'multipart/form-data; boundary=x'), e => e.status === 400); assert.throws(() => H.parseForm(f.body, 'multipart/form-data'), e => e.status === 400);
  assert.strictEqual(H.pictureType(Buffer.from('<svg xmlns="x">')), null); assert.strictEqual(H.pictureType(Buffer.from('GIF89a........')), null);
  assert.strictEqual(H.videoType(file('x').subarray(0, 16)), 'video/mp4'); assert.strictEqual(H.videoType(Buffer.from('<html><body>....')), null);
  assert.deepStrictEqual(H.rangeOf('bytes=5-', 10), { start: 5, end: 9 }); assert.deepStrictEqual(H.rangeOf('bytes=0-99', 10), { start: 0, end: 9 }); assert.deepStrictEqual(H.rangeOf('bytes=-3', 10), { start: 7, end: 9 });
  assert.strictEqual(H.rangeOf('bytes=10-', 10), false); assert.strictEqual(H.rangeOf('bytes=0-1,4-5', 10) || null, null); assert.strictEqual(H.rangeOf(undefined, 10), null);
  const want = file('x').subarray(0, 5000); const json = JSON.stringify({ other: 'b64_json "x\\', data: [{ b64_json: want.toString('base64'), n: 1 }] });
  for (const size of [1, 7, 4096]) { const s = new PassThrough(), pick = s.pipe(new H.PickBase64('data.0.b64_json')); const out = []; pick.on('data', c => out.push(c)); for (let k = 0; k < json.length; k += size) s.write(json.slice(k, k + size)); s.end(); await new Promise((r, no) => { pick.on('end', r); pick.on('error', no); }); assert.ok(Buffer.concat(out).equals(want), `pieces of ${size}`); }
});

test('the page\'s words for a video, and its settings only where the engine takes them', () => {
  const v = { id: 'video_1', status: 'queued', progress: 0, created_at: 100, size: '832x480', seconds: '4', seed: 0, model: 'wan' };
  assert.strictEqual(V.stateText(v, 175000), 'Waiting for its turn · 1 min 15 s'); assert.strictEqual(V.stateText({ ...v, status: 'in_progress', progress: 40 }, 105000), 'Being made, 40% · 5 s');
  assert.strictEqual(V.facts({ ...v, completed_at: 190 }), '832 × 480 · 4 s long · seed 0 · made in 1 min 30 s');
  // the tab itself, drawn into a stand-in page
  class El { constructor(tag, a, kids) { this.tag = tag; this.a = a || {}; this.children = []; this.style = {}; this.isConnected = false; this.add(kids); }
    add(k) { for (const x of [k].flat(Infinity)) if (x != null && x !== false) this.children.push(x); } get text() { return this.children.map(c => (c instanceof El ? c.text : String(c))).join(' '); }
    all(fn) { return [this, ...this.children.filter(c => c instanceof El).flatMap(c => c.all(fn))].filter(fn); } setAttribute(k, x) { this.a[k] = x; } insertBefore(n) { this.children.push(n); } remove() {} get firstChild() { return this.children[0]; } }
  const h = (t, a, ...k) => new El(t, a, k); const put = (e, ...k) => { e.children = []; e.add(k); };
  const draw = (limits, list) => {
    const S = { view: 'try', media: { tab: 'videos' }, status: { features: { videos: { keep: { text: '7 days', maxMb: 4096 } } } } };
    const w = { SBVideos: V }; vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'features', 'videos.js'), 'utf8'), { window: w, S, h, put, icon: () => null, I: {}, gb: n => `${Math.round(n / 1e9)} GB`, explained: e => e, attempt: f => f, api: async () => ({}), setTimeout: () => 0, clearTimeout() {}, Date, console });
    S.vid.limits.i = limits; S.vid.list = list; return new El('div', {}, w.SBTryVideos({ id: 'i', alias: 'wan', modelName: 'Wan', engineName: 'Engine' }));
  };
  const full = draw({ limits: { image: 'optional', seconds: [1, 10], fps: [1, 30], steps: [1, 50], guidance: [0, 20], seed: true, negative: true } }, [{ ...v, status: 'completed', completed_at: 190 }, { ...v, id: 'video_2' }, { ...v, id: 'video_3', status: 'failed', error: { message: 'Out of memory' } }]);
  for (const w of ['Choose a start picture', 'Size', 'Length in seconds', 'Frames per second', 'Seed', 'Steps', 'Prompt strength', 'Leave out', 'Cancel', 'Download', 'Out of memory', 'kept for 7 days']) assert.ok(full.text.includes(w), w);
  assert.strictEqual(full.all(e => e.tag === 'video')[0].a.src, '/v1/videos/video_1/content');
  const few = draw({ limits: { image: 'no', sizes: [] } }, []); for (const w of ['start picture', 'Size', 'Length', 'Seed', 'More settings']) assert.ok(!few.text.includes(w), w);
  assert.ok(draw({ none: 'Engine does not make videos.' }, []).text.includes('does not make videos'));
});
