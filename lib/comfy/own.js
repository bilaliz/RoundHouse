// RoundHouse's own copy of ComfyUI (engine spec section 35, engines/comfyui-own.json): a process engine whose plug-in
// says "driver": "comfyui". RoundHouse starts one ComfyUI for each model started on it, on a free port of its own, and the
// driver (index.js) makes the pictures there exactly as it does in a ComfyUI the person runs. This file is what the copy
// needs besides:
//   - scan:    the model files on disk that a ComfyUI would list, found in folders named as ComfyUI names them
//              (checkpoints, diffusion_models, text_encoders, vae, …) under the person's model folders, and in the
//              models folders of the ComfyUI they run themselves (learn), so models show before anything is started
//   - entries: each of those that is a model, with the workflow that runs it or the reason none does
//   - prepare: before a start, the file that tells this ComfyUI where the models are (its own "extra model paths" file,
//              written into the run's scratch folder), and "--cpu" when PyTorch finds no graphics card
// Every folder is only read: no model is copied, moved or linked, and the person's own ComfyUI is never written to.
'use strict';
const fs = require('fs');
const path = require('path');
const platform = require('../platform');
const T = require('./templates');

// ComfyUI's folder names (folder_paths.py, v0.49.0). "clip" and "unet" are its older names for two of them. custom_nodes
// is left out on purpose: that folder holds programs, and this copy loads none.
const TYPES = { checkpoints: 'checkpoints', diffusion_models: 'diffusion_models', unet: 'diffusion_models', text_encoders: 'text_encoders', clip: 'text_encoders', vae: 'vae', loras: 'loras',
  clip_vision: 'clip_vision', style_models: 'style_models', embeddings: 'embeddings', controlnet: 'controlnet', upscale_models: 'upscale_models', latent_upscale_models: 'latent_upscale_models',
  model_patches: 'model_patches', audio_encoders: 'audio_encoders', hypernetworks: 'hypernetworks', photomaker: 'photomaker', gligen: 'gligen', vae_approx: 'vae_approx' };
const MODEL_TYPES = ['checkpoints', 'diffusion_models'];
const EXT = /\.(safetensors|sft|ckpt|pt|pt2|pth|bin|pkl)$/i;   // folder_paths.supported_pt_extensions
const SKIP = /^(\.|node_modules$|custom_nodes$|__pycache__$|site-packages$|venv$|python_embeded$|blobs$)/i;
const MAX_DEPTH = 7, MAX_DIRS = 6000, MAX_FILES = 4000;

let DATA = null;
const setData = d => { DATA = d; };
const dataDir = () => path.join(DATA || platform.DATA, 'comfyui');
const picturesDir = () => path.join(dataDir(), 'pictures');
const LEARNED = () => path.join(dataDir(), 'their-folders.json');

const kind = (dir, e) => { if (e.isDirectory()) return 'dir'; if (e.isFile()) return 'file'; if (!e.isSymbolicLink()) return null; try { const s = fs.statSync(path.join(dir, e.name)); return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null; } catch { return null; } };
const ls = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

// Every model file below one ComfyUI folder, by the name ComfyUI gives it: its path from that folder, with this
// system's separator.
function filesIn(dir, budget) {
  const out = [];
  const walk = (d, rel, depth) => {
    for (const e of ls(d)) {
      if (budget.files <= 0 || budget.dirs <= 0) return;
      const k = kind(d, e);
      if (k === 'dir') { if (depth < 5 && !SKIP.test(e.name)) { budget.dirs--; walk(path.join(d, e.name), path.join(rel, e.name), depth + 1); } }
      else if (k === 'file' && EXT.test(e.name)) { budget.files--; out.push(path.join(rel, e.name)); }
    }
  };
  walk(dir, '', 0); return out;
}
// roots: the person's model folders, searched for ComfyUI's folder names. direct: [{ type, dir }] known already.
// Gives { dirs: [{ type, dir }], files: { type: [{ name, path }] } }, the first of two files with one name winning, as
// in ComfyUI.
function scan(roots = [], direct = []) {
  const dirs = [], seen = new Set(); const budget = { dirs: MAX_DIRS, files: MAX_FILES };
  const add = (type, dir) => { let real; try { real = platform.pathKey(fs.realpathSync(dir)); } catch { return; } const k = `${type}|${real}`; if (!seen.has(k)) { seen.add(k); dirs.push({ type, dir: path.resolve(dir) }); } };
  const look = (dir, depth) => {
    const list = ls(dir);
    // a diffusers pipeline has folders named vae and unet too, whose files only work together: not ComfyUI's
    if (list.some(e => e.name === 'model_index.json')) return;
    for (const e of list) {
      if (budget.dirs <= 0) return;
      if (SKIP.test(e.name) || kind(dir, e) !== 'dir') continue;
      budget.dirs--; const p = path.join(dir, e.name);
      if (Object.prototype.hasOwnProperty.call(TYPES, e.name)) add(TYPES[e.name], p); else if (depth < MAX_DEPTH) look(p, depth + 1);
    }
  };
  for (const r of roots) { const own = TYPES[path.basename(path.resolve(r))]; if (own) add(own, r); else look(r, 0); }
  for (const d of direct) if (TYPES[d.type]) add(TYPES[d.type], d.dir);
  const files = {};
  for (const d of dirs) {
    const have = files[d.type] || (files[d.type] = []);
    for (const name of filesIn(d.dir, budget)) if (!have.some(f => f.name === name)) have.push({ name, path: path.join(d.dir, name) });
  }
  return { dirs, files };
}

// The models folders of the ComfyUI the person runs, as it answers them (GET /internal/folder_paths: ComfyUI calls that
// address internal, so an answer in another shape is simply not used). Kept, so they are known while it is closed.
function theirs() {
  try { const a = JSON.parse(fs.readFileSync(LEARNED(), 'utf8')); return Array.isArray(a) ? a.filter(x => x && typeof x.type === 'string' && typeof x.dir === 'string' && path.isAbsolute(x.dir)) : []; } catch { return []; }
}
function learn(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
  const out = [];
  for (const [type, list] of Object.entries(json)) if (Object.prototype.hasOwnProperty.call(TYPES, type) && Array.isArray(list)) {
    for (const dir of list.slice(0, 20)) if (typeof dir === 'string' && dir.length < 1000 && path.isAbsolute(dir) && !/[\r\n]/.test(dir)) out.push({ type, dir });
  }
  if (!out.length || JSON.stringify(out) === JSON.stringify(theirs())) return false;
  try { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(LEARNED(), JSON.stringify(out, null, 1)); } catch { return false; }
  cache = null; return true;
}

// kept for five minutes, and looked at again when the library is scanned
let cache = null;
const forget = () => { cache = null; };
function found(roots, fresh = false) {
  const key = JSON.stringify(roots || []);
  if (!fresh && cache && cache.key === key && Date.now() - cache.at < 5 * 60000) return cache.value;
  cache = { key, at: Date.now(), value: scan(roots, theirs()) };
  return cache.value;
}

// What /object_info will say about the loader nodes once this copy runs, from the files on disk: which files each one
// lists. The nodes a template needs are taken as there, except the ones only a custom node gives (a template's "swap"),
// because this copy has no custom nodes. The real answer is asked again before every picture.
const LOADERS = { CheckpointLoaderSimple: { ckpt_name: 'checkpoints' }, UNETLoader: { unet_name: 'diffusion_models' }, CLIPLoader: { clip_name: 'text_encoders' },
  DualCLIPLoader: { clip_name1: 'text_encoders', clip_name2: 'text_encoders' }, TripleCLIPLoader: { clip_name1: 'text_encoders', clip_name2: 'text_encoders', clip_name3: 'text_encoders' },
  VAELoader: { vae_name: 'vae' }, LoraLoader: { lora_name: 'loras' }, LoraLoaderModelOnly: { lora_name: 'loras' }, LatentUpscaleModelLoader: { model_name: 'latent_upscale_models' }, UpscaleModelLoader: { model_name: 'upscale_models' }, CLIPVisionLoader: { clip_name: 'clip_vision' } };
function infoFrom(files, list) {
  const custom = new Set(list.flatMap(t => t.swap.map(w => w.class_type))); const info = {};
  for (const cls of T.classes(list)) {
    if (custom.has(cls)) continue;
    const required = {};
    for (const [input, type] of Object.entries(LOADERS[cls] || {})) required[input] = [(files[type] || []).map(f => f.name), {}];
    info[cls] = { input: { required } };
  }
  return info;
}
const shortName = f => String(f).split(/[\\/]/).pop().replace(EXT, '');
// The models as service entries (lib/services.js list()), with their file. describe(template) gives what the window
// says about a template's workflow (index.js).
function entries(roots, list, describe) {
  const { files } = found(roots); const info = infoFrom(files, list); const out = [];
  for (const type of MODEL_TYPES) for (const f of files[type] || []) {
    const m = T.match(list, type, f.name, info);
    let size = 0; try { size = fs.statSync(f.path).size; } catch { continue; }
    out.push({ id: `${type}/${f.name}`, name: shortName(f.name), path: f.path, size, category: m.template && m.template.makes === 'videos' ? 'video' : 'media', onDisk: true, cannot: m.template ? null : m.why, ...(m.template ? describe(m.template, f.name) : {}) });
  }
  return out;
}

// ComfyUI's "extra model paths" file: YAML with one section per folder, its key the folder's kind. The chosen model's
// folder comes first, so it wins over a file of the same name elsewhere. (A JSON string is a YAML string.)
function pathsFile(dirs, first = null) {
  const list = first ? [...dirs].sort((a, b) => (platform.samePath(b.dir, first) ? 1 : 0) - (platform.samePath(a.dir, first) ? 1 : 0)) : dirs;
  return `# Written by RoundHouse for this run: where the models are. ComfyUI only reads these folders.\n${list.filter(d => !/[\r\n]/.test(d.dir)).map((d, i) => `folder_${i + 1}:\n  ${d.type}: ${JSON.stringify(d.dir)}\n`).join('')}`;
}

// What PyTorch in this copy can use: 'cuda' (NVIDIA, and AMD's ROCm), 'xpu' (Intel), 'mps' (Apple) or 'cpu'. ComfyUI
// itself stops at start when there is no graphics card and it was not told "--cpu". Asked once for each program.
const DEVICE = "import torch\nx=getattr(torch,'xpu',None)\nprint('cuda' if torch.cuda.is_available() else 'xpu' if x and x.is_available() else 'mps' if torch.backends.mps.is_available() else 'cpu')";
const devices = new Map();
async function device(exe, env) {
  if (devices.has(exe)) return devices.get(exe);
  const r = await require('../engines').run(exe, ['-s', '-c', DEVICE], path.dirname(exe), 120000, env);
  const d = (String(r.stdout).trim().split(/\s+/).pop() || '').match(/^(cuda|xpu|mps|cpu)$/);
  if (!d) return null;                                     // it could not say: ComfyUI's own log will
  devices.set(exe, d[1]); return d[1];
}
const VRAM = ['--gpu-only', '--highvram', '--lowvram', '--novram'];   // ComfyUI takes one of these or --cpu, not both

// Before a start (lib/runner.js): { files: [{ file, text }], args, notes, inst }.
async function prepare({ manifest, exe, model, vars, args }) {
  const svc = model.services && model.services[manifest.id];
  if (!svc || !model.file) throw new Error(`${manifest.name} does not have this model any more. Rescan your model folders and try again.`);
  const type = svc.id.slice(0, svc.id.indexOf('/')), name = svc.id.slice(type.length + 1);
  const { dirs, files } = found(roots(), true); const file = (files[type] || []).find(f => f.name === name);
  if (!file) throw new Error(`${model.file} is not there any more. Rescan your model folders and try again.`);
  const folder = file.path.slice(0, -(name.length + 1));
  fs.mkdirSync(picturesDir(), { recursive: true });
  const notes = []; const more = [];
  if (!args.includes('--cpu') && await device(exe, require('../engines').helperEnv(manifest, exe)) === 'cpu') {
    const clash = VRAM.find(f => args.includes(f));
    if (clash) throw new Error(`ComfyUI's PyTorch found no graphics card it can use, so ComfyUI can only run on the processor here. Take ${clash} out of the start settings and start again.`);
    more.push('--cpu'); notes.push('PyTorch found no graphics card it can use, so ComfyUI runs on the processor (--cpu). A picture can take many minutes.');
  }
  return { files: [{ file: path.join(vars.run_dir, 'model-paths.yaml'), text: pathsFile(dirs, folder) }], args: more, notes, inst: { driver: 'comfyui', driverModel: svc.id } };
}
let roots = () => [];
const setRoots = fn => { roots = fn; };

module.exports = { TYPES, scan, found, forget, learn, theirs, entries, infoFrom, pathsFile, prepare, setData, setRoots, picturesDir, _devices: devices };
