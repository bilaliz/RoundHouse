'use strict';
// The ComfyUI plug-in (engine spec section 30) end to end, against test/fake-comfyui.js: its models listed and matched to
// workflow templates, a model no template fits listed but not startable, pictures through /v1/images/generations in both
// answer formats and several at once, ComfyUI's own errors in plain words with the node's name, values checked before
// anything is sent, Cancel touching only RoundHouse's own job, and Stop freeing ComfyUI's memory only after RoundHouse's
// own picture.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');

test('ComfyUI: models and templates, pictures, errors, limits, cancel and stop', { timeout: 180000 }, async t => {
  const port = await freePort(); const url = `http://127.0.0.1:${port}`;
  const comfy = spawn(process.execPath, [path.join(__dirname, '..', 'fake-comfyui.js'), '--port', String(port), '--gguf'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => comfy.kill());
  await new Promise((resolve, reject) => { comfy.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); comfy.once('exit', c => reject(new Error(`the fake ComfyUI ended (${c})`))); });
  const hub = await startHub({ engines: ['comfyui'], config: { engines: { comfyui: { address: url } } }, env: { ROUNDHOUSE_COMFY_POLL_MS: '50' } });
  t.after(() => hub.stop());
  const fake = async (p, body) => (await fetch(`${url}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
  const posts = async () => (await fake('/debug/calls')).calls;
  const gen = async body => { const r = await fetch(`${hub.base}/v1/images/generations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };

  // ---- the engine and its models ----
  const eng = await waitFor(async () => (await hub.api('engines')).engines.find(e => e.id === 'comfyui' && e.service && e.service.up), 20000, 'ComfyUI to answer');
  assert.deepStrictEqual([eng.found, eng.attach, eng.exe, eng.version, eng.settings.state], [true, true, null, '0.48.2-fake', 'none']);
  const lib = await waitFor(async () => { const l = await hub.api('library/rescan', { method: 'POST', body: {} }); return l.models.filter(m => m.format === 'comfyui').length === 7 && l; }, 20000, 'ComfyUI\'s models');
  const by = name => lib.models.find(m => m.name === name);
  for (const [name, note] of [['v1-5-pruned-emaonly', 'Stable Diffusion 1.x and 2.x checkpoint'], ['sd_xl_base_1.0', 'Stable Diffusion XL checkpoint'], ['flux1-dev-fp8', 'FLUX.1'], ['flux1-schnell-Q4_K_S', 'FLUX.1']]) {
    const m = by(name); assert.deepStrictEqual(m.runs, ['comfyui'], name); assert.strictEqual(m.category, 'media');
    assert.strictEqual(m.services.comfyui.note, `RoundHouse's ${note} workflow`);
  }
  // LoRAs, VAEs and text encoders are not models; a family with no template, and one whose encoder is missing, are
  // listed as running in ComfyUI itself, with the reason, and are not startable
  assert.ok(!lib.models.some(m => /clip_l|ae$|lora|t5xxl/i.test(m.name)));
  const wan = by('wan2.2_t2v_14B'), qwen = by('qwen_image_fp8');
  assert.deepStrictEqual(wan.runs, []); assert.strictEqual(wan.cannot.comfyui, 'Runs in ComfyUI itself; RoundHouse has no ready-made workflow for this kind yet.');
  assert.match(qwen.cannot.comfyui, /Qwen-Image workflow needs a text encoder named like qwen_2.5_vl_7b, and ComfyUI lists none/);
  await assert.rejects(hub.api('launch', { method: 'POST', body: { engine: 'comfyui', model: wan.id, values: {} } }), e => e.status === 409 && /Runs in ComfyUI itself; RoundHouse has no ready-made workflow/.test(e.message));
  assert.ok(!(await posts()).length, 'listing and matching sent ComfyUI nothing but GETs');

  // ---- start: nothing is loaded, only checked ----
  const start = async m => { const r = await hub.api('launch', { method: 'POST', body: { engine: 'comfyui', model: m.id, values: {} } }); await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === r.instance.id && i.status === 'ready'), 15000, `${m.name} ready`); return r.instance; };
  const flux = await start(by('flux1-dev-fp8'));
  assert.ok(!(await posts()).length, 'a start posts nothing to ComfyUI');
  assert.strictEqual((await hub.api('status')).instances.find(i => i.id === flux.id).endpoint, `${hub.base}/v1`, 'apps reach it at RoundHouse\'s own address');

  // ---- pictures, both answer formats, and several at once ----
  const b64 = await gen({ model: flux.alias, prompt: 'a lighthouse at dusk', size: '512x768', seed: 7 });
  assert.strictEqual(b64.status, 200, JSON.stringify(b64.json));
  assert.strictEqual(b64.json.data.length, 1); assert.strictEqual(b64.json.data[0].seed, 7);
  assert.strictEqual(Buffer.from(b64.json.data[0].b64_json, 'base64').subarray(1, 4).toString(), 'PNG');
  const sent = (await posts()).filter(c => c.path === '/prompt').pop().body;
  assert.match(sent.prompt_id, /^[0-9a-f-]{36}$/); assert.match(sent.client_id, /^roundhouse-/);
  assert.strictEqual(sent.prompt['4'].inputs.text, 'a lighthouse at dusk');
  assert.strictEqual(JSON.stringify(sent.prompt).split('a lighthouse at dusk').length, 2, 'the prompt is in its text slot only');
  assert.deepStrictEqual([sent.prompt['6'].inputs.width, sent.prompt['6'].inputs.height, sent.prompt['7'].inputs.seed, sent.prompt['1'].inputs.unet_name, sent.prompt['2'].inputs.clip_name2], [512, 768, 7, 'flux1-dev-fp8.safetensors', 't5xxl_fp8_e4m3fn.safetensors']);
  const two = await gen({ model: flux.alias, prompt: 'two cats', n: 2, response_format: 'url' });
  assert.strictEqual(two.status, 200, JSON.stringify(two.json)); assert.strictEqual(two.json.data.length, 2);
  assert.strictEqual((await posts()).filter(c => c.path === '/prompt').pop().body.prompt['6'].inputs.batch_size, 2, 'n becomes the workflow\'s batch size');
  for (const d of two.json.data) {
    assert.ok(d.url.startsWith(`${hub.base}/v1/images/files/`));
    const r = await fetch(d.url); assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('content-type'), 'image/png');
  }
  assert.strictEqual((await fetch(`${hub.base}/v1/images/files/${'0'.repeat(32)}.png`)).status, 404);
  // the Try page sends the common extras: steps, guidance (cfg_scale) and a negative prompt
  const sd = await start(by('v1-5-pruned-emaonly'));
  const extras = await gen({ model: sd.alias, prompt: 'a red apple', negative_prompt: 'blurry', steps: 12, cfg_scale: 5.5 });
  assert.strictEqual(extras.status, 200, JSON.stringify(extras.json));
  const sdSent = (await posts()).filter(c => c.path === '/prompt').pop().body.prompt;
  assert.deepStrictEqual([sdSent['2'].inputs.text, sdSent['3'].inputs.text, sdSent['5'].inputs.steps, sdSent['5'].inputs.cfg, sdSent['4'].inputs.width], ['a red apple', 'blurry', 12, 5.5, 512]);
  // anything but pictures is not ComfyUI's
  const chat = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: sd.alias, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual(chat.status, 400); assert.match((await chat.json()).error.message, /makes pictures: send it to \/v1\/images\/generations/);

  // ---- values are checked before anything is sent ----
  const before = (await posts()).length;
  for (const [body, re] of [
    [{ size: '3000x3000' }, /The width must be from 256 to 2,048, in steps of 16; it was 3000/],
    [{ size: '500x500' }, /in steps of 16/],
    [{ size: 'big' }, /Give the size as width x height/],
    [{ n: 9 }, /n must be a whole number from 1 to 4/],
    [{ steps: 'many' }, /Steps must be a whole number/],
    [{ prompt: '' }, /Say what the picture should show/],
    [{ prompt: ['a', 'b'] }, /Say what the picture should show/],
    [{ negative_prompt: 'blurry' }, /FLUX\.1 workflow has no place for the negative prompt/],
    [{ response_format: 'html' }, /response_format must be b64_json or url/],
  ]) { const r = await gen({ model: flux.alias, prompt: 'x', ...body }); assert.strictEqual(r.status, 400, JSON.stringify(body)); assert.match(r.json.error.message, re); }
  // a file ComfyUI no longer lists is not sent: ComfyUI's lists are read again before every picture
  await fake('/debug/files', { folder: 'diffusion_models', files: ['wan2.2_t2v_14B.safetensors', 'qwen_image_fp8.safetensors'] });
  const gone = await gen({ model: flux.alias, prompt: 'x' });
  assert.ok(gone.status === 409 || gone.status === 503, JSON.stringify(gone)); assert.match(gone.json.error.message, /does not list flux1-dev-fp8|no longer lists|does not list diffusion_models\/flux1-dev-fp8/);
  await fake('/debug/files', { folder: 'diffusion_models', files: ['flux1-dev-fp8.safetensors', 'wan2.2_t2v_14B.safetensors', 'qwen_image_fp8.safetensors'] });
  assert.strictEqual((await posts()).length, before, 'nothing was posted for a refused request');

  // ---- ComfyUI's own errors, in plain words with the node's name ----
  await fake('/debug/refuse', { class: 'DualCLIPLoader' });
  const missing = await gen({ model: flux.alias, prompt: 'x' });
  assert.strictEqual(missing.status, 502); assert.strictEqual(missing.json.error.type, 'comfyui_error');
  assert.match(missing.json.error.message, /ComfyUI does not have the node DualCLIPLoader, which this workflow needs\. A custom node may not be installed\./);
  await fake('/debug/refuse', { class: '' });
  await fake('/debug/fail', { node: '7' });
  const oom = await gen({ model: flux.alias, prompt: 'x' });
  assert.strictEqual(oom.status, 502); assert.match(oom.json.error.message, /ComfyUI stopped at KSampler \(node 7\): Allocation on device would exceed allowed memory/);

  // ---- Cancel touches only RoundHouse's own job ----
  await fake('/debug/hold', { on: true });
  const theirs = (await fake('/debug/own', {})).id;           // the person's own job, running in ComfyUI
  await waitFor(async () => (await fake('/debug/running')).waiting, 10000, 'their job to be running');
  const waiting = gen({ model: flux.alias, prompt: 'behind their job' });
  const job = await waitFor(async () => (await hub.api('comfyui/jobs')).jobs.find(j => j.instance === flux.id && j.state === 'queued' && j.ahead === 1), 10000, 'our job to wait behind theirs');
  assert.deepStrictEqual((await hub.api('comfyui/cancel', { method: 'POST', body: { instance: flux.id } })), { cancelled: true });
  const w = await waiting; assert.strictEqual(w.status, 499); assert.match(w.json.error.message, /cancelled/);
  const after1 = await fake('/debug/calls');
  assert.deepStrictEqual(after1.calls.filter(c => c.path === '/queue' || c.path === '/interrupt'), [{ path: '/queue', body: { delete: [job.id] } }]);
  assert.strictEqual(after1.running, theirs, 'their job still runs');
  // with nothing of ours in ComfyUI, Cancel sends nothing at all
  assert.deepStrictEqual(await hub.api('comfyui/cancel', { method: 'POST', body: { instance: flux.id } }), { cancelled: false });
  await fake('/debug/release', {});
  await waitFor(async () => !(await fake('/debug/running')).running, 10000, 'their job to end');
  // our job running: /interrupt with its own id, which ComfyUI acts on only while that job is the one running
  const runningOurs = gen({ model: flux.alias, prompt: 'cancel me while I run' });
  const job2 = await waitFor(async () => (await hub.api('comfyui/jobs')).jobs.find(j => j.instance === flux.id && j.state === 'running' && !j.endedAt), 10000, 'our job to run');
  await waitFor(async () => (await fake('/debug/running')).waiting, 10000, 'our job to reach its last step');
  await hub.api('comfyui/cancel', { method: 'POST', body: { job: job2.id } });
  assert.strictEqual((await runningOurs).status, 499);
  const ints = (await posts()).filter(c => c.path === '/interrupt');
  assert.deepStrictEqual(ints, [{ path: '/interrupt', body: { prompt_id: job2.id } }]);
  assert.ok(!(await posts()).some(c => (c.path === '/queue' && c.body.clear) || c.path === '/history'), 'the queue was never cleared and the history never touched');
  await fake('/debug/hold', { on: false });

  // ---- Stop: /free only after RoundHouse's own picture, when ComfyUI is idle ----
  const freed = async () => (await posts()).filter(c => c.path === '/free').length;
  const sdxl = await start(by('sd_xl_base_1.0'));          // made no picture: Stop leaves ComfyUI alone
  await hub.api(`instances/${sdxl.id}/stop`, { method: 'POST', body: {} });
  assert.strictEqual(await freed(), 0);
  assert.match((await hub.api(`instances/${sdxl.id}/logs`)).text, /made no picture with this model, so it loaded nothing/);
  assert.strictEqual((await gen({ model: sd.alias, prompt: 'one more' })).status, 200);
  await hub.api(`instances/${sd.id}/stop`, { method: 'POST', body: {} });
  assert.strictEqual(await freed(), 1);
  assert.deepStrictEqual((await posts()).filter(c => c.path === '/free')[0].body, { unload_models: true, free_memory: true });
  // after the person's own job ran last, Stop leaves ComfyUI's memory alone
  await fake('/debug/own', {});
  await waitFor(async () => { const c = await fake('/debug/calls'); return !c.running && !c.pending.length; }, 10000, 'their job to finish');
  await hub.api(`instances/${flux.id}/stop`, { method: 'POST', body: {} });
  assert.strictEqual(await freed(), 1);
  assert.match((await hub.api(`instances/${flux.id}/logs`)).text, /the last job ComfyUI ran was not RoundHouse's/);
});

test('ComfyUI: only an address on this computer is used', { timeout: 60000 }, async t => {
  const hub = await startHub({ engines: ['comfyui'], config: { engines: { comfyui: { address: 'http://192.0.2.10:8188' } } } });
  t.after(() => hub.stop());
  const e = (await hub.api('engines')).engines.find(x => x.id === 'comfyui');
  assert.strictEqual(e.service.up, false); assert.deepStrictEqual(e.service.tried, []);
  await assert.rejects(hub.api('comfyui/address', { method: 'POST', body: { address: '192.0.2.10:8188' } }), e2 => e2.status === 400 && /an address on this computer/.test(e2.message));
  const r = await hub.api('comfyui/address', { method: 'POST', body: { address: '127.0.0.1:9' } });
  assert.deepStrictEqual(r, { url: 'http://127.0.0.1:9', up: false });
});
