// ComfyUI workflow templates (engine spec section 30): a workflow in ComfyUI's API format ("Save (API format)") with
// named slots, the only places a request's values go. RoundHouse ships one per model family (lib/comfy/templates/*.json);
// a person's own exported workflows go in <data>/comfyui/workflows/*.json in the same shape. Adding a family is adding a
// file. Nothing here talks to ComfyUI: the caller gives what ComfyUI's /object_info said about each node class.
'use strict';
const fs = require('fs');
const path = require('path');

const SHIPPED = path.join(__dirname, 'templates');
const TYPES = new Set(['text', 'int', 'number', 'file', 'image']);
// the slots a request can fill, and the file slots RoundHouse fills itself
const KNOWN = { model: 'file', prompt: 'text', negative: 'text', seed: 'int', width: 'int', height: 'int', steps: 'int', guidance: 'number', count: 'int', image: 'image', fps: 'number', seconds: 'number' };
const MAX_TEXT = 8000, MAX_NODES = 500;
const MAKES = ['pictures', 'videos'];

const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
// whose workflow a sentence is about: one RoundHouse ships, or the person's own
const whose = t => `${t.source === 'yours' ? 'Your' : 'RoundHouse\'s'} ${t.name.replace(/\s+workflow$/i, '')} workflow`;
const isLink = v => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && Number.isInteger(v[1]);
const re = (s, what) => { try { return new RegExp(s, 'i'); } catch (e) { throw new Error(`${what} is not a pattern RoundHouse can read: ${e.message}`); } };

// Checks one template; throws with the reason in plain words. Gives the template with its patterns compiled.
function check(t, file = 'template') {
  const bad = why => { throw new Error(`${path.basename(file)}: ${why}`); };
  if (!plain(t)) bad('it does not hold one template.');
  if (typeof t.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(t.id)) bad('it needs an "id" of lowercase letters, digits and dashes.');
  if (typeof t.name !== 'string' || !t.name.trim()) bad('it needs a "name".');
  if (!MAKES.includes(t.makes)) bad('"makes" must be "pictures" or "videos".');
  // without "match" a workflow is used only by its own name (spec section 35), with the model files written in it
  if (t.match != null && (!plain(t.match) || !Array.isArray(t.match.folders) || !t.match.folders.length || !t.match.folders.every(f => typeof f === 'string' && /^[\w-]+$/.test(f)))) bad('"match.folders" must list ComfyUI model folders, such as ["checkpoints"].');
  const name = t.match && t.match.name != null ? re(t.match.name, '"match.name"') : null;
  const notName = t.match && t.match.notName != null ? re(t.match.notName, '"match.notName"') : null;
  if (!plain(t.workflow) || !Object.keys(t.workflow).length) bad('it needs a "workflow" in ComfyUI\'s API format.');
  if (Object.keys(t.workflow).length > MAX_NODES) bad(`the workflow has more than ${MAX_NODES} nodes.`);
  for (const [id, n] of Object.entries(t.workflow)) {
    if (!plain(n) || typeof n.class_type !== 'string' || !n.class_type || !plain(n.inputs)) bad(`node ${id} needs a "class_type" and "inputs".`);
    for (const [k, v] of Object.entries(n.inputs)) {
      if (isLink(v) && !own(t.workflow, v[0])) bad(`node ${id}'s input "${k}" links to node ${v[0]}, which is not in the workflow.`);
    }
  }
  if (!plain(t.slots)) bad('it needs "slots": which node inputs the prompt, size and so on go into.');
  const slots = {};
  for (const [k, s] of Object.entries(t.slots)) {
    if (!/^[a-z][\w]{0,30}$/.test(k)) bad(`the slot name "${k}" must be a short word.`);
    if (!plain(s) || !TYPES.has(s.type)) bad(`slot "${k}" needs a "type": text, int, number, file or image.`);
    if (KNOWN[k] && KNOWN[k] !== s.type) bad(`slot "${k}" must be of type ${KNOWN[k]}.`);
    if (!KNOWN[k] && !(s.type === 'file' && typeof s.pick === 'string')) bad(`slot "${k}" is not one RoundHouse fills: use model, prompt, negative, seed, width, height, steps, guidance, count, image, seconds or fps, or a file slot with "pick".`);
    if (!Array.isArray(s.at) || !s.at.length || !s.at.every(a => Array.isArray(a) && a.length === 2 && typeof a[0] === 'string' && typeof a[1] === 'string')) bad(`slot "${k}" needs "at": a list of [node id, input name].`);
    for (const [n, input] of s.at) {
      if (!own(t.workflow, n)) bad(`slot "${k}" points at node ${n}, which is not in the workflow.`);
      if (!own(t.workflow[n].inputs, input)) bad(`slot "${k}" points at "${input}", which node ${n} (${t.workflow[n].class_type}) does not have.`);
      if (isLink(t.workflow[n].inputs[input])) bad(`slot "${k}" points at "${input}" of node ${n}, which is a link to another node, not a value.`);
    }
    if (s.type === 'file' && s.at.length !== 1) bad(`file slot "${k}" must point at exactly one input.`);
    for (const f of ['min', 'max', 'multiple']) if (s[f] != null && !Number.isFinite(s[f])) bad(`slot "${k}" has a "${f}" that is not a number.`);
    if ((s.type === 'int' || s.type === 'number') && !(Number.isFinite(s.min) && Number.isFinite(s.max) && s.min <= s.max)) bad(`slot "${k}" needs "min" and "max".`);
    if (k === 'seconds' && !(plain(s.frames) && [s.frames.fps, s.frames.step].every(x => Number.isFinite(x) && x > 0) && Number.isInteger(s.frames.plus))) bad('slot "seconds" needs "frames": { "fps", "step", "plus" }, how a length becomes a number of frames.');
    if (s.label != null && (typeof s.label !== 'string' || s.label.length > 60)) bad(`slot "${k}"'s "label" must be a short name.`);
    slots[k] = { ...s, ...(s.pick ? { pickRe: re(s.pick, `slot "${k}"'s "pick"`) } : {}) };
  }
  if (!slots.prompt && !slots.image) bad('it needs a "prompt" slot.');
  if (t.match && !slots.model) bad('it needs a "model" slot: where the model file goes.');
  const wp = t.withPicture;
  if (wp != null && !(plain(wp) && plain(wp.add) && Array.isArray(wp.set) && wp.set.every(x => Array.isArray(x) && x.length === 3 && (own(t.workflow, x[0]) || own(wp.add, x[0]))) && Array.isArray(wp.at) && own(wp.add, wp.at[0]) && !slots.image && (wp.slots == null || (plain(wp.slots) && Object.entries(wp.slots).every(([k, at]) => own(slots, k) && Array.isArray(at) && at.every(a => Array.isArray(a) && own(wp.add, a[0]) && own(wp.add[a[0]].inputs, a[1]))))))) bad('"withPicture" needs "add" (nodes), "set" ([node, input, value]) and "at" ([node, input] for the picture), and no "image" slot; its "slots" name inputs of the added nodes.');
  if (t.sizes != null && !(Array.isArray(t.sizes) && t.sizes.length && t.sizes.every(s => typeof s === 'string' && /^\d{2,5}x\d{2,5}$/.test(s)))) bad('"sizes" must list sizes such as "1280x704".');
  if (t.partner != null && !(plain(t.partner) && typeof t.partner.name === 'string' && typeof t.partner.why === 'string')) bad('"partner" needs a "name" pattern and "why".');
  if (t.output != null && !own(t.workflow, t.output)) bad(`"output" names node ${t.output}, which is not in the workflow.`);
  const swap = Array.isArray(t.swap) ? t.swap : t.swap == null ? [] : bad('"swap" must be a list.');
  for (const w of swap) if (!plain(w) || typeof w.ext !== 'string' || !t.workflow[w.node] || typeof w.class_type !== 'string' || (w.drop != null && !Array.isArray(w.drop))) bad('each "swap" needs "ext", a "node" in the workflow, a "class_type" and, if wanted, "drop".');
  const byName = Array.isArray(t.byName) ? t.byName : [];
  for (const b of byName) if (!plain(b) || typeof b.name !== 'string' || !plain(b.defaults)) bad('each "byName" needs a "name" pattern and "defaults".');
  return { ...t, order: Number.isFinite(t.order) ? t.order : 100, slots, swap, partnerRe: t.partner ? re(t.partner.name, '"partner.name"') : null, nameRe: name, notNameRe: notName, byName: byName.map(b => ({ ...b, re: re(b.name, '"byName.name"') })), file };
}

// Every template: the shipped ones, then the person's own (their own id wins over a shipped one of the same id).
// problems: files that could not be used, with the reason.
function load(dirs = [SHIPPED]) {
  const byId = new Map(); const problems = [];
  for (const [k, dir] of dirs.entries()) {
    let files = []; try { files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json')).sort(); } catch { continue; }
    for (const f of files) {
      const p = path.join(dir, f);
      try {
        const st = fs.statSync(p); if (st.size > 2 << 20) throw new Error(`${f}: larger than 2 MB.`);
        const t = check(JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')), p);
        byId.set(t.id, { ...t, source: k === 0 ? 'shipped' : 'yours' });
      } catch (e) { problems.push({ file: p, why: e.message }); }
    }
  }
  return { list: [...byId.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)), problems };
}

// What /object_info says one input accepts: { combo: [names] } for a list, else { type }.
function inputSpec(info, cls, input) {
  const c = own(info, cls) && info[cls]; if (!c || !c.input) return null;
  const spec = (c.input.required && c.input.required[input]) || (c.input.optional && c.input.optional[input]);
  if (!Array.isArray(spec)) return null;
  if (Array.isArray(spec[0])) return { combo: spec[0].map(String) };
  if (spec[0] === 'COMBO' && spec[1] && Array.isArray(spec[1].options)) return { combo: spec[1].options.map(String) };
  return { type: spec[0], opts: spec[1] || {} };
}
// A list that grows (COMFY_AUTOGROW_V3) stands among the required inputs even when it may stay empty ("min": 0), such as the
// reference pictures of TextEncodeQwenImage21: then nothing has to be given.
const mayBeEmpty = spec => Array.isArray(spec) && spec[0] === 'COMFY_AUTOGROW_V3' && !!(spec[1] && spec[1].template && spec[1].template.min === 0);
const required = (info, cls) => Object.entries((own(info, cls) && info[cls] && info[cls].input && info[cls].input.required) || {}).filter(([, spec]) => !mayBeEmpty(spec)).map(([k]) => k);
const ext = f => (String(f).match(/\.[^./\\]+$/) || [''])[0].toLowerCase();
const base = f => String(f).split(/[\\/]/).pop();

// The workflow as it runs for this file: a swap gives another loader node for a file type (".gguf"), and "withPicture"
// the nodes that start from a picture, when one was given.
function workflowFor(t, file, picture = false) {
  const wf = JSON.parse(JSON.stringify(t.workflow));
  if (picture && t.withPicture) { const wp = JSON.parse(JSON.stringify(t.withPicture)); Object.assign(wf, wp.add); for (const [n, i, v] of wp.set) wf[n].inputs[i] = v; }
  for (const w of t.swap) if (ext(file) === w.ext.toLowerCase()) {
    wf[w.node].class_type = w.class_type;
    for (const d of w.drop || []) delete wf[w.node].inputs[d];
  }
  return wf;
}
// Every node class a template can need (for asking /object_info about each one).
const classes = list => [...new Set(list.flatMap(t => [...Object.values(t.workflow).map(n => n.class_type), ...(t.withPicture ? Object.values(t.withPicture.add).map(n => n.class_type) : []), ...t.swap.map(w => w.class_type)]))];

// Whether the template's name rules take this model file from this folder.
const named = (t, folder, file) => !!t.match && t.match.folders.includes(folder) && (!t.nameRe || t.nameRe.test(base(file))) && !(t.notNameRe && t.notNameRe.test(base(file)));

// Whether ComfyUI, as /object_info describes it, can run this template with this model file. Gives { ok, why, picks }:
// picks are the files RoundHouse chose for the template's other file slots (text encoders, VAE), always from the lists
// ComfyUI gave for those inputs.
function fits(t, file, info, picture = false) {
  const wf = workflowFor(t, file, picture); info = info || {};
  const slotAt = new Set(Object.values(t.slots).flatMap(s => s.at.map(([n, i]) => `${n}.${i}`)));
  if (t.withPicture) slotAt.add(t.withPicture.at.join('.'));
  for (const [id, n] of Object.entries(wf)) {
    if (!own(info, n.class_type)) {
      const sw = t.swap.find(w => w.node === id && w.class_type === n.class_type);
      return { ok: false, why: sw ? `${t.name} ${ext(file)} files need ComfyUI's ${n.class_type} node, which is a custom node ComfyUI does not have here.` : `${whose(t)} needs ComfyUI's ${n.class_type} node, which this ComfyUI does not have.` };
    }
    for (const r of required(info, n.class_type)) if (!(r in n.inputs) && !Object.keys(n.inputs).some(k => k.startsWith(`${r}.`))) return { ok: false, why: `This ComfyUI's ${n.class_type} node wants "${r}", which ${whose(t)} does not give. The workflow was written for another version of ComfyUI.` };
    for (const [k, v] of Object.entries(n.inputs)) {
      if (isLink(v) || slotAt.has(`${id}.${k}`)) continue;
      const s = inputSpec(info, n.class_type, k);
      if (s && s.combo && !s.combo.includes(String(v))) return { ok: false, why: `This ComfyUI's ${n.class_type} node does not offer "${v}" for ${k}, which ${whose(t)} uses.` };
    }
  }
  const [mn, mi] = t.slots.model ? t.slots.model.at[0] : [];
  const ms = mn && inputSpec(info, wf[mn].class_type, mi); if (mn && file == null) file = wf[mn].inputs[mi];
  if (mn && (!ms || !ms.combo || !ms.combo.includes(file))) return { ok: false, why: `ComfyUI's ${wf[mn].class_type} node does not list ${base(file)}.` };
  const picks = {};
  for (const [k, s] of Object.entries(t.slots)) {
    if (s.type !== 'file' || k === 'model') continue;
    const [n, i] = s.at[0]; const sp = inputSpec(info, wf[n].class_type, i);
    const found = sp && sp.combo ? sp.combo.filter(f => s.pickRe.test(base(f)) || s.pickRe.test(f)) : [];
    if (!found.length) return { ok: false, why: `${whose(t)} needs ${s.what || `a file for ${k}`}, and ComfyUI lists none for its ${wf[n].class_type} node.` };
    // the other half of a model that comes in two files: the one named like the first, when it is there
    const twin = Array.isArray(s.like) && s.like.length === 2 ? base(file).toLowerCase().replace(String(s.like[0]), String(s.like[1])) : null;
    picks[k] = found.find(f => base(f).toLowerCase() === twin) || found[0];
  }
  return { ok: true, why: null, picks };
}

// The template for one model file, or why there is none: the first template (in "order") whose name rules take it and
// that ComfyUI can run. When a template's name rules take it but ComfyUI cannot run it, that reason is given.
function match(list, folder, file, info) {
  let first = null;
  // a file a workflow uses beside the model that is started ("partner"): said so, whichever other rules take it
  const half = list.find(t => t.partnerRe && t.match && t.match.folders.includes(folder) && t.partnerRe.test(base(file)));
  if (half) return { template: null, picks: null, partner: true, why: half.partner.why };
  for (const t of list) {
    if (!named(t, folder, file)) continue;
    const f = fits(t, file, info || {});
    if (f.ok) return { template: t, picks: f.picks, why: null };
    if (!first) first = f.why;
  }
  return { template: null, picks: null, why: first || 'RoundHouse has no ready-made workflow for this kind yet.' };
}

// Checks a request's value for one slot; gives the typed value or throws an Error (status 400) in plain words.
const refuse = msg => Object.assign(new Error(msg), { status: 400 });
const LABEL = { prompt: 'The prompt', negative: 'The negative prompt', seed: 'The seed', width: 'The width', height: 'The height', steps: 'Steps', guidance: 'Guidance', count: 'The number of pictures', seconds: 'The length in seconds', fps: 'Frames per second' };
function typed(name, s, v) {
  const label = s.label || LABEL[name] || `"${name}"`;
  if (s.type === 'text') {
    if (typeof v !== 'string') throw refuse(`${label} must be text.`);
    if (v.length > MAX_TEXT) throw refuse(`${label} is longer than ${MAX_TEXT.toLocaleString('en-US')} characters.`);
    return v;
  }
  if (s.type === 'int' || s.type === 'number') {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n) || (s.type === 'int' && !Number.isInteger(n))) throw refuse(`${label} must be a ${s.type === 'int' ? 'whole ' : ''}number.`);
    const step = s.multiple ? `, in steps of ${s.multiple}` : '';
    if (n < s.min || n > s.max || (s.multiple && n % s.multiple !== 0)) throw refuse(`${label} must be from ${s.min.toLocaleString('en-US')} to ${s.max.toLocaleString('en-US')}${step}; it was ${n}.`);
    return n;
  }
  throw refuse(`${label} cannot be set by a request.`);
}

// The defaults a model file's name decides ("byName"), such as a turbo model's few steps.
const byNameOf = (t, file) => t.byName.filter(b => b.re.test(base(file || ''))).reduce((a, b) => ({ ...a, ...b.defaults }), {});
// The workflow to send: the template with every slot filled. values: { prompt, negative, seed, width, height, steps,
// guidance, count } as asked (already the request's own); file: the model file; info: /object_info now. Each value is
// checked by its slot's type and limits, and every file (the model and the picks) must be one ComfyUI lists now.
// Gives { prompt (the API workflow), used }.
function fill(t, { file, values = {}, picture = null }, info) {
  if (picture && !t.slots.image && !t.withPicture) throw refuse(`${whose(t)} does not start from a picture.`);
  const f = fits(t, file, info || {}, !!picture);
  if (!f.ok) throw Object.assign(new Error(f.why), { status: 409 });
  const wf = workflowFor(t, file, !!picture);
  if (picture && t.withPicture) wf[t.withPicture.at[0]].inputs[t.withPicture.at[1]] = picture;
  const byName = byNameOf(t, file);
  const used = {};
  for (const [k, s] of Object.entries(t.slots)) {
    let v;
    if (s.type === 'image') {
      if (!picture) throw refuse(`${whose(t)} starts from a picture: send one with the request${t.makes === 'videos' ? '' : ' to /v1/images/edits'}.`);
      v = picture;                                         // a name RoundHouse got from ComfyUI for the picture it sent
    } else if (s.type === 'file') {
      v = k === 'model' ? (file ?? wf[s.at[0][0]].inputs[s.at[0][1]]) : f.picks[k];
      const [n, i] = s.at[0]; const sp = inputSpec(info, wf[n].class_type, i);
      if (!sp || !sp.combo || !sp.combo.includes(v)) throw Object.assign(new Error(`ComfyUI does not list the file ${base(v)} for its ${wf[n].class_type} node, so RoundHouse does not send it.`), { status: 409 });
    } else if (values[k] !== undefined && values[k] !== null) v = typed(k, s, values[k]);
    else if (byName[k] !== undefined) v = typed(k, s, byName[k]);
    else if (s.default !== undefined) v = typed(k, s, s.default);
    else if (k === 'seed') v = Math.floor(Math.random() * 2 ** 32);
    else if (k === 'prompt') throw refuse(`Say what the ${t.makes === 'videos' ? 'video' : 'picture'} should show (prompt).`);
    else continue;                                         // the workflow's own value stays
    used[k] = v;
    if (k === 'seconds') { const fr = s.frames; const fps = values.fps != null && t.slots.fps ? typed('fps', t.slots.fps, values.fps) : fr.fps; v = Math.max(1, Math.round(v * fps / fr.step)) * fr.step + fr.plus; }
    for (const [n, i] of [...s.at, ...((picture && t.withPicture && t.withPicture.slots && t.withPicture.slots[k]) || [])]) wf[n].inputs[i] = v;
  }
  for (const k of Object.keys(values)) if (values[k] != null && !t.slots[k]) throw refuse(`${whose(t)} has no place for ${LABEL[k] ? LABEL[k].toLowerCase() : k}.`);
  return { prompt: wf, used };
}

// The numbers a run uses for the settings a request leaves out: { width, height, seconds, fps, steps, guidance }, as fill()
// takes them; for a slot with no default, what its workflow has there.
function usual(t, file, picture = false) {
  const wf = workflowFor(t, file, picture); const byName = byNameOf(t, file); const out = {};
  for (const k of ['width', 'height', 'seconds', 'fps', 'steps', 'guidance']) {
    const s = t.slots[k]; if (!s) continue; const [n, i] = s.at[0]; let v = byName[k] ?? s.default;
    if (v === undefined && k !== 'seconds' && wf[n] && wf[n].inputs) v = wf[n].inputs[i];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

module.exports = { required, usual, KNOWN, LABEL, MAX_NODES, own, whose, isLink, SHIPPED, load, check, match, fits, fill, typed, classes, inputSpec, workflowFor, named, MAX_TEXT };
