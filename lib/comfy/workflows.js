// A person's own ComfyUI workflows (engine spec section 35.5): reading the file they give, working out which of its
// inputs are the prompt, the seed, the size and so on, and saying what a ComfyUI lacks for it. Nothing here talks to
// ComfyUI or runs anything. A workflow is untrusted: it is read as data, kept as it came, and only the inputs named by a
// slot are ever given another value.
'use strict';
const zlib = require('zlib');
const T = require('./templates');

const MAX_BYTES = 2 << 20;                                  // as templates.js reads them
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const refuse = msg => Object.assign(new Error(msg), { status: 400 });
const HOW = 'In ComfyUI, open the workflow, then choose Export (API) in its menu, and add the file that saves. (In older versions it is Save (API Format), shown after turning on Dev mode in the settings.)';

// ---- the file ----
const isGraph = j => plain(j) && Object.keys(j).length > 0 && Object.values(j).every(n => plain(n) && typeof n.class_type === 'string' && plain(n.inputs));
const isWindowFormat = j => plain(j) && Array.isArray(j.nodes) && (Array.isArray(j.links) || plain(j.links) || 'last_node_id' in j || 'version' in j);
// The text entries of a PNG (tEXt, zTXt, iTXt) that ComfyUI writes: "prompt" (the API-format workflow it ran) and
// "workflow" (the one its window opens).
function pngTexts(buf) {
  const out = {}; let at = 8;
  while (at + 12 <= buf.length) {
    const len = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8); if (len > buf.length - at - 12) break;
    if (/^(tEXt|zTXt|iTXt)$/.test(type)) {
      const d = buf.subarray(at + 8, at + 8 + len); const z = d.indexOf(0); const key = z > 0 ? d.toString('latin1', 0, z) : '';
      if ((key === 'prompt' || key === 'workflow') && out[key] === undefined) {
        try {
          const inflate = b => zlib.inflateSync(b, { maxOutputLength: MAX_BYTES * 2 }).toString('utf8');
          if (type === 'tEXt') out[key] = d.toString('utf8', z + 1);
          else if (type === 'zTXt') out[key] = inflate(d.subarray(z + 2));
          else { const lang = d.indexOf(0, z + 3), tr = d.indexOf(0, lang + 1); const text = d.subarray(tr + 1); out[key] = d[z + 1] ? inflate(text) : text.toString('utf8'); }
        } catch { /* unreadable: as if it were not there */ }
      }
    }
    if (type === 'IEND') break;
    at += 12 + len;
  }
  return out;
}
const parse = s => { try { return JSON.parse(String(s).replace(/^\uFEFF/, '')); } catch { return undefined; } };
// What a file is: { kind: 'graph', graph, from } (an API-format workflow), { kind: 'template', template } (one saved by
// RoundHouse), or an error with what to do instead.
function read(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw refuse('The file is empty.');
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    const t = pngTexts(buf); const g = t.prompt && parse(t.prompt);
    if (isGraph(g)) { size(g); return { kind: 'graph', graph: g, from: 'picture' }; }
    throw refuse(t.workflow ? `This picture holds a workflow only in the form ComfyUI's window opens, not the one that can be run from here. Drop the picture into ComfyUI to open it. ${HOW}` : 'This picture holds no ComfyUI workflow. A picture ComfyUI saved does, unless an app or a website removed it since.');
  }
  if ((buf[0] === 0xff && buf[1] === 0xd8) || /^RIFF....WEBP/s.test(buf.toString('latin1', 0, 12)) || buf.toString('latin1', 4, 8) === 'ftyp') throw refuse(`Only a PNG picture from ComfyUI can be read for its workflow. ${HOW}`);
  if (buf.length > MAX_BYTES) throw refuse('The workflow is larger than 2 MB.');
  const j = parse(buf.toString('utf8'));
  if (j === undefined) throw refuse(`This is not a workflow file: it does not hold JSON. ${HOW}`);
  if (plain(j) && plain(j.workflow) && plain(j.slots)) return { kind: 'template', template: j };
  if (isWindowFormat(j) || (plain(j) && isWindowFormat(j.workflow))) throw Object.assign(refuse(`This is a workflow as ComfyUI's window saves it, which cannot be run from here. The same workflow can be saved in the form that can. ${HOW}`), { ui: true });
  const g = isGraph(j) ? j : plain(j) && isGraph(j.prompt) ? j.prompt : null;
  if (!g) throw refuse(`This file is JSON, but not a ComfyUI workflow. ${HOW}`);
  size(g); return { kind: 'graph', graph: g, from: 'file' };
}
function size(g) {
  if (Object.keys(g).length > T.MAX_NODES) throw refuse(`This workflow has more than ${T.MAX_NODES} nodes, which is more than RoundHouse takes.`);
  if (JSON.stringify(g).length > MAX_BYTES) throw refuse('The workflow is larger than 2 MB.');
}

// ---- its inputs ----
const titleOf = n => (n._meta && typeof n._meta.title === 'string' && n._meta.title.trim().slice(0, 80)) || n.class_type;
// Every input that holds a value (not a link): what a person can choose from when a guess is wrong.
function inputs(graph) {
  const out = [];
  for (const [id, n] of Object.entries(graph)) for (const [k, v] of Object.entries(n.inputs)) {
    if (T.isLink(v) || (typeof v !== 'string' && typeof v !== 'number')) continue;
    out.push({ node: id, title: titleOf(n), class: n.class_type, input: k, type: typeof v === 'string' ? 'text' : 'number', value: typeof v === 'string' ? v.slice(0, 200) : v });
  }
  return out;
}

// ---- working out the slots ----
const PROMPT_KEYS = ['text', 'prompt', 'positive', 'positive_prompt', 't5xxl', 'clip_l', 'text_g', 'text_l', 'value', 'string'];
const FILE = /\.(safetensors|sft|ckpt|pt|pth|bin|gguf)$/i;
const SAVES = /^(Save|Preview)(Image|Video|WEBM|Animated)|^VHS_VideoCombine$|(Save|Preview).*(Image|Video)/i;
const VIDEO_OUT = /Video|WEBM|Animated/i;
function guess(graph) {
  const has = id => T.own(graph, id); const inp = id => graph[id].inputs;
  const links = id => Object.entries(inp(id)).filter(([, v]) => T.isLink(v) && has(v[0]));
  // the nearest node upstream of a link that a test takes; next(id, slot) may say which links to follow
  const up = (link, test, next = null) => {
    if (!T.isLink(link) || !has(link[0])) return null;
    const seen = new Set(); let line = [link];
    while (line.length) {
      const more = [];
      for (const [id, slot] of line) {
        const key = `${id}:${next ? slot : ''}`; if (seen.has(key) || !has(id)) continue; seen.add(key);
        const got = test(id); if (got) return got;
        const only = next && next(id, slot);
        for (const [, v] of only || links(id)) more.push(v);
      }
      line = more;
    }
    return null;
  };
  // where a value really is: the input itself, or the plain value node it is linked to
  const at = (id, k) => {
    const v = inp(id)[k];
    if (!T.isLink(v)) return v === undefined || v === null || typeof v === 'object' ? null : [id, k];
    const src = has(v[0]) && v[0]; if (!src || links(src).length) return null;   // a node that only holds a value
    for (const c of ['value', 'seed', 'noise_seed', 'int', 'float', 'string', 'text', 'Number', 'number']) if (T.own(inp(src), c) && !T.isLink(inp(src)[c]) && typeof inp(src)[c] !== 'object') return [src, c];
    return null;
  };
  const val = a => graph[a[0]].inputs[a[1]];
  const text = id => { const got = []; for (const k of PROMPT_KEYS) if (T.own(inp(id), k)) { const a = at(id, k); if (a && typeof val(a) === 'string' && !got.some(g => g[0] === a[0] && g[1] === a[1])) got.push(a); } return got.length ? got : null; };
  const first = (id, keys) => { for (const k of keys) if (T.own(inp(id), k)) { const a = at(id, k); if (a) return a; } return null; };
  const num = a => (a && Number.isFinite(Number(val(a))) && val(a) !== '' ? a : null);

  const used = new Set(Object.keys(graph).flatMap(id => links(id).map(([, v]) => v[0])));
  const ends = Object.keys(graph).filter(id => !used.has(id) && links(id).length);
  const saves = Object.keys(graph).filter(id => SAVES.test(graph[id].class_type) && links(id).length);
  const output = saves.find(id => /^Save/i.test(graph[id].class_type)) || saves[0] || ends[0] || null;
  const slots = {};
  const makes = output && VIDEO_OUT.test(graph[output].class_type) ? 'videos' : 'pictures';
  if (!output) return { slots, output, makes };
  const upOut = (test, next) => { for (const [, v] of links(output)) { const r = up(v, test, next); if (r) return r; } return null; };

  // the last sampler before the output, and for a "custom" one the nodes its parts come from
  const isSampler = id => (T.isLink(inp(id).latent_image) || T.isLink(inp(id).latent) || T.isLink(inp(id).samples)) && (T.own(inp(id), 'positive') || T.own(inp(id), 'guider') || T.own(inp(id), 'steps') || T.own(inp(id), 'sigmas'));
  const sampler = upOut(id => (isSampler(id) ? id : null));
  const cond = sampler && (T.isLink(inp(sampler).guider) ? up(inp(sampler).guider, id => (['positive', 'conditioning', 'cond1'].some(k => T.isLink(inp(id)[k])) ? id : null)) : sampler);
  // through a node that takes and gives both (ControlNet, picture to video), positive comes from positive
  const sided = side => id => { const i = inp(id); return T.isLink(i.positive) && T.isLink(i.negative) ? [[side, i[side]]] : null; };
  if (cond) {
    const p = inp(cond).positive || inp(cond).conditioning || inp(cond).cond1;
    const pos = up(p, text, sided('positive')); if (pos) slots.prompt = { type: 'text', at: pos };
    const neg = inp(cond).negative && up(inp(cond).negative, text, sided('negative'));
    if (neg && !(pos && neg.some(a => pos.some(b => a[0] === b[0])))) slots.negative = { type: 'text', at: neg, default: String(val(neg[0])) };
    else { const k = pos && first(pos[0][0], ['negative_prompt', 'negative']); if (k && typeof val(k) === 'string') slots.negative = { type: 'text', at: [k], default: String(val(k)) }; }
    const g = num(first(cond, ['cfg', 'guidance'])) || up(p, id => num(first(id, ['guidance'])));
    if (g) slots.guidance = { type: 'number', at: [g], min: 0, max: 100, default: Number(val(g)) };
  }
  if (!slots.prompt) { const p = upOut(text); if (p) slots.prompt = { type: 'text', at: p }; }
  // the same number in a second pass (the same seed in two samplers) follows the first
  if (sampler) {
    const seed = num(first(sampler, ['seed', 'noise_seed'])) || up(inp(sampler).noise, id => num(first(id, ['noise_seed', 'seed'])));
    let seedAt = seed && [seed];
    if (graph[sampler].class_type === 'KSamplerAdvanced' && inp(sampler).add_noise === 'disable') { const f = up(inp(sampler).latent_image, id => (inp(id).add_noise === 'enable' ? num(first(id, ['noise_seed'])) : null)); if (f) seedAt = [f]; }
    if (seedAt) { for (const id of Object.keys(graph)) if (id !== seedAt[0][0] && isSampler(id)) { const b = num(first(id, ['seed', 'noise_seed'])); if (b && val(b) === val(seedAt[0]) && !seedAt.some(x => x[0] === b[0])) seedAt.push(b); } slots.seed = { type: 'int', at: seedAt, min: 0, max: Number.MAX_SAFE_INTEGER }; }
    // a run split over two samplers by step numbers keeps its steps: changing one number would break the split
    const split = T.own(inp(sampler), 'start_at_step') && (Number(inp(sampler).start_at_step) > 0 || Number(inp(sampler).end_at_step) < Number(inp(sampler).steps));
    const steps = !split && (num(first(sampler, ['steps'])) || up(inp(sampler).sigmas, id => num(first(id, ['steps']))));
    if (steps) slots.steps = { type: 'int', at: [steps], min: 1, max: 150, default: Number(val(steps)) };
  }
  const start = sampler && (inp(sampler).latent_image || inp(sampler).latent || inp(sampler).samples);
  const sized = id => { const w = num(first(id, ['width'])), hh = num(first(id, ['height'])); return w && hh ? { id, w, h: hh } : null; };
  const dim = (start && up(start, sized)) || upOut(sized);
  if (dim) {
    slots.width = { type: 'int', at: [dim.w], min: 16, max: 8192, default: Number(val(dim.w)) }; slots.height = { type: 'int', at: [dim.h], min: 16, max: 8192, default: Number(val(dim.h)) };
    for (const k of ['width', 'height']) if (slots[k].default % 8 === 0) slots[k].multiple = 8;
    const n = makes === 'pictures' && num(first(dim.id, ['batch_size'])); if (n) slots.count = { type: 'int', at: [n], min: 1, max: 8, default: Number(val(n)) };
    const len = makes === 'videos' && num(first(dim.id, ['length', 'video_frames', 'num_frames']));
    if (len) { const fps = upOut(id => num(first(id, ['fps', 'frame_rate']))) || num(first(output, ['fps', 'frame_rate'])); const f = (fps && Number(val(fps))) || 24, frames = Number(val(len)), wan = (frames - 1) % 4 === 0;
      const plus = wan ? 1 : 0, step = wan ? ((frames - 1) % 8 === 0 ? 8 : 4) : 1;
      slots.seconds = { type: 'number', at: [len], min: 0.1, max: 60, frames: { fps: f, step, plus }, default: Math.round((frames - plus) / f * 1000) / 1000 };
    }
  }
  const model = upOut(id => { const a = first(id, ['ckpt_name', 'unet_name', 'model_name', 'gguf_name']); return a && typeof val(a) === 'string' && FILE.test(val(a)) && !/upscale|vae|clip|controlnet/i.test(graph[id].class_type) ? a : null; }, (id) => (T.isLink(inp(id).model) ? [['model', inp(id).model]] : null));
  if (model) slots.model = { type: 'file', at: [model] };
  const img = upOut(id => (/^LoadImage(Output)?$/.test(graph[id].class_type) && typeof inp(id).image === 'string' ? [id, 'image'] : null));
  if (img) slots.image = { type: 'image', at: [img] };
  // the value in the workflow is always one it can be given again
  for (const s of Object.values(slots)) if (typeof s.default === 'number') { s.min = Math.min(s.min, s.default); s.max = Math.max(s.max, s.default); if (s.type === 'int' && !Number.isInteger(s.default)) s.type = 'number'; }
  for (const [k, s] of Object.entries(slots)) if (T.KNOWN[k] !== s.type) delete slots[k];
  return { slots, output, makes };
}
// A slot for an input the person chose themselves, with the limits of its kind.
function slotFor(graph, name, node, input) {
  const type = T.own(T.KNOWN, name) && T.KNOWN[name]; if (!type) throw refuse(`"${name}" is not something RoundHouse fills.`);
  if (!T.own(graph, node) || !T.own(graph[node].inputs, input) || T.isLink(graph[node].inputs[input])) throw refuse('That input is not in the workflow.');
  const v = graph[node].inputs[input]; const s = { type, at: [[node, input]] };
  if (type === 'int' || type === 'number') {
    const n = Number(v); if (v === '' || !Number.isFinite(n) || (type === 'int' && !Number.isInteger(n))) throw refuse(`${titleOf(graph[node])}'s "${input}" does not hold a ${type === 'int' ? 'whole ' : ''}number.`);
    const lim = { seed: [0, Number.MAX_SAFE_INTEGER], width: [16, 8192], height: [16, 8192], steps: [1, 150], guidance: [0, 100], count: [1, 8], fps: [1, 120], seconds: [0.1, 60] }[name];
    Object.assign(s, { min: name === 'seconds' ? lim[0] : Math.min(lim[0], n), max: Math.max(lim[1], n) }); if (name !== 'seed') s.default = n;
    if (name === 'seconds') { s.frames = { fps: 24, step: 1, plus: 0 }; s.default = Math.round(n / 24 * 1000) / 1000; }
  } else if (typeof v !== 'string') throw refuse(`${titleOf(graph[node])}'s "${input}" does not hold text.`);
  return s;
}

// ---- against a ComfyUI ----
const CORE = /^(nodes$|comfy_extras\.)/, PAID = /^comfy_api_nodes\./;
// The node types in a workflow that are not ComfyUI's own, from where /object_info says each one was loaded: custom nodes
// (somebody else's program) and the ones that use a paid online service.
function foreign(t, info) {
  const out = [];
  for (const cls of T.classes([t])) {
    if (!T.own(info, cls)) continue;
    const mod = String(info[cls].python_module || ''); if (CORE.test(mod)) continue;
    out.push({ class: cls, from: mod.replace(/^custom_nodes\./, '').slice(0, 100) || null, paid: PAID.test(mod) });
  }
  return out;
}
// Everything a ComfyUI lacks for a workflow: [{ kind: 'node' | 'model' | 'choice' | 'input', text }].
function missing(t, info) {
  const out = []; const wf = t.workflow; const nodes = new Set();
  const pic = t.slots && t.slots.image ? t.slots.image.at.map(a => a.join('.')) : [];
  const picks = new Set(Object.entries(t.slots || {}).filter(([, s]) => s.pickRe).flatMap(([, s]) => s.at.map(a => a.join('.'))));
  for (const [id, n] of Object.entries(wf)) {
    if (!T.own(info, n.class_type)) { if (!nodes.has(n.class_type)) out.push({ kind: 'node', text: `The node ${n.class_type}. It is not part of this ComfyUI, so it most likely comes from a custom node that is not installed there.` }); nodes.add(n.class_type); continue; }
    for (const r of Object.keys((info[n.class_type].input && info[n.class_type].input.required) || {})) if (!T.own(n.inputs, r) && !Object.keys(n.inputs).some(k => k.startsWith(`${r}.`))) out.push({ kind: 'input', text: `${titleOf(n)} (node ${id}) wants "${r}" in this ComfyUI, and the workflow does not give it. It was made with another version.` });
    for (const [k, v] of Object.entries(n.inputs)) {
      if (T.isLink(v) || typeof v === 'object' || pic.includes(`${id}.${k}`) || picks.has(`${id}.${k}`)) continue;
      const s = T.inputSpec(info, n.class_type, k); if (!s || !s.combo || s.combo.includes(String(v))) continue;
      if (/^LoadImage/.test(n.class_type)) { if (!/[\\/[]/.test(String(v))) out.push({ kind: 'choice', text: `The picture ${String(v).slice(0, 200)}, which ${titleOf(n)} (node ${id}) reads from ComfyUI's input folder.` }); }
      else out.push(FILE.test(String(v)) ? { kind: 'model', text: `The model file ${String(v).slice(0, 200)}, which ${titleOf(n)} (node ${id}) loads.` } : { kind: 'choice', text: `The choice "${String(v).slice(0, 100)}" for ${k} of ${titleOf(n)} (node ${id}): this ComfyUI does not offer it.` });
    }
  }
  return out;
}

// A multipart upload's parts: { fields: { name: text }, files: [{ name, buf }] }. For /v1/images/edits.
function multipart(buf, contentType) {
  const m = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i); if (!m) return null;
  const sep = Buffer.from(`--${m[1] || m[2]}`); const fields = {}, files = []; let at = buf.indexOf(sep);
  while (at !== -1 && files.length < 20) {
    const start = at + sep.length; const next = buf.indexOf(Buffer.concat([Buffer.from('\r\n'), sep]), start); if (next === -1) break;
    const part = buf.subarray(start, next); const he = part.indexOf('\r\n\r\n');
    if (he !== -1) {
      const head = part.toString('utf8', 0, he); const name = (head.match(/\bname="([^"]*)"/i) || [])[1]; const body = part.subarray(he + 4);
      if (name) { if (/\bfilename=/i.test(head)) files.push({ name, buf: body }); else if (body.length < 100000) Object.defineProperty(fields, name, { value: body.toString('utf8'), enumerable: true, configurable: true }); }
    }
    at = next + 2;
  }
  return { fields, files };
}
const pictureType = b => (b.length > 12 && b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? 'png' : b[0] === 0xff && b[1] === 0xd8 ? 'jpg' : /^RIFF....WEBP/s.test(b.toString('latin1', 0, 12)) ? 'webp' : null);

module.exports = { read, inputs, guess, slotFor, foreign, missing, multipart, pictureType, pngTexts, titleOf, HOW };
