'use strict';
// A person's own workflows end to end (spec section 35.5), against test/fake-comfyui.js: reading a file runs nothing,
// saving, checking, allowing a node that is not ComfyUI's own, running by name through /v1, from a picture, editing,
// copying, deleting, and what is said while ComfyUI is closed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');
const { PNG } = require('../fake-comfyui');
const n = (class_type, inputs) => ({ class_type, inputs });

test('your own workflows: add, check, allow, run, edit, copy, delete', { timeout: 180000 }, async t => {
  const port = await freePort(); const url = `http://127.0.0.1:${port}`;
  const comfy = spawn(process.execPath, [path.join(__dirname, '..', 'fake-comfyui.js'), '--port', String(port), '--custom'], { stdio: ['ignore', 'pipe', 'pipe'] }); t.after(() => comfy.kill());
  await new Promise((resolve, reject) => { comfy.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); comfy.once('exit', c => reject(new Error(`the fake ComfyUI ended (${c})`))); });
  const hub = await startHub({ engines: ['comfyui'], config: { engines: { comfyui: { address: url } } }, env: { ROUNDHOUSE_COMFY_POLL_MS: '50' }, files: { 'comfyui/workflows/broken.json': '{"id":"broken"}' } }); t.after(() => hub.stop());
  const posts = async () => (await (await fetch(`${url}/debug/calls`)).json()).calls;
  const call = (p, body) => hub.api(`comfyui/workflows${p}`, body ? { method: 'POST', body } : {});
  const gen = async body => { const r = await fetch(`${hub.base}/v1/images/generations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  const names = async () => (await (await fetch(`${hub.base}/v1/models`)).json()).data.map(m => m.id);

  const graph = { 1: n('CheckpointLoaderSimple', { ckpt_name: 'v1-5-pruned-emaonly.safetensors' }), 2: n('CLIPTextEncode', { text: 'old', clip: ['1', 1] }), 3: n('CLIPTextEncode', { text: 'bad', clip: ['1', 1] }), 4: n('EmptyLatentImage', { width: 512, height: 512, batch_size: 1 }),
    5: n('KSampler', { seed: 1, steps: 4, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] }), 6: n('VAEDecode', { samples: ['5', 0], vae: ['1', 2] }), 8: n('FancySharpen', { image: ['6', 0], strength: 2 }), 7: n('SaveImage', { filename_prefix: 'mine', images: ['8', 0] }) };
  const r = await call('/read', { b64: Buffer.from(JSON.stringify(graph)).toString('base64') });
  assert.deepStrictEqual(r.draft.slots.prompt.at, [['2', 'text']]);
  await assert.rejects(call('/read', { b64: Buffer.from('{"nodes":[],"links":[]}').toString('base64') }), e => e.status === 400 && /Export \(API\)/.test(e.message));
  await assert.rejects(call('/save', { ...r.draft, name: ' ' }), /Give the workflow a name/);
  await assert.rejects(call('/save', { ...r.draft, name: 'x', slots: { prompt: { type: 'text', at: [['99', 'text']] } } }), /not in the workflow/);
  const { id } = await call('/save', { ...r.draft, name: '../My Sharp Pictures' }); assert.strictEqual(id, 'my-sharp-pictures');
  const l = await call(''); assert.deepStrictEqual(l.yours.map(w => w.model), ['workflow/my-sharp-pictures']); assert.deepStrictEqual(l.up, ['your ComfyUI']); assert.match(l.problems[0].why, /broken\.json/);
  assert.ok((await names()).includes('workflow/my-sharp-pictures'));

  // a node that is somebody else's program is named, and nothing runs until it is allowed
  const c = await call(`/${id}/check`, {}); assert.deepStrictEqual([c.up, c.missing, c.others, c.approved], [true, [], [{ class: 'FancySharpen', from: 'fancy-pack', paid: false }], false]);
  const no = await gen({ model: `workflow/${id}`, prompt: 'x' }); assert.strictEqual(no.status, 409); assert.match(no.json.error.message, /not ComfyUI's own \(FancySharpen\)/);
  assert.deepStrictEqual(await posts(), [], 'nothing was sent but GETs');
  await assert.rejects(call(`/${id}/allow`, { nodes: ['Other'] }), e => e.status === 409); await call(`/${id}/allow`, { nodes: ['FancySharpen'] });
  const ok = await gen({ model: `workflow/${id}`, prompt: 'a red "apple"', seed: 9 }); assert.strictEqual(ok.status, 200, JSON.stringify(ok.json)); assert.strictEqual(ok.json.data[0].seed, 9);
  const want = JSON.parse(JSON.stringify(graph)); want[2].inputs.text = 'a red "apple"'; want[5].inputs.seed = 9;
  assert.deepStrictEqual((await posts()).find(x => x.path === '/prompt').body.prompt, want, 'only the slots changed');
  assert.match((await gen({ model: 'workflow/none', prompt: 'x' })).json.error.message, /no workflow named/);
  const chat = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: `workflow/${id}`, messages: [] }) }); assert.strictEqual(chat.status, 400);

  // edit: the slots change and the allowance stays; a changed workflow is asked about again
  const f = (await call(`/${id}`)).workflow; f.slots.steps.label = 'Care'; await call('/save', f); assert.strictEqual((await call(`/${id}/check`, {})).approved, true);
  f.workflow[8].inputs.strength = 9; await call('/save', f); assert.strictEqual((await call(`/${id}/check`, {})).approved, false);
  const copy = await call(`/${id}/duplicate`, {}); assert.strictEqual(copy.id, 'my-sharp-pictures-copy');
  assert.strictEqual((await call(`/${copy.id}/check`, {})).approved, false, 'a copy is allowed by itself');
  await call(`/${copy.id}/delete`, {}); assert.deepStrictEqual((await call('')).yours.map(w => w.id), [id]);
  assert.ok(fs.existsSync(path.join((await call('')).dir, `${copy.id}.json.removed`)));
  await assert.rejects(call('/..%2F..%2Fconfig/delete', {}), e => e.status === 404);

  // from a picture
  const g2 = JSON.parse(JSON.stringify(graph)); delete g2[4]; delete g2[8]; g2[7].inputs.images = ['6', 0]; g2[9] = n('LoadImage', { image: 'was-on-my-disk.png' }); g2[10] = n('VAEEncode', { pixels: ['9', 0], vae: ['1', 2] }); g2[5].inputs.latent_image = ['10', 0];
  const r2 = await call('/read', { b64: Buffer.from(JSON.stringify(g2)).toString('base64') }); const two = await call('/save', { ...r2.draft, name: 'Redraw' });
  assert.deepStrictEqual((await call(`/${two.id}/check`, {})).missing, []);
  const edit = async file => { const form = new FormData(); form.append('model', `workflow/${two.id}`); form.append('prompt', 'as a painting'); form.append('seed', '4'); if (file) form.append('image', new Blob([file]), 'mine.png'); const x = await fetch(`${hub.base}/v1/images/edits`, { method: 'POST', body: form }); return { status: x.status, json: await x.json() }; };
  const done = await edit(PNG); assert.strictEqual(done.status, 200, JSON.stringify(done.json));
  const up = (await posts()).find(x => x.path === '/upload/image').body; assert.match(up.name, /^[0-9a-f]{24}\.png$/); assert.deepStrictEqual([up.subfolder, up.type], ['roundhouse', 'input']);
  assert.strictEqual((await posts()).filter(x => x.path === '/prompt').pop().body.prompt[9].inputs.image, `roundhouse/${up.name}`);
  const count = (await posts()).length; assert.match((await edit(Buffer.from('<svg/>'))).json.error.message, /PNG, JPEG or WebP/); assert.strictEqual((await edit(null)).status, 400);
  assert.match((await gen({ model: `workflow/${two.id}`, prompt: 'x' })).json.error.message, /send one with the request to \/v1\/images\/edits/); assert.strictEqual((await posts()).length, count);

  comfy.kill(); await waitFor(async () => !(await names()).some(x => x.startsWith('workflow/')), 20000, 'the names to go with ComfyUI');
  const off = await gen({ model: `workflow/${id}`, prompt: 'x' }); assert.strictEqual(off.status, 503); assert.match(off.json.error.message, /ComfyUI is not running/);
});
