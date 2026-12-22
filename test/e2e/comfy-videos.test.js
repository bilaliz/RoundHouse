'use strict';
// Videos from ComfyUI through RoundHouse's address (spec sections 34 and 35.6), against test/fake-comfyui.js: a model on
// RoundHouse's own copy, a model in the person's ComfyUI, and a person's own workflow, which is no running model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');
const { PNG, MP4 } = require('../fake-comfyui');
const { buildForm } = require('../../lib/videos/http');

const FAKE = path.join(__dirname, '..', 'fake-comfyui.js');
const WAN = { diffusion_models: ['wan2.2_ti2v_5B_fp16.safetensors'], text_encoders: ['umt5_xxl_fp8_e4m3fn_scaled.safetensors'], vae: ['wan2.2_vae.safetensors'] };
const ENV = { ROUNDHOUSE_VIDEO_POLL_MS: '60', ROUNDHOUSE_VIDEO_LOST_MS: '2500', ROUNDHOUSE_COMFY_POLL_MS: '50' };
const jf = async (url, opt = {}) => { const r = await fetch(url, opt); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; };
const post = (base, body, headers = {}) => jf(`${base}/v1/videos`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const until = (base, id, status, headers = {}) => waitFor(async () => { const r = await jf(`${base}/v1/videos/${id}`, { headers }); if (status === 'completed' && r.body.status === 'failed') throw new Error(JSON.stringify(r.body.error)); return r.body.status === status && r.body; }, 30000, `${id} ${status}`);
const comfyAt = url => { const c = (p, body) => fetch(`${url}/debug/${p}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}).then(r => r.json()); c.sent = async p => (await c('calls')).calls.filter(x => x.path === p).map(x => x.body); return c; };
const models = async (base, headers = {}) => (await jf(`${base}/v1/models`, { headers })).body.data.map(m => m.id);
async function person(t, args = []) {
  const port = await freePort(); const child = spawn(process.execPath, [FAKE, '--port', String(port), ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); t.after(() => child.kill());
  await new Promise((resolve, reject) => { child.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); child.once('exit', c => reject(new Error(`the fake ComfyUI ended (${c})`))); });
  const url = `http://127.0.0.1:${port}`, dbg = comfyAt(url); for (const [folder, files] of Object.entries(WAN)) await dbg('files', { folder, files });
  return { url, dbg, child };
}
// a person's own workflow that makes a video, with the files inside it; picture: it starts from one
const flow = (name, { picture = false, custom = false } = {}) => {
  const f = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'comfy', 'templates', 'wan22-5b.json'), 'utf8')); const g = f.workflow;
  g[37].inputs.unet_name = WAN.diffusion_models[0]; g[38].inputs.clip_name = WAN.text_encoders[0]; g[39].inputs.vae_name = WAN.vae[0];
  const slots = Object.fromEntries(['prompt', 'negative', 'width', 'height', 'seconds', 'seed', 'steps'].map(k => [k, f.slots[k]]));
  if (picture) { g[56] = { class_type: 'LoadImage', inputs: { image: 'x.png' } }; g[55].inputs.start_image = ['56', 0]; slots.image = { type: 'image', at: [['56', 'image']] }; }
  if (custom) { g[90] = { class_type: 'FancySharpen', inputs: { image: ['8', 0], strength: 1 } }; g[57].inputs.images = ['90', 0]; }
  return JSON.stringify({ id: name, name: `My ${name}`, makes: 'videos', slots, output: '58', workflow: g });
};
async function ranges(base, id, headers = {}) {
  const at = `${base}/v1/videos/${id}/content`; const full = await fetch(at, { headers }); assert.strictEqual(full.status, 200); assert.ok(Buffer.from(await full.arrayBuffer()).equals(MP4));
  const part = await fetch(at, { headers: { ...headers, Range: 'bytes=4-11' } }); assert.strictEqual(part.status, 206); assert.strictEqual(part.headers.get('content-range'), `bytes 4-11/${MP4.length}`); assert.ok(Buffer.from(await part.arrayBuffer()).equals(MP4.subarray(4, 12)));
}

test('RoundHouse\'s own copy makes videos: its model and a workflow, a restart in between, cancel, and the copy being stopped', { timeout: 240000 }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-comfyvid-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const [d, l] of Object.entries(WAN)) for (const f of l) { fs.mkdirSync(path.join(tmp, 'models', d), { recursive: true }); fs.writeFileSync(path.join(tmp, 'models', d, f), 'x'.repeat(100)); }
  const copy = path.join(tmp, 'copy'); fs.mkdirSync(copy); fs.writeFileSync(path.join(copy, 'main.py'), `require(${JSON.stringify(FAKE)}).asOwn();\n`);
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'comfyui-own.json'), 'utf8')); const here = a => a.filter(x => x !== '-s').map(x => x.replaceAll('{engine_dir}', copy));
  m.command = here(m.command); m.help = m.help.map(here); m.cwd = copy; delete m.engineDir; delete m.version; delete m.linux; delete m.mac; m.detect.command = ['{exe}', path.join(copy, 'main.py'), '--help']; m.executable = { env: ['ROUNDHOUSE_FAKE_NODE'], candidates: [] };
  const hub = await startHub({ engines: [], config: { roots: [path.join(tmp, 'models')] }, env: ENV, files: { 'engines/comfyui-own.json': JSON.stringify(m), 'comfyui/workflows/clip.json': flow('clip') } }); t.after(() => hub.stop());
  assert.match((await post(hub.base, { model: 'workflow/clip', prompt: 'x' })).body.error.message, /ComfyUI is not running/);
  const model = await waitFor(async () => (await hub.api('library/rescan', { method: 'POST', body: {} })).models.find(x => /^wan2/.test(x.name) && (x.runs || []).includes('comfyui-own')), 30000, 'the model on the copy');
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'comfyui-own', model: model.id, values: {} } });
  const inst = await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === instance.id && i.status === 'ready'), 30000, 'the copy');
  const dbg = comfyAt(`http://127.0.0.1:${inst.port}`); const names = await models(hub.base); assert.deepStrictEqual([...names].sort(), [inst.alias, 'workflow/clip'].sort());

  const a = await post(hub.base, { model: inst.alias, prompt: 'a fox', seconds: 2, size: '832x480', seed: 4 }); assert.strictEqual(a.status, 200, JSON.stringify(a.body)); await until(hub.base, a.body.id, 'completed'); await ranges(hub.base, a.body.id);
  assert.strictEqual((await dbg.sent('/prompt'))[0].prompt[55].inputs.length, 49);
  const pic = await jf(`${hub.base}/v1/images/generations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: inst.alias, prompt: 'x' }) }); assert.strictEqual(pic.status, 400); assert.match(pic.body.error.message, /\/v1\/videos/);

  // both are followed on after RoundHouse was ended and started again, the workflow's even with its file gone
  await dbg('hold', { on: true }); const b = (await post(hub.base, { model: inst.alias, prompt: 'one' })).body, c = await post(hub.base, { model: 'workflow/clip', prompt: 'two', seconds: 1 }); assert.strictEqual(c.status, 200, JSON.stringify(c.body)); assert.strictEqual(c.body.model, 'workflow/clip');
  await until(hub.base, b.id, 'in_progress'); await hub.kill(); fs.rmSync(path.join(hub.data, 'comfyui', 'workflows', 'clip.json')); await hub.restart();
  assert.ok(['queued', 'in_progress'].includes((await jf(`${hub.base}/v1/videos/${c.body.id}`)).body.status)); await dbg('hold', { on: false });
  await until(hub.base, b.id, 'completed'); await until(hub.base, c.body.id, 'completed'); await ranges(hub.base, c.body.id);

  fs.writeFileSync(path.join(hub.data, 'comfyui', 'workflows', 'clip.json'), flow('clip')); await dbg('hold', { on: true });
  const d = (await post(hub.base, { model: inst.alias, prompt: 'three' })).body; await until(hub.base, d.id, 'in_progress');
  assert.deepStrictEqual((await jf(`${hub.base}/v1/videos/${d.id}`, { method: 'DELETE' })).body, { id: d.id, object: 'video.deleted', deleted: true }); assert.strictEqual((await dbg.sent('/interrupt')).length, 1);
  const e = (await post(hub.base, { model: 'workflow/clip', prompt: 'four' })).body; await until(hub.base, e.id, 'in_progress');
  await hub.api(`instances/${inst.id}/stop`, { method: 'POST' }); assert.match((await until(hub.base, e.id, 'failed')).error.message, /ComfyUI \(RoundHouse's copy\) ended before the video was ready/);
});

test('the person\'s ComfyUI: a model and their own workflows, with a picture, another device\'s key, limits, cancel, and ComfyUI closing', { timeout: 240000 }, async t => {
  const P = await person(t, ['--custom']); const netPort = await freePort();
  const hub = await startHub({ engines: ['comfyui'], config: { engines: { comfyui: { address: P.url } } }, env: ENV, files: { 'comfyui/workflows/clip.json': flow('clip'), 'comfyui/workflows/from.json': flow('from', { picture: true }), 'comfyui/workflows/sharp.json': flow('sharp', { custom: true }) } }); t.after(() => hub.stop());
  const model = await waitFor(async () => (await hub.api('library/rescan', { method: 'POST', body: {} })).models.find(x => /^wan2/.test(x.name) && (x.runs || []).includes('comfyui')), 30000, 'the model'); assert.strictEqual(model.meta.task, 'text-to-video');
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'comfyui', model: model.id, values: {} } }); const inst = await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === instance.id && i.status === 'ready'), 30000, 'ready');
  const names = await models(hub.base); assert.strictEqual(new Set(names).size, names.length); assert.deepStrictEqual([...names].sort(), [inst.alias, 'workflow/clip', 'workflow/from', 'workflow/sharp'].sort());
  const limits = async id => hub.api(`videos/limits?instance=${encodeURIComponent(id)}`); assert.strictEqual((await limits(inst.id)).limits.image, 'optional'); assert.strictEqual((await limits('workflow/from')).limits.image, 'required'); assert.match((await limits('workflow/none')).none, /no workflow named/);

  // a form with a start picture, to the model and to the workflow that needs one
  const form = (name, prompt) => { const f = buildForm({ model: name, prompt, seconds: '1' }, { input_reference: { buf: PNG, type: 'image/png', filename: 'a.png' } }); return jf(`${hub.base}/v1/videos`, { method: 'POST', headers: { 'Content-Type': f.type }, body: f.body }); };
  for (const name of [inst.alias, 'workflow/from']) { const r = await form(name, `from a picture, ${name}`); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); await until(hub.base, r.body.id, 'completed'); await ranges(hub.base, r.body.id); assert.match((await P.dbg.sent('/prompt')).pop().prompt[56].inputs.image, /^roundhouse\/[0-9a-f]{24}\.png$/); }
  let n = (await P.dbg.sent('/prompt')).length;
  for (const [body, code, re] of [[{ model: 'workflow/from', prompt: 'x' }, 400, /starts from a picture/], [{ model: 'workflow/none', prompt: 'x' }, 404, /no workflow named/], [{ model: 'workflow/clip', prompt: 'x', guidance_scale: 3 }, 400, /does not take prompt strength/], [{ model: 'workflow/clip', prompt: 'x', seconds: 90 }, 400, /from 1 to 10/]]) { const r = await post(hub.base, body); assert.strictEqual(r.status, code, JSON.stringify(r.body)); assert.match(r.body.error.message, re); }

  // another device: its key may use a workflow, never allow one, and sees only its own videos
  const made = await hub.api('network/enable', { method: 'POST', body: { port: netPort, bind: '127.0.0.1', name: 'tablet' } }); const key = { Authorization: `Bearer ${made.newKey.key}` }, net = `http://127.0.0.1:${netPort}`;
  const no = await post(net, { model: 'workflow/sharp', prompt: 'x' }, key); assert.strictEqual(no.status, 409); assert.strictEqual(no.body.error.type, 'roundhouse_workflow_approval'); assert.match(no.body.error.message, /FancySharpen/);
  assert.strictEqual((await jf(`${net}/api/comfyui/workflows/sharp/allow`, { method: 'POST', headers: { ...key, 'Content-Type': 'application/json' }, body: '{"nodes":["FancySharpen"]}' })).status, 404); assert.strictEqual((await post(net, { model: 'workflow/sharp', prompt: 'x' }, key)).status, 409); assert.strictEqual((await P.dbg.sent('/prompt')).length, n, 'nothing ran');
  await hub.api('comfyui/workflows/sharp/allow', { method: 'POST', body: { nodes: ['FancySharpen'] } });
  const theirs = await post(net, { model: 'workflow/sharp', prompt: 'x' }, key); assert.strictEqual(theirs.status, 200, JSON.stringify(theirs.body)); await until(net, theirs.body.id, 'completed', key); await ranges(net, theirs.body.id, key);
  assert.strictEqual((await jf(`${hub.base}/v1/videos/${theirs.body.id}`)).status, 404); assert.deepStrictEqual((await jf(`${net}/v1/videos`, { headers: key })).body.data.map(v => v.id), [theirs.body.id]);

  // eight at a time for one target; cancelling a waiting one touches only it
  await P.dbg('hold', { on: true }); const own = await P.dbg('own', {}); const many = []; for (let k = 0; k < 8; k++) { const r = await post(hub.base, { model: 'workflow/clip', prompt: 'x' }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); many.push(r.body.id); }
  assert.strictEqual((await post(hub.base, { model: 'workflow/clip', prompt: 'x' })).status, 429);
  for (const id of many.slice(1)) assert.deepStrictEqual((await jf(`${hub.base}/v1/videos/${id}`, { method: 'DELETE' })).body, { id, object: 'video.deleted', deleted: true });
  const q = await P.dbg('calls'); assert.strictEqual(q.running, own.id, 'the person\'s own job goes on'); assert.strictEqual(q.pending.length, 1); assert.deepStrictEqual(await P.dbg.sent('/interrupt'), []);
  await P.dbg('hold', { on: false }); await until(hub.base, many[0], 'completed');

  // ComfyUI closes in the middle of one
  await P.dbg('hold', { on: true }); const last = (await post(hub.base, { model: 'workflow/clip', prompt: 'x' })).body; await until(hub.base, last.id, 'in_progress'); P.child.kill();
  assert.match((await until(hub.base, last.id, 'failed')).error.message, /ComfyUI.* stopped answering before the video was ready/);
  await waitFor(async () => !(await models(hub.base)).some(x => x.startsWith('workflow/')), 20000, 'the names to go'); assert.strictEqual((await post(hub.base, { model: 'workflow/clip', prompt: 'x' })).status, 503);
});
