'use strict';
// Videos at the shared address end to end (spec section 34), against stand-ins that answer in the real engines' shapes
// (test/fake-video.js) and are driven by the shipped plug-ins' own "videos" blocks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), http = require('http');
const { startHub, waitFor, freePort } = require('../harness');
const { file } = require('../fake-video');
const { buildForm } = require('../../lib/videos/http');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const FAST = { ROUNDHOUSE_VIDEO_POLL_MS: '60' };
const up = async (hub, engine) => {
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine, model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready'); return instance;
};
const jf = async (url, opt = {}) => { const r = await fetch(url, opt); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j, headers: r.headers }; };
const post = (base, body, headers = {}) => jf(`${base}/v1/videos`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const until = (base, id, status, headers = {}) => waitFor(async () => { const r = await jf(`${base}/v1/videos/${id}`, { headers }); return r.body.status === status && r.body; }, 20000, `${id} ${status}`);
const debug = async i => (await jf(`http://127.0.0.1:${i.port}/debug/videos`)).body;

test('vLLM-Omni: a video from words and one from a picture, its file with seeking, and one that fails', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-omni', 'fake'], env: FAST }); t.after(() => hub.stop());
  // nothing runs yet: reading still answers, asking for one says what is missing
  assert.deepStrictEqual((await jf(`${hub.base}/v1/videos`)).body.data, []);
  assert.strictEqual((await jf(`${hub.base}/v1/videos/video_nope`)).status, 404);
  const inst = await up(hub, 'fake-omni');
  const made = await post(hub.base, { model: inst.alias, prompt: 'a lighthouse at dusk', size: '832x480', seconds: '4', steps: 20, guidance_scale: 5, seed: 7, negative_prompt: 'blurry', output_path: '/etc' });
  assert.strictEqual(made.status, 200, JSON.stringify(made.body)); const v = made.body;
  assert.match(v.id, /^video_[0-9a-f]{32}$/); assert.strictEqual(v.object, 'video'); assert.strictEqual(v.seconds, '4'); assert.ok(!('prompt' in v));
  assert.strictEqual((await jf(`${hub.base}/v1/videos/${v.id}/content`)).status, 409, 'not ready yet');
  const done = await until(hub.base, v.id, 'completed'); assert.strictEqual(done.progress, 100); assert.ok(done.expires_at > done.completed_at);
  const got = (await debug(inst)).log;
  assert.deepStrictEqual(got[0], { prompt: 'a lighthouse at dusk', model: inst.alias, negative_prompt: 'blurry', seed: '7', num_inference_steps: '20', guidance_scale: '5', size: '832x480', seconds: '4' }, 'only what the engine takes, under its own names');
  await waitFor(async () => (await debug(inst)).log.some(x => x.was === 'done'), 5000, 'the engine\'s own copy let go');
  // the file: whole, a piece, the end, past the end, HEAD
  const whole = file('x'), at = `${hub.base}/v1/videos/${v.id}/content`;
  const full = await fetch(at); assert.strictEqual(full.status, 200); assert.strictEqual(full.headers.get('content-type'), 'video/mp4'); assert.ok(Buffer.from(await full.arrayBuffer()).equals(whole));
  const mid = await fetch(at, { headers: { Range: 'bytes=1000-1999' } }); assert.strictEqual(mid.status, 206); assert.strictEqual(mid.headers.get('content-range'), `bytes 1000-1999/${whole.length}`); assert.ok(Buffer.from(await mid.arrayBuffer()).equals(whole.subarray(1000, 2000)));
  const tail = await fetch(at, { headers: { Range: 'bytes=-10' } }); assert.ok(Buffer.from(await tail.arrayBuffer()).equals(whole.subarray(-10)));
  assert.strictEqual((await fetch(at, { headers: { Range: `bytes=${whole.length}-` } })).status, 416);
  const head = await fetch(at, { method: 'HEAD' }); assert.strictEqual(+head.headers.get('content-length'), whole.length);
  // a form with a start picture, as OpenAI's own library sends it
  const f = buildForm({ model: inst.alias, prompt: 'the boat sails', seconds: '2' }, { input_reference: { buf: PNG, type: 'application/octet-stream', filename: '../../x.png' } });
  const pic = await jf(`${hub.base}/v1/videos`, { method: 'POST', headers: { 'Content-Type': f.type }, body: f.body }); assert.strictEqual(pic.status, 200, JSON.stringify(pic.body));
  await until(hub.base, pic.body.id, 'completed');
  assert.deepStrictEqual((await debug(inst)).log.find(x => x.prompt === 'the boat sails').input_reference, { bytes: PNG.length, type: 'image/png' });
  // no length asked: this engine alone would make one still frame, so RoundHouse asks for 5 seconds and says so
  const lim = (await hub.api(`videos/limits?instance=${inst.id}`)).limits; assert.strictEqual(lim.usual.seconds, 5); assert.deepStrictEqual(lim.ours, ['seconds']);
  // a failed job is answered with an error status by this engine: the reason still arrives
  const bad = await post(hub.base, { prompt: 'fail please' }); const failed = await until(hub.base, bad.body.id, 'failed');
  assert.strictEqual(failed.error.message, 'CUDA out of memory');
  assert.match((await jf(`${hub.base}/v1/videos/${bad.body.id}/content`)).body.error.message, /CUDA out of memory/);
  // something that is not a video is never kept or served
  const junk = await until(hub.base, (await post(hub.base, { prompt: 'junk' })).body.id, 'failed'); assert.match(junk.error.message, /not a video/); assert.strictEqual((await debug(inst)).log.find(x => x.prompt === 'junk').seconds, '5');
  // wrong requests
  for (const [b, re] of [[{ prompt: '' }, /prompt/], [{ prompt: 'x', steps: 500 }, /Steps must be from 1 to 200/], [{ prompt: 'x', seconds: 1.5 }, /whole number of seconds/], [{ prompt: 'x', size: 'wide' }, /832x480/], [{ prompt: 'x', num_frames: 9 }, /seconds/],
    [{ prompt: 'x', input_reference: 'http://127.0.0.1:1/a.png' }, /does not fetch/], [{ prompt: 'x', input_reference: 'data:image/png;base64,PHN2Zz48L3N2Zz4=' }, /PNG, JPEG or WebP/], [{ prompt: 'refuse' }, /multiple of 16/]]) {
    const r = await post(hub.base, b); assert.strictEqual(r.status, 400, JSON.stringify([b, r.body])); assert.match(r.body.error.message, re);
  }
  assert.strictEqual((await jf(`${hub.base}/v1/videos/${v.id}`, { method: 'POST', body: '{}' })).status, 405);
  assert.strictEqual((await jf(`${hub.base}/v1/videos/${v.id}/remix`, { method: 'POST', body: '{}' })).status, 404);
  assert.strictEqual((await jf(`${hub.base}/v1/videos`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  // the list, and what is written down: one request per video however often it was asked about, and no prompt anywhere
  const list = (await jf(`${hub.base}/v1/videos?limit=2`)).body; assert.strictEqual(list.data.length, 2); assert.strictEqual(list.has_more, true);
  assert.strictEqual((await jf(`${hub.base}/v1/videos?after=${list.last_id}`)).body.data.length, 2);
  const reqs = (await hub.api('metrics/requests')).requests; assert.strictEqual(reqs.length, 4); assert.deepStrictEqual(reqs.map(r => r.status).sort(), [200, 200, 502, 502]);
  const perf = await hub.api(`perf/run/${inst.id}`); assert.ok(perf.requests.every(r => r.kind === 'video'));
  const all = []; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/json/.test(e.name)) all.push(fs.readFileSync(p, 'utf8')); } }; walk(hub.data);
  assert.ok(!all.some(x => /lighthouse at dusk|blurry/.test(x)), 'the words are not kept');
  // removing one takes its file
  const kept = path.join(hub.data, 'videos', `${v.id}.mp4`); assert.ok(fs.existsSync(kept));
  assert.deepStrictEqual((await jf(`${hub.base}/v1/videos/${v.id}`, { method: 'DELETE' })).body, { id: v.id, object: 'video.deleted', deleted: true }); assert.ok(!fs.existsSync(kept));
  // a model that does not make videos says so
  const chat = await up(hub, 'fake'); const no = await post(hub.base, { model: chat.alias, prompt: 'x' });
  if (chat.alias !== inst.alias) { assert.strictEqual(no.status, 400); assert.match(no.body.error.message, /does not make videos/); }
  assert.strictEqual((await post(hub.base, { prompt: 'no model named' })).status, 200, 'goes to the video model, not the newest');
});

test('stable-diffusion.cpp: its own job address, the video inside the answer, two jobs one after the other, cancel', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-sd'], env: FAST }); t.after(() => hub.stop());
  const inst = await up(hub, 'fake-sd');
  const a = (await post(hub.base, { prompt: 'slow one', input_reference: { image_url: `data:image/png;base64,${PNG.toString('base64')}` }, size: '480x480', seconds: 3, fps: 16, steps: 8 })).body;
  const b = (await post(hub.base, { prompt: 'big two' })).body;
  assert.strictEqual((await until(hub.base, a.id, 'in_progress')).status, 'in_progress'); await waitFor(async () => (await jf(`${hub.base}/v1/videos/${a.id}`)).body.progress === 25, 5000, 'its steps');
  assert.strictEqual((await jf(`${hub.base}/v1/videos/${b.id}`)).body.status, 'queued', 'the engine makes one at a time');
  assert.deepStrictEqual((await debug(inst)).log[0], { prompt: 'slow one', init_image: PNG.toString('base64').length, sample_params: { sample_steps: 8 }, width: 480, height: 480, fps: 16, video_frames: 49 });
  const del = (await jf(`${hub.base}/v1/videos/${a.id}`, { method: 'DELETE' })).body; assert.strictEqual(del.note, undefined);
  assert.ok((await debug(inst)).jobs[0].cancelled, 'the engine was told'); assert.strictEqual((await jf(`${hub.base}/v1/videos/${a.id}`)).status, 404);
  await until(hub.base, b.id, 'completed'); const r = await fetch(`${hub.base}/v1/videos/${b.id}/content`); assert.ok(Buffer.from(await r.arrayBuffer()).equals(file('big')), '24 MB out of base64, byte for byte');
});

test('SGLang diffusion says whether its model needs a picture; an engine that answers in one long call is a job too', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-sglang', 'fake-long'], env: { ...FAST, FAKE_TASK_TYPES: 'I2V' } }); t.after(() => hub.stop());
  const s = await up(hub, 'fake-sglang'); assert.deepStrictEqual((await hub.api(`videos/limits?instance=${s.id}`)).limits.usual, { seconds: 4, fps: 24 }, 'what it uses for any model'); assert.strictEqual((await hub.api(`videos/limits?instance=${s.id}`)).limits.image, 'required');
  const r = await post(hub.base, { model: s.alias, prompt: 'x' }); assert.strictEqual(r.status, 400); assert.match(r.body.error.message, /starts from a picture/);
  await hub.api(`instances/${s.id}/stop`, { method: 'POST' });
  const i = await up(hub, 'fake-long');
  const v = (await post(hub.base, { prompt: 'waves', seconds: 1 })).body; assert.strictEqual(v.status, 'queued');
  await until(hub.base, v.id, 'completed'); assert.strictEqual((await fetch(`${hub.base}/v1/videos/${v.id}/content`)).status, 200);
  assert.deepStrictEqual((await debug(i)).log[0], { prompt: 'waves', model: i.alias, fps: 16, num_frames: 17, response_format: 'b64_json' });
  assert.match((await until(hub.base, (await post(hub.base, { prompt: 'fail' })).body.id, 'failed')).error.message, /backend failed/);
  const slow = (await post(hub.base, { prompt: 'slow' })).body; await waitFor(async () => (await debug(i)).jobs.length === 3, 5000, 'asked');
  await jf(`${hub.base}/v1/videos/${slow.id}`, { method: 'DELETE' }); await waitFor(async () => (await debug(i)).jobs[2].cancelled, 5000, 'the call was dropped');
  assert.deepStrictEqual(fs.readdirSync(path.join(hub.data, 'videos', 'parts')), [], 'no halves left behind');
  // the model is stopped while one is being made
  const lost = (await post(hub.base, { prompt: 'slow' })).body; await hub.api(`instances/${i.id}/stop`, { method: 'POST' });
  assert.match((await until(hub.base, lost.id, 'failed')).error.message, /stopped/);
});

test('after RoundHouse restarts an app goes on polling the same id; an engine that dies ends its videos', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-omni'], env: FAST }); t.after(() => hub.stop());
  const inst = await up(hub, 'fake-omni');
  const old = (await post(hub.base, { prompt: 'one' })).body; await until(hub.base, old.id, 'completed');
  const v = (await post(hub.base, { prompt: 'slow two' })).body; await until(hub.base, v.id, 'in_progress');
  await hub.kill(); fs.writeFileSync(path.join(hub.data, 'videos', `video_${'0'.repeat(32)}.mp4`), 'x'); await hub.restart();
  assert.strictEqual((await fetch(`${hub.base}/v1/videos/${old.id}/content`)).status, 200, 'a finished one is still there');
  await waitFor(async () => !fs.existsSync(path.join(hub.data, 'videos', `video_${'0'.repeat(32)}.mp4`)), 5000, 'a file of no video is cleaned up');
  await until(hub.base, v.id, 'in_progress'); await jf(`http://127.0.0.1:${inst.port}/debug/video-finish`, { method: 'POST' });
  await until(hub.base, v.id, 'completed');
  const dies = (await post(hub.base, { prompt: 'slow three' })).body; await until(hub.base, dies.id, 'in_progress');
  await jf(`http://127.0.0.1:${inst.port}/debug/exit?code=3`, { method: 'POST' });
  assert.match((await until(hub.base, dies.id, 'failed')).error.message, /before the video was ready/);
});

test('huge uploads are refused in words; the kept size and age hold', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-omni'], env: { ...FAST, ROUNDHOUSE_VIDEO_KEEP_MB: '0.7' } }); t.after(() => hub.stop());
  await up(hub, 'fake-omni');
  for (const chunked of [false, true]) {
    const r = await new Promise((resolve, reject) => {
      const q = http.request(`${hub.base}/v1/videos`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(chunked ? {} : { 'Content-Length': 40 << 20 }) } }, res => { let s = ''; res.on('data', c => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, s })); });
      q.on('error', reject); const piece = Buffer.alloc(1 << 20, 97); let n = 0; const go = () => { while (n < 40) { n++; if (!q.write(piece)) return q.once('drain', go); } q.end(); }; go();
    });
    assert.strictEqual(r.status, 413); assert.match(r.s, /up to 20 MB/);
  }
  const ids = []; for (let k = 0; k < 3; k++) { const v = (await post(hub.base, { prompt: `v${k}` })).body; await until(hub.base, v.id, 'completed'); ids.push(v.id); }
  assert.strictEqual((await jf(`${hub.base}/v1/videos/${ids[0]}`)).status, 404, 'the oldest made room'); assert.strictEqual((await jf(`${hub.base}/v1/videos/${ids[2]}`)).status, 200);
  assert.match((await until(hub.base, (await post(hub.base, { prompt: 'big' })).body.id, 'failed')).error.message, /larger than/);
});

test('from other devices: a key is needed, and a key sees only its own videos', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-omni'], env: FAST }); t.after(() => hub.stop()); const inst = await up(hub, 'fake-omni');
  const port = await freePort(); const a = (await hub.api('network/enable', { method: 'POST', body: { port, bind: '127.0.0.1', name: 'a' } })).newKey, b = (await hub.api('network/keys', { method: 'POST', body: { name: 'b' } })).newKey;
  const net = `http://127.0.0.1:${port}`, A = { Authorization: `Bearer ${a.key}` }, B = { Authorization: `Bearer ${b.key}` };
  assert.strictEqual((await jf(`${net}/v1/videos`)).status, 401);
  const v = (await post(net, { model: inst.alias, prompt: 'mine' }, A)).body; await until(net, v.id, 'completed', A);
  // through a form that load on demand passes on under another name, the key goes along
  const f = buildForm({ model: 'tiny-test-Q4_K_M', prompt: 'form' }); const w = await jf(`${net}/v1/videos`, { method: 'POST', headers: { ...A, 'Content-Type': f.type }, body: f.body }); assert.strictEqual(w.status, 200, JSON.stringify(w.body));
  assert.strictEqual((await jf(`${net}/v1/videos`, { headers: A })).body.data.length, 2);
  for (const [where, h] of [[net, B], [hub.base, {}]]) {
    assert.deepStrictEqual((await jf(`${where}/v1/videos`, { headers: h })).body.data, []);
    for (const [p, method] of [['', 'GET'], ['/content', 'GET'], ['', 'DELETE']]) assert.strictEqual((await jf(`${where}/v1/videos/${v.id}${p}`, { method, headers: h })).status, 404);
  }
  assert.strictEqual((await fetch(`${net}/v1/videos/${v.id}/content`, { headers: { ...A, Range: 'bytes=0-9' } })).status, 206);
  const pre = await fetch(`${net}/v1/videos/${v.id}`, { method: 'OPTIONS' }); assert.match(pre.headers.get('access-control-allow-methods'), /DELETE/);
  assert.strictEqual((await jf(`${net}/v1/videos/${v.id}`, { method: 'DELETE', headers: A })).status, 200);
});

test('load on demand starts a video model for a request that names it', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-omni'], env: FAST }); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  await hub.api('ondemand', { method: 'POST', body: { enabled: true } });
  const r = await post(hub.base, { model: model.name, prompt: 'slow' }); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  await until(hub.base, r.body.id, 'in_progress'); const st = await hub.api('status'); const id = st.instances.find(i => i.status === 'ready').id;
  assert.strictEqual(st.features.ondemand.started[id].busy, 1, 'busy while the video is made, so it is not stopped as idle');
  await jf(`${hub.base}/v1/videos/${r.body.id}`, { method: 'DELETE' }); assert.strictEqual((await hub.api('status')).features.ondemand.started[id].busy, 0);
});
