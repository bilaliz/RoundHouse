// The shared model library: one read-only scan of every folder the user added, whatever tool put the files there.
// It understands plain folders, the Hugging Face cache (links to blobs), Ollama's blob store and LM Studio's folders,
// so every engine is pointed at the same file and nothing is downloaded twice. It never writes, moves or deletes.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const platform = require('./platform');

const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'site-packages', '.cache', '.locks',
  '$recycle.bin', 'system volume information', '.test-tmp', 'tmp', 'temp', '_trash']);
// folders image and video tools keep their parts in: real model files, but not ones a chat engine can run
const MEDIA_DIRS = new Set(['diffusion_models', 'unet', 'vae', 'vae_approx', 'loras', 'text_encoders', 'clip', 'clip_vision',
  'checkpoints', 'controlnet', 'upscale_models', 'latent_upscale_models', 'style_models', 'model_patches', 'comfyui']);
const MEDIA_ARCH = /^(flux|sd1|sd3|sdxl|wan|ltxv?|hidream|qwen_image|lumina|aura|cosmos|hunyuan|pixart|chroma|z_image)/i;
const MEDIA_NAME = /(^|[-_ /.])(qwen-image|flux|sdxl|stable-diffusion|wan2|ltx|hidream|minimax[-_]h3|hunyuan-?video|z-image)/i;
const MAX_DEPTH = 9;
// The folder names that may say a model is part of a picture tool: only those below the model folder the person added
// (the scan's root), and the root's own last folder (a root that is ComfyUI's checkpoints folder itself). Folders above the
// root never count, so a library kept under a folder named comfyui, or a home folder named "clip" leaves chat models as chat. The
// root's own name "comfyui" does not count either: it names the app, not a kind of model.
function mediaSegs(p, root) {
  const norm = x => String(x || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const full = norm(p).toLowerCase(), base = norm(root).toLowerCase();
  const below = base && full.startsWith(`${base}/`) ? full.slice(base.length + 1).split('/').slice(0, -1) : [];
  const own = base.split('/').pop();
  return own && own !== 'comfyui' ? [own, ...below] : below;
}

// Ids are made from the path. Windows ignores case in paths, so it does here too; on Linux two names that differ only
// in case are two files and get two ids.
const idOf = p => crypto.createHash('sha1').update(platform.pathKey(p)).digest('hex').slice(0, 12);

// The path a link really leads to. A Windows drive mounted in Linux can hold Windows links whose target is a Windows
// path ("E:\models\x.gguf"), which Linux cannot follow; that target is looked for on the mounted Windows drives.
function realOf(p) {
  try { return fs.realpathSync(p); } catch { if (platform.WIN) return null; }
  let cur = p;
  for (let hop = 0; hop < 8; hop++) {
    let t; try { t = fs.readlinkSync(cur); } catch { return null; }
    const next = platform.fromWindowsPath(t) || path.resolve(path.dirname(cur), t);
    try { return fs.realpathSync(next); } catch { cur = next; }
  }
  return null;
}
// What an engine is given: the path itself when it can be opened, else where its Windows link leads.
const openable = p => { try { fs.statSync(p); return p; } catch { return realOf(p); } };
const statOf = p => { const r = openable(p); if (!r) throw new Error('missing'); return fs.statSync(r); };
const quantOf = name => (name.match(/(?:^|[-._])((?:UD-)?(?:I?Q\d+(?:_[A-Z0-9]+)*|BF16|F16|F32|FP8|FP16|NVFP4|INT8|AWQ|[48]bit))(?=[-._]|$)/i) || [])[1]?.toUpperCase() || null;

// ---- GGUF header: name, architecture and trained context, read from the first megabyte only ----
function readGgufMeta(file) {
  const out = {};
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(1 << 20);
    const len = fs.readSync(fd, buf, 0, buf.length, 0);
    if (len < 24 || buf.toString('latin1', 0, 4) !== 'GGUF') return out;
    let o = 8; o += 8;                                   // version, tensor count
    const count = Number(buf.readBigUInt64LE(o)); o += 8;
    const sizes = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
    const str = () => { const n = Number(buf.readBigUInt64LE(o)); o += 8; if (o + n > len) throw 0; const s = buf.toString('utf8', o, o + n); o += n; return s; };
    const val = t => {
      if (t === 8) return str();
      if (t === 9) {
        const it = buf.readUInt32LE(o); o += 4; const n = Number(buf.readBigUInt64LE(o)); o += 8;
        if (it === 8) { for (let i = 0; i < n; i++) str(); } else { o += n * sizes[it]; if (o > len) throw 0; }
        return undefined;
      }
      const at = o; o += sizes[t]; if (o > len) throw 0;
      return t === 4 ? buf.readUInt32LE(at) : t === 5 ? buf.readInt32LE(at) : t === 10 ? Number(buf.readBigUInt64LE(at))
        : t === 11 ? Number(buf.readBigInt64LE(at)) : t === 6 ? buf.readFloatLE(at) : t === 7 ? !!buf[at] : buf[at];
    };
    for (let i = 0; i < count; i++) {
      const key = str(); const t = buf.readUInt32LE(o); o += 4; const v = val(t);
      if (key === 'general.name') out.title = v;
      else if (key === 'general.architecture') out.arch = v;
      else if (key === 'general.size_label') out.params = v;
      else if (key === 'general.type') out.type = v;
      else if (/\.context_length$/.test(key)) out.ctx = v;
      else if (/\.block_count$/.test(key)) out.layers = v;
      else if (/\.pooling_type$/.test(key)) out.pooling = true;
      // a picture reader (mmproj) says which of the two it has; a model with them inside its own file has their layers
      else if (key === 'clip.has_vision_encoder') out.sees = !!v;
      else if (key === 'clip.has_audio_encoder') out.hears = !!v;
      else if (key === 'clip.has_gen_audio_encoder' && v) out.speaks = true;
      if (/\.vision\.block_count$/.test(key) && v > 0) out.sees = out.sees !== false;
      if (/\.audio\.block_count$/.test(key) && !/\.gen\./.test(key) && v > 0) out.hears = out.hears !== false;
    }
  } catch { /* ran past the first megabyte (a long token list): keep what was read */ }
  finally { if (fd != null) fs.closeSync(fd); }
  return out;
}

function hfInfo(p) {
  const m = p.replace(/\\/g, '/').match(/models--([^/]+?)--([^/]+)\/snapshots\/[^/]+(?:\/|$)/);
  return m ? { repo: `${m[1]}/${m[2]}` } : null;
}

// ---- What kind of model a Hugging Face folder holds: its own metadata first, its name only as the fallback ----
// Hugging Face pipeline tags that mean "turns text into vectors or scores", "writes text", or "makes pictures and sound".
const VECTOR_TASKS = new Set(['feature-extraction', 'sentence-similarity', 'text-ranking']);
const TEXT_TASKS = new Set(['text-generation', 'text2text-generation', 'image-text-to-text', 'conversational', 'any-to-any', 'video-text-to-text']);
const MEDIA_TASKS = new Set(['text-to-image', 'image-to-image', 'text-to-video', 'image-to-video', 'text-to-audio', 'unconditional-image-generation']);
// Encoders with no head (what embedding models are saved as), and a classifier with one output (a cross-encoder reranker).
const ENCODER_ARCH = /^((Bert|XLMRoberta|Roberta|DistilBert|MPNet|NomicBert|ModernBert|JinaBert|Electra|DebertaV2|New)Model|HF_ColBERT)$/;
const RERANK_ARCH = /ForSequenceClassification$/;
// The fallback when a folder says nothing: a word in the name (bge-m3, jina-reranker-v2, ms-marco-MiniLM cross-encoder).
// Whole words only, so "Frankenmerge" or "rank" alone are not rerankers.
const VECTOR_NAME = /(^|[-_. /])(bge|e5|gte|minilm|mpnet|[a-z]*embed[a-z]*|rerank(er|ing)?|cross-?encoder|colbert(v2)?|splade|sentence-transformers|sentence)([-_. /]|$)/i;
// The model card's "pipeline_tag" and "library_name", from the YAML block at the top of README.md (first 16 KB only).
function cardOf(dir) {
  let fd; try {
    fd = fs.openSync(path.join(dir, 'README.md'), 'r'); const buf = Buffer.alloc(16384); const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.toString('utf8', 0, n).replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/); if (!head) return {};
    const field = k => { const m = head[1].match(new RegExp(`^${k}:\\s*["']?([\\w.-]+)`, 'm')); return m ? m[1].toLowerCase() : null; };
    return { task: field('pipeline_tag'), library: field('library_name') };
  } catch { return {}; } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* closed */ } }
}
// The parts of a folder's model that see and hear, from its config.json (an omni model keeps them under "thinker_config").
function senses(cfg) {
  const has = k => [cfg, cfg.thinker_config].some(c => c && c[k] && typeof c[k] === 'object');
  return { ...(has('vision_config') ? { sees: true } : {}), ...(has('audio_config') ? { hears: true } : {}) };
}
// 'embedding' (embedding and reranking models), 'media' or 'chat' for a folder with config.json, and the task its card names.
function folderKind(dir, names, cfg, name) {
  const card = names.has('README.md') ? cardOf(dir) : {};
  const task = card.task || null;
  if (task && VECTOR_TASKS.has(task)) return { category: 'embedding', task };
  if (task && TEXT_TASKS.has(task)) return { category: 'chat', task };
  if (task && MEDIA_TASKS.has(task)) return { category: 'media', task };
  // sentence-transformers saves modules.json (an embedding model), or "sentence_transformers" in config.json (a cross-encoder)
  if (names.has('modules.json') || names.has('config_sentence_transformers.json') || cfg.sentence_transformers || card.library === 'sentence-transformers') return { category: 'embedding', task };
  const arch = [].concat(cfg.architectures || []);
  if (arch.some(a => ENCODER_ARCH.test(a))) return { category: 'embedding', task };
  const labels = cfg.id2label ? Object.keys(cfg.id2label).length : cfg.num_labels;
  if (arch.some(a => RERANK_ARCH.test(a)) && labels === 1) return { category: 'embedding', task };
  if (VECTOR_NAME.test(name)) return { category: 'embedding', task };
  return { category: 'chat', task };
}

// folders: [{ format, has: [file names] }] from plug-ins' "folders" (spec section 12): a folder holding every named file is one model of that format
function scan(roots, extensions, cache = {}, folders = []) {
  const exts = new Set(['gguf', ...extensions.map(e => e.toLowerCase())]); exts.delete('safetensors');
  const found = new Map();                               // real path -> model, so links and copies of one file appear once
  const problems = [];
  const add = m => {
    const real = realOf(m.file);
    if (!real) { problems.push({ path: m.file, issue: 'The link points to a file that is missing.' }); return; }
    let key = platform.pathKey(real);
    try { const s = fs.statSync(real, { bigint: true }); if (s.isFile() && s.nlink > 1n && s.ino) key = `ino:${s.dev}:${s.ino}`; } catch { /* keep the path */ }   // hard links: one file, several names
    if (found.has(key)) { const first = found.get(key); if (!first.alsoAt.includes(m.file)) first.alsoAt.push(m.file); return; }
    found.set(key, { id: idOf(real), alsoAt: [], ...m, real });
  };

  const ggufModel = (link, root, extra = {}) => {
    const file = openable(link);
    let st; try { st = fs.statSync(file); } catch { problems.push({ path: link, issue: 'The link points to a file that is missing.' }); return; }
    const base = path.basename(link, path.extname(link));
    const part = base.match(/^(.*)-(\d{5})-of-(\d{5})$/);
    if (part && part[2] !== '00001') return;             // later pieces of a split model ride along with the first
    let size = st.size;
    if (part) for (let i = 2; i <= +part[3]; i++) { try { size += statOf(path.join(path.dirname(link), `${part[1]}-${String(i).padStart(5, '0')}-of-${part[3]}.gguf`)).size; } catch { problems.push({ path: file, issue: `Piece ${i} of ${+part[3]} is missing.` }); return; } }
    const ck = `${file}|${st.size}|${st.mtimeMs}|3`;          // 3: what is read from a file; files read by an older version are read again
    const meta = { ...(cache[ck] || (cache[ck] = readGgufMeta(file))), ...(extra.sees ? { sees: true } : {}) };
    const name = extra.name || (part ? part[1] : base);
    const segs = mediaSegs(link, root);
    let category = 'chat';
    if (/mmproj|projector|clip-vision|vision-proj/i.test(base) || meta.type === 'mmproj' || meta.type === 'projector' || meta.arch === 'clip') category = 'projector';
    else if (segs.some(s => MEDIA_DIRS.has(s)) || MEDIA_ARCH.test(meta.arch || '') || MEDIA_NAME.test(`${hfInfo(link)?.repo || ''} ${name}`)) category = 'media';
    else if (meta.pooling || VECTOR_NAME.test(name)) category = 'embedding';               // pooling: llama.cpp's embedding and reranking models
    const hf = hfInfo(link);
    add({ name, file, format: 'gguf', category, size, root, quant: quantOf(name), repo: hf?.repo || extra.repo || null,
      source: extra.source || (hf ? 'Hugging Face' : 'Folder'), meta, parts: part ? +part[3] : 1, ...(extra.tag ? { tag: extra.tag } : {}) });
  };

  const bundle = (dir, root, files) => {
    let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { /* unreadable config */ }
    let size = 0, shards = 0;
    for (const f of files) if (/\.safetensors$/i.test(f.name)) { try { size += statOf(path.join(dir, f.name)).size; shards++; } catch { problems.push({ path: path.join(dir, f.name), issue: 'A weight file is missing.' }); return; } }
    const hf = hfInfo(dir + path.sep);
    const name = hf ? hf.repo.split('/')[1] : path.basename(dir);
    const segs = mediaSegs(`${dir}/x`, root);
    const names = new Set(files.map(f => f.name));
    let category = 'chat', task = null;
    if (segs.some(s => MEDIA_DIRS.has(s)) || !(cfg.architectures || cfg.model_type)) category = 'media';
    else ({ category, task } = folderKind(dir, names, cfg, `${name} ${hf?.repo || ''}`));
    // an MLX conversion (mlx-lm writes "quantization": { group_size, bits } into config.json; Hugging Face's own key is
    // quantization_config): only MLX engines run it, so it is its own format
    const mlx = !!(cfg.quantization && typeof cfg.quantization === 'object' && 'bits' in cfg.quantization);
    add({ name, file: dir, format: mlx ? 'mlx' : 'safetensors', category, size, root, quant: quantOf(name) || (mlx ? `${cfg.quantization.bits}BIT` : null), repo: hf?.repo || null,
      source: hf ? 'Hugging Face' : 'Folder', meta: { arch: cfg.model_type || (cfg.architectures || [])[0], ctx: cfg.max_position_embeddings, ...(task ? { task } : {}), ...senses(cfg) }, parts: shards });
  };

  const ollama = (root, libraryRoot) => {
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else manifest(p); } };
    const manifest = file => {
      try {
        const j = JSON.parse(fs.readFileSync(file, 'utf8'));
        const layer = (j.layers || []).find(l => l.mediaType === 'application/vnd.ollama.image.model');
        if (!layer) return;
        const reader = (j.layers || []).some(l => l.mediaType === 'application/vnd.ollama.image.projector');
        const blob = path.join(root, 'blobs', layer.digest.replace(':', '-'));
        const rel = path.relative(path.join(root, 'manifests'), file).split(path.sep);
        const tag = rel.pop(), model = rel.pop();
        // the name Ollama itself uses: "qwen3:latest", "user/qwen3:8b", "hf.co/org/repo:Q4_K_M"
        const [host, ...ns] = rel;
        const ollamaName = `${host === 'registry.ollama.ai' ? (ns.join('/') === 'library' ? '' : `${ns.join('/')}/`) : `${[host, ...ns].join('/')}/`}${model}:${tag}`;
        ggufModel(blob, libraryRoot, { name: tag === 'latest' ? model : `${model}-${tag}`, source: 'Ollama', repo: rel.slice(1).concat(model).join('/') + ':' + tag, tag: ollamaName, sees: reader });
      } catch { /* not a manifest */ }
    };
    try { walk(path.join(root, 'manifests')); } catch { /* empty store */ }
  };

  const walk = (dir, root, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (e) { if (e.code === 'EACCES' || e.code === 'EPERM') problems.push({ path: dir, issue: 'RoundHouse is not allowed to read this folder, so models in it are left out.' }); return; }
    const names = new Set(entries.map(e => e.name));
    // an Ollama store: its models are named by its manifests. Other folders beside them are still read, because a store
    // can sit at the top of a model folder (Ollama makes empty "manifests" and "blobs" wherever OLLAMA_MODELS points).
    const store = names.has('manifests') && names.has('blobs');
    if (store) ollama(dir, root);
    if (names.has('model_index.json')) {                 // an image or video pipeline: one item, not one per part
      let size = 0; const sum = d => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) sum(p); else { try { size += fs.statSync(p).size; } catch { /* broken link */ } } } } catch { /* unreadable */ } };
      sum(dir); const hf = hfInfo(dir + path.sep);
      // pictures or videos: the pipeline it names itself ("WanPipeline"), and its card's task
      const meta = {}; try { const p = JSON.parse(fs.readFileSync(path.join(dir, 'model_index.json'), 'utf8'))._class_name; if (typeof p === 'string' && /^\w{1,80}$/.test(p)) meta.pipeline = p; } catch { /* unreadable */ }
      const task = names.has('README.md') ? cardOf(dir).task : null; if (task && MEDIA_TASKS.has(task)) meta.task = task;
      add({ name: hf ? hf.repo.split('/')[1] : path.basename(dir), file: dir, format: 'diffusers', category: 'media', size, root, quant: null, repo: hf?.repo || null, source: hf ? 'Hugging Face' : 'Folder', meta, parts: 1 });
      return;
    }
    const lower = new Set(entries.map(e => e.name.toLowerCase()));
    const marked = folders.find(f => f.has.every(n => lower.has(n)));
    if (marked) {                                        // an engine's own folder format, known by its marker files
      let size = 0; const sum = d => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) sum(p); else { try { size += fs.statSync(p).size; } catch { /* broken link */ } } } } catch { /* unreadable */ } };
      sum(dir); const hf = hfInfo(dir + path.sep); const name = hf ? hf.repo.split('/')[1] : path.basename(dir);
      add({ name, file: dir, format: marked.format, category: VECTOR_NAME.test(name) ? 'embedding' : 'chat', size, root, quant: quantOf(name), repo: hf?.repo || null, source: hf ? 'Hugging Face' : 'Folder', meta: {}, parts: 1 });
      return;
    }
    if (names.has('config.json') && entries.some(e => /\.safetensors$/i.test(e.name))) { bundle(dir, root, entries); return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      let isDir = e.isDirectory(); let into = p;          // a folder link whose Windows target Linux cannot follow is read where it leads
      if (e.isSymbolicLink()) { try { isDir = statOf(p).isDirectory(); if (isDir) into = openable(p); } catch { if (exts.has(path.extname(e.name).slice(1).toLowerCase())) problems.push({ path: p, issue: 'The link points to a file that is missing.' }); continue; } }
      if (isDir) {
        const low = e.name.toLowerCase();
        if (store && /^(manifests|manifests-v\d+|blobs)$/.test(low)) continue;
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(low) && !(low === 'blobs' && (names.has('manifests') || names.has('snapshots')))) walk(into, root, depth + 1);
        continue;
      }
      const ext = path.extname(e.name).slice(1).toLowerCase();
      if (!exts.has(ext)) continue;
      if (/\.(part|partial|incomplete|tmp|downloading)$/i.test(e.name)) continue;
      if (ext === 'gguf') ggufModel(p, root);
      else {
        let st; try { st = statOf(p); } catch { continue; }
        const base = path.basename(e.name, path.extname(e.name)); const hf = hfInfo(p);
        if (ext === 'bin' && !/^ggml-/i.test(e.name)) continue;      // .bin is whisper.cpp's format only; other .bin files (weights inside model folders) are not models
        const category = ext === 'bin' ? 'speech' : 'chat';
        add({ name: base, file: openable(p), format: ext, category, size: st.size, root, quant: quantOf(base), repo: hf?.repo || null, source: hf ? 'Hugging Face' : 'Folder', meta: {}, parts: 1 });
      }
    }
  };

  const missing = [];
  for (const root of roots) { if (fs.existsSync(root)) walk(root, root, 0); else missing.push(root); }
  const models = [...found.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { models, problems, missing, scannedAt: Date.now() };
}

// Places model files usually live on a machine, offered the first time the library is empty.
function discoverRoots() {
  const home = require('os').homedir(); const env = process.env; const out = [];
  const push = p => { if (p && fs.existsSync(p) && !out.some(x => platform.samePath(x, path.resolve(p)))) out.push(path.resolve(p)); };
  const cache = env.XDG_CACHE_HOME || path.join(home, '.cache');
  push(env.HF_HUB_CACHE || env.HUGGINGFACE_HUB_CACHE || (env.HF_HOME && path.join(env.HF_HOME, 'hub')));
  push(path.join(home, '.cache', 'huggingface', 'hub')); push(path.join(cache, 'huggingface', 'hub'));
  push(env.OLLAMA_MODELS); push(path.join(home, '.ollama', 'models'));
  if (!platform.WIN) { push('/usr/share/ollama/.ollama/models'); push('/var/lib/ollama/.ollama/models'); }   // the Linux service's own store
  try { push(JSON.parse(fs.readFileSync(path.join(home, '.lmstudio', 'settings.json'), 'utf8')).downloadsFolder); } catch { /* no LM Studio */ }
  push(path.join(home, '.lmstudio', 'models')); push(path.join(home, '.cache', 'lm-studio', 'models'));
  push(env.LLAMA_CACHE); if (!platform.WIN) push(path.join(cache, 'llama.cpp')); if (platform.MAC) push(path.join(home, 'Library', 'Caches', 'llama.cpp'));
  push(path.join(home, 'models'));
  return out;
}

module.exports = { scan, discoverRoots, readGgufMeta, idOf };
