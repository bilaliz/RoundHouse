'use strict';
// The "Your workflows" page (public/features/workflows.js) drawn with a stand-in for the window's element helper: the
// list, a file taken in, a slot corrected, a check with nodes to allow, and what the Try page is given.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const W = require('../../lib/comfy/workflows');

function page() {
  const el = (tag, a = {}, ...kids) => { const e = { tag, a: a || {}, kids: kids.flat(Infinity).filter(k => k != null && k !== false), on: {}, classList: { add() {}, remove() {} }, addEventListener: (k, f) => { e.on[k] = f; }, before() {}, click() { return (e.on.click || e.a.onclick)(); }, isConnected: true }; for (const k of ['value', 'disabled']) if (a && a[k] !== undefined) e[k] = a[k]; return e; };
  const sent = []; const answers = {}; const said = [];
  const box = { S: { view: 'workflows', media: { tab: 'images' }, status: { endpoint: 'http://127.0.0.1:7777/v1', instances: [] } }, VIEWS: {}, window: { SBMedia: { run: (b, t, e, f) => f }, SBComfy: { progress: () => ({ el: el('div'), stop() {} }) } },
    h: el, put: (e, ...k) => { e.kids = k.flat(Infinity).filter(x => x != null); }, head: (t, l, ...r) => el('head', {}, t, l, r), go: v => said.push(`go ${v}`), toast: m => said.push(m), copy: m => said.push(`copy ${m}`), attempt: f => f, ask: async q => { said.push(q.title); return true; }, renderMain: () => {},
    api: async (p, m, b) => { sent.push([p, m, b]); const a = answers[p]; if (!a) throw new Error(`not expected: ${p}`); return typeof a === 'function' ? a(b) : a; }, console, setTimeout, URL, Blob,
    FileReader: class { readAsDataURL(f) { this.result = `data:;base64,${f.b64}`; this.onload(); } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'features', 'workflows.js'), 'utf8'), box);
  const draw = () => box.VIEWS.workflows();
  const all = (e, f, out = []) => { if (e && typeof e === 'object') { if (f(e)) out.push(e); (e.kids || []).forEach(k => all(k, f, out)); } return out; };
  const text = e => (typeof e === 'object' ? (e.kids || []).map(text).join(' ') : String(e));
  const button = label => all(draw(), e => e.tag === 'button' && text(e) === label)[0];
  return { box, sent, answers, said, draw, all, text: () => text(draw()), button, find: f => all(draw(), f) };
}
const tick = () => new Promise(r => setTimeout(r, 5));
const LIST = { up: ['your ComfyUI'], problems: [{ file: '/x/bad.json', why: 'bad.json: it needs a "name".' }], yours: [{ id: 'mine', name: 'Mine', makes: 'pictures', model: 'workflow/mine', slots: { prompt: {}, image: {} }, pictures: { has: [], image: 'required' } }, { id: 'clip', name: 'Clip', makes: 'videos', model: 'workflow/clip', slots: { prompt: {} } }] };
const G = { 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } }, 2: { class_type: 'CLIPTextEncode', inputs: { text: 'hello', clip: ['1', 1] } }, 3: { class_type: 'KSampler', inputs: { seed: 1, steps: 4, model: ['1', 0], positive: ['2', 0], latent_image: ['4', 0] } }, 4: { class_type: 'EmptyLatentImage', inputs: { width: 64, height: 64 } }, 5: { class_type: 'SaveImage', inputs: { images: ['3', 0] } } };

test('the list, its problems, and what the Try page gets', async () => {
  const p = page(); p.answers['comfyui/workflows'] = LIST; p.draw(); await tick();
  const t = p.text(); for (const w of ['Mine', 'workflow/mine', 'Makes videos', 'Files that cannot be used', '/x/bad.json', 'Add a workflow']) assert.ok(t.includes(w), w);
  assert.deepStrictEqual(Array.from(p.box.window.SBWorkflows.instances(), i => i.id), ['workflow/mine'], 'pictures only');
  p.answers['comfyui/workflows'] = { ...LIST, up: [] }; p.box.S.wf.asked = 0; p.box.window.SBWorkflows.instances(); await tick(); assert.strictEqual(p.box.window.SBWorkflows.instances().length, 0, 'none while ComfyUI is closed');
});
test('a file is read, a guess corrected, and the workflow saved', async () => {
  const p = page(); p.answers['comfyui/workflows'] = LIST; p.draw(); await tick();
  const g = W.guess(G); p.answers['comfyui/workflows/read'] = { from: 'file', draft: { name: '', makes: g.makes, slots: JSON.parse(JSON.stringify(g.slots)), output: g.output, workflow: G }, inputs: W.inputs(G) };
  p.find(e => e.tag === 'input' && e.a.type === 'file')[0].a.onchange({ target: { files: [{ name: 'my flow.json', size: 10, b64: 'e30=' }] } }); await tick();
  assert.ok(p.text().includes('Look over the new workflow')); assert.strictEqual(p.box.S.wf.edit.draft.name, 'my flow');
  p.answers['comfyui/workflows/slot'] = b => ({ slot: W.slotFor(b.workflow, b.name, b.node, b.input) });
  const seed = p.find(e => e.a.class === 'wf-slot').find(r => r.kids[0].kids[0].kids[0] === 'Steps'); const sel = p.all(seed, e => e.tag === 'select')[0];
  await sel.a.onchange({ target: { value: '["3","seed"]' } }); assert.strictEqual(JSON.stringify(p.box.S.wf.edit.draft.slots.steps.at), '[["3","seed"]]');
  await sel.a.onchange({ target: { value: '' } }); assert.strictEqual(p.box.S.wf.edit.draft.slots.steps, undefined);
  p.find(e => e.a.type === 'radio')[1].a.onchange(); assert.strictEqual(JSON.stringify(p.box.S.wf.edit.draft.match), '{"folders":["checkpoints"]}');
  p.find(e => e.a.placeholder === 'any name')[0].a.oninput({ target: { value: 'v1.5' } }); assert.strictEqual(p.box.S.wf.edit.draft.match.name, 'v1\\.5');
  p.answers['comfyui/workflows/save'] = { id: 'my-flow' }; p.answers['comfyui/workflows/my-flow/check'] = { up: true, where: 'your ComfyUI', missing: [], others: [], approved: true };
  await p.button('Save workflow').click(); await tick(); assert.strictEqual(p.box.S.wf.edit, null); assert.ok(p.said.includes('Workflow saved'));
});
test('a check says what is missing and asks about nodes that are not ComfyUI\'s own; delete names the workflow', async () => {
  const p = page(); p.answers['comfyui/workflows'] = LIST; p.draw(); await tick();
  p.answers['comfyui/workflows/mine/check'] = { up: true, where: 'your ComfyUI', missing: [{ kind: 'model', text: 'The model file gone.safetensors' }], others: [{ class: 'Fancy', from: 'pack', paid: false }], approved: false };
  await p.button('Check').click(); const t = p.text(); for (const w of ['Your ComfyUI lacks something', 'gone.safetensors', 'Allow these nodes', 'Fancy', 'from pack']) assert.ok(t.includes(w), w);
  p.answers['comfyui/workflows/mine/allow'] = {}; await p.button('Allow for this workflow').click(); assert.strictEqual(JSON.stringify(p.sent.find(s => /allow/.test(s[0]))[2]), '{"nodes":["Fancy"]}');
  await p.button('Try it').click(); assert.ok(p.button('Make one picture') && p.button('Choose a picture')); assert.ok(!p.sent.some(s => /images/.test(s[0])), 'opening it makes nothing');
  await assert.rejects(p.button('Make one picture').on.click(), /Say what the picture should show/);
  p.answers['comfyui/workflows/mine/delete'] = {}; await p.button('Delete').click(); assert.ok(p.said.includes('Delete Mine?'));
});
test('the Videos tab is offered the workflows that make videos, and Try it opens it on that one', async () => {
  const p = page(); p.answers['comfyui/workflows'] = LIST; p.draw(); await tick();
  assert.deepStrictEqual(Array.from(p.box.window.SBWorkflows.instances('videos'), i => [i.id, i.alias, i.pictures]).flat(), ['workflow/clip', 'workflow/clip', undefined]);
  p.box.S.media.inst = {}; const row = p.find(e => e.a.class === 'card wf-row')[1]; await p.all(row, e => e.tag === 'button' && e.a['aria-label'] === 'Try it: Clip')[0].click();
  assert.deepStrictEqual([p.box.S.media.tab, p.box.S.media.inst.videos], ['videos', 'workflow/clip']); assert.ok(p.said.includes('go try'));
});
