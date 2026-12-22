'use strict';
// Videos made by ComfyUI (engine spec sections 34 and 35.6): the ready-made video workflows, and the driver's "videos"
// provider asked directly, against test/fake-comfyui.js.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const T = require('../../lib/comfy/templates');
const comfy = require('../../lib/comfy');
const fake = require('../fake-comfyui');
const { freePort } = require('../harness');

const FILES = {
  checkpoints: ['v1-5-pruned-emaonly.safetensors', 'ltx-video-2b-v0.9.5.safetensors', 'ltxv-13b-0.9.8-dev.safetensors'],
  diffusion_models: ['wan2.2_ti2v_5B_fp16.safetensors', 'wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors', 'wan2.2_t2v_low_noise_14B_fp16.safetensors', 'wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors', 'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors', 'wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors', 'ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors'],
  text_encoders: ['umt5_xxl_fp8_e4m3fn_scaled.safetensors', 't5xxl_fp16.safetensors', 'gemma4_e2b_it_int8_convrot.safetensors', 'gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors'],
  vae: ['wan_2.1_vae.safetensors', 'wan2.2_vae.safetensors', 'ltx-2.5-audio-vae-bf16.safetensors', 'ltx-2.5-video-vae-bf16.safetensors'],
  latent_upscale_models: ['ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors'],
};
const was = { ...fake.files };
const info = () => { Object.assign(fake.files, FILES); const n = JSON.parse(JSON.stringify(fake.nodes())); for (const k of Object.keys(fake.files)) if (!(k in was)) delete fake.files[k]; Object.assign(fake.files, was); return n; };
const list = () => T.load().list;
const pick = (folder, file, i = info()) => T.match(list(), folder, file, i);

test('each video model takes its workflow, with the files that belong to it', () => {
  assert.strictEqual(pick('diffusion_models', FILES.diffusion_models[0]).template.id, 'wan22-5b');
  const t2v = pick('diffusion_models', FILES.diffusion_models[1]); assert.strictEqual(t2v.template.id, 'wan22-14b-t2v');
  assert.deepStrictEqual(t2v.picks, { low: 'wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors', encoder: FILES.text_encoders[0], vae: 'wan_2.1_vae.safetensors' }, 'the half of the same build, not the first in the list');
  const half = pick('diffusion_models', FILES.diffusion_models[2]); assert.strictEqual(half.template, null); assert.match(half.why, /second half of Wan 2\.2 14B\. Start the one with "high_noise"/);
  const i2v = pick('diffusion_models', FILES.diffusion_models[4]); assert.strictEqual(i2v.template.id, 'wan22-14b-i2v'); assert.match(i2v.picks.low, /i2v_low_noise/);
  const ltx = pick('checkpoints', FILES.checkpoints[1]); assert.strictEqual(ltx.template.id, 'ltx-video-2b'); assert.strictEqual(ltx.picks.encoder, 't5xxl_fp16.safetensors', 'not the umt5 one');
  assert.strictEqual(pick('checkpoints', FILES.checkpoints[2]).template, null, 'a family whose official workflow is another one');
  const l25 = pick('diffusion_models', FILES.diffusion_models[6]); assert.strictEqual(l25.template.id, 'ltx-2-5'); assert.deepStrictEqual(l25.picks, { encoder: FILES.text_encoders[3], vae: FILES.vae[3], audioVae: FILES.vae[2], upscaler: FILES.latent_upscale_models[0] });
  const i = info(); i.UNETLoader.input.required.unet_name[0] = i.UNETLoader.input.required.unet_name[0].filter(f => !/t2v_low/.test(f));
  assert.match(pick('diffusion_models', FILES.diffusion_models[1], i).why, /needs the low-noise half of Wan 2\.2/);
});
test('length, size, start picture and strength go where the workflow takes them', () => {
  const i = info(); const get = id => list().find(t => t.id === id); const fill = (id, file, values, picture) => T.fill(get(id), { file, values: { prompt: 'a fox', ...values }, picture }, i).prompt;
  const a = fill('wan22-5b', FILES.diffusion_models[0], { seconds: 5, width: 832, height: 480, seed: 3 });
  assert.deepStrictEqual([a[55].inputs.length, a[55].inputs.width, a[55].inputs.start_image, a[56], a[3].inputs.seed], [121, 832, undefined, undefined, 3]);
  assert.strictEqual(fill('wan22-5b', FILES.diffusion_models[0], { seconds: 2 })[55].inputs.length, 49);
  const b = fill('wan22-5b', FILES.diffusion_models[0], {}, 'roundhouse/p.png'); assert.deepStrictEqual([b[55].inputs.start_image, b[56].inputs.image], [['56', 0], 'roundhouse/p.png']);
  const c = fill('wan22-14b-t2v', FILES.diffusion_models[1], { guidance: 4 }); assert.deepStrictEqual([c[74].inputs.length, c[85].inputs.cfg, c[86].inputs.cfg, c[95].inputs.unet_name, c[96].inputs.unet_name], [81, 4, 4, FILES.diffusion_models[1], FILES.diffusion_models[3]]);
  assert.throws(() => fill('wan22-14b-i2v', FILES.diffusion_models[4], {}), /starts from a picture/); assert.throws(() => fill('wan22-14b-t2v', FILES.diffusion_models[1], {}, 'x.png'), /does not start from a picture/);
  const d = fill('ltx-video-2b', FILES.checkpoints[1], { seconds: 4, width: 704, height: 480 }, 'roundhouse/p.png'); assert.deepStrictEqual([d[77].inputs.length, d[77].inputs.width, d[72].inputs.latent_image, d[69].inputs.positive], [97, 704, ['77', 2], ['77', 0]]);
  const e = fill('ltx-2-5', FILES.diffusion_models[6], { seconds: 3 }, 'roundhouse/p.png'); assert.deepStrictEqual([e[356].inputs.length, e[366].inputs.frames_number, e[372].inputs.value, e[377].inputs.video_latent], [73, 73, 1280, ['357', 0]]);
  for (const v of [{ seconds: 60 }, { width: 700 }, { steps: 0 }]) assert.throws(() => fill('wan22-5b', FILES.diffusion_models[0], v), x => x.status === 400);
  for (const t of list().filter(x => x.makes === 'videos')) for (const s of t.sizes) { const [w, h] = s.split('x').map(Number); T.typed('width', t.slots.width, w); T.typed('height', t.slots.height, h); }
});

test('the provider: limits, a job followed to its file, a picture, a failure, and cancelling only its own', { timeout: 60000 }, async t => {
  const port = await freePort(); const base = `http://127.0.0.1:${port}`; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-comfy-video-'));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'fake-comfyui.js'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] }); t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise(r => child.stdout.once('data', r)); comfy.setData(dir); comfy.setPlaces(async () => [{ base, name: 'your ComfyUI' }]);
  const dbg = (p, body) => fetch(`${base}/debug/${p}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}).then(r => r.json());
  for (const [folder, files] of Object.entries(FILES)) await dbg('files', { folder, files });
  const P = comfy.videos; const target = file => ({ id: 'i1', kind: 'service', base, serviceModel: `diffusion_models/${file}`, modelName: 'Wan' });
  const wan = target(FILES.diffusion_models[0]);
  const until = async (tg, id, want) => { for (let k = 0; k < 300; k++) { const s = await P.status(tg, id); if (s.status === want) return s; if (['completed', 'failed'].includes(s.status)) assert.fail(JSON.stringify(s)); await new Promise(r => setTimeout(r, 20)); } assert.fail(`never ${want}`); };
  assert.deepStrictEqual(await P.limits(wan), { image: 'optional', sizes: T.load().list.find(x => x.id === 'wan22-5b').sizes, seconds: [1, 10], steps: [1, 100], guidance: [0, 30], seed: true, negative: true, usual: { size: '1280x704', seconds: 5, steps: 20, guidance: 5 } });
  const l = await P.limits(target(FILES.diffusion_models[4])); assert.deepStrictEqual([l.image, l.steps], ['required', undefined]);
  // a copy RoundHouse runs itself is a process with a port and the driver's model name
  assert.strictEqual((await P.limits({ id: 'p', kind: 'process', port, driverModel: wan.serviceModel, modelName: 'Wan' })).image, 'optional');
  await assert.rejects(P.limits({ ...wan, serviceModel: 'checkpoints/v1-5-pruned-emaonly.safetensors' }), /makes pictures/);

  await dbg('hold', { on: true });
  const a = await P.create(wan, { prompt: 'a fox', size: '832x480', seconds: 2, seed: 5, image: { buf: fake.PNG, type: 'image/png' } });
  const run = await until(wan, a.id, 'in_progress'); assert.ok(run.progress >= 0 && run.progress < 100);
  const b = await P.create(wan, { prompt: 'second' }); assert.strictEqual((await P.status(wan, b.id)).status, 'queued');
  const own = await dbg('own', { wait: true }); assert.strictEqual(await P.cancel(wan, own.id), false, 'the person\'s own job is left alone');
  assert.strictEqual(await P.cancel(wan, b.id), true); assert.ok(!(await dbg('calls')).pending.includes(b.id) && (await dbg('calls')).pending.includes(own.id));
  await dbg('hold', { on: false }); assert.deepStrictEqual(await until(wan, a.id, 'completed'), { status: 'completed', progress: 100 });
  const c = await P.content(wan, a.id); assert.strictEqual(c.type, 'video/mp4'); const got = []; for await (const x of c.stream) got.push(x); assert.ok(Buffer.concat(got).equals(fake.MP4));
  const sent = (await dbg('calls')).calls; const wf = sent.find(x => x.path === '/prompt').body.prompt; assert.match(wf[56].inputs.image, /^roundhouse\/[0-9a-f]{24}\.png$/); assert.strictEqual(wf[55].inputs.length, 49); assert.ok(sent.some(x => x.path === '/upload/image'));
  await dbg('fail', { node: '3' }); const f = await P.create(wan, { prompt: 'x' }); assert.match((await until(wan, f.id, 'failed')).error, /ComfyUI stopped at KSampler \(node 3\).*out of memory/);
  await assert.rejects(P.status(wan, '00000000-0000-4000-8000-000000000000'), e => e.gone === true && /no longer knows this video/.test(e.message));
  const n = (await dbg('calls')).calls.length; await assert.rejects(P.create(wan, { prompt: 'x', size: '700x700' }), e => e.status === 400); await assert.rejects(P.create(target(FILES.diffusion_models[4]), { prompt: 'x' }), /starts from a picture/); assert.strictEqual((await dbg('calls')).calls.length, n, 'a refused request sends nothing');

  // one of the person's own workflows that ends in a video
  const shipped = JSON.parse(fs.readFileSync(path.join(T.SHIPPED, 'wan22-5b.json'), 'utf8')); const g = shipped.workflow; g[37].inputs.unet_name = FILES.diffusion_models[0]; g[38].inputs.clip_name = FILES.text_encoders[0]; g[39].inputs.vae_name = 'wan2.2_vae.safetensors'; g[6].inputs.text = 'old';
  const x = require('../../lib/comfy/workflows').guess(g); assert.strictEqual(x.makes, 'videos');
  fs.mkdirSync(path.join(dir, 'comfyui', 'workflows'), { recursive: true }); fs.writeFileSync(path.join(dir, 'comfyui', 'workflows', 'clip.json'), JSON.stringify({ id: 'clip', name: 'Clip', makes: 'videos', slots: x.slots, output: x.output, workflow: g }));
  const mine = await comfy.videoTarget('workflow/clip'); assert.strictEqual(mine.base, base); assert.strictEqual((await P.limits(mine)).image, 'no');
  const m = await P.create(mine, { prompt: 'my own', seconds: 1 }); await until(mine, m.id, 'completed'); assert.strictEqual((await dbg('calls')).calls.filter(c2 => c2.path === '/prompt').pop().body.prompt[6].inputs.text, 'my own');
  await assert.rejects(comfy.videoTarget('workflow/none'), e => e.status === 404);
});
