'use strict';
// Finding models on the model sites and downloading them into the shared library.
// Two sites are read: Hugging Face and ModelScope. Each engine plug-in may name where its own supported models are
// published ("catalog", spec section 15); without one, the engine's formats decide what to look for.
// A download goes to <model folder>/roundhouse/<owner>/<repo>/, is resumed if it stops, and is checked against the
// site's SHA-256 before it counts as done.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const accounts = require('./accounts');
const openrepos = require('./openrepos');

const HF = 'https://huggingface.co';
const MS = 'https://modelscope.cn';
const UA = { 'user-agent': 'roundhouse-local' };
const QUANT = /[-._]((?:UD-)?(?:IQ\d_\w+|Q\d+_K(?:_[A-Z]+)?|Q\d+_\d|Q\d+|BF16|F16|F32|FP8|FP16|NVFP4|MXFP4))(?:-\d{5}-of-\d{5})?\.gguf$/i;
const HELPER = /^(mmproj|mtp|dflash|draft)[-_.]|[-_.](mmproj|imatrix)[-_.]/i;
const JUNK = /(^|\/)(\.git.*|.*\.(png|jpe?g|gif|webp|mp4|pdf|ipynb))$/i;

const hfHeaders = () => { const t = accounts.ownToken('huggingface'); return t ? { ...UA, authorization: `Bearer ${t}` } : { ...UA }; };
async function getJson(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
  if (!r.ok) { const e = new Error(r.status === 429 ? 'The site is limiting requests right now. Try again in a few minutes.' : `The site answered with an error (${r.status}).`); e.status = r.status; throw e; }
  return { json: await r.json(), headers: r.headers };
}

// What a plug-in looks for: { official: [{ author, filter, search, label }], community: { filter, pipeline }, mode, exts }
function plan(m) {
  const c = m.catalog && typeof m.catalog === 'object' ? m.catalog : {};
  const formats = (m.formats || []).filter(f => !['ollama', 'lmstudio', 'lemonade', 'localai', 'docker-model'].includes(f));
  const folderFormats = new Set((Array.isArray(m.folders) ? m.folders : []).map(f => String(f.format).toLowerCase()));
  const main = formats[0] || null;
  const mode = c.mode || (!main ? null : main === 'gguf' ? 'gguf' : (main === 'safetensors' || folderFormats.has(main)) ? 'repo' : 'ext');
  const community = c.community === false ? null : (c.community || (main === 'gguf' ? { filter: ['gguf'] }
    : main === 'safetensors' ? { filter: ['safetensors'], pipeline: 'text-generation' } : main ? { filter: [main] } : null));
  const official = (Array.isArray(c.official) ? c.official : c.official ? [c.official] : []).filter(o => o && typeof o === 'object');
  return { mode, exts: mode === 'ext' ? formats.filter(f => f !== 'gguf' && f !== 'safetensors') : [], formats, official, community, note: c.note || null, link: c.link || null };
}

// ---- search ----
function hfQuery(spec, q, sort, cursor) {
  // The next page is the address Hugging Face gave in its Link header, and it is fetched with the user's token. So only
  // a Hugging Face address is taken: a cursor naming any other host (made up by a caller) is refused, never sent the token.
  if (cursor) {
    let u; try { u = new URL(cursor, HF); } catch { throw Object.assign(new Error('That page link is not valid.'), { status: 400 }); }
    if (u.origin !== HF) throw Object.assign(new Error('That page link is not a Hugging Face address.'), { status: 400 });
    return u.toString();
  }
  const u = new URL(`${HF}/api/models`);
  for (const f of [].concat(spec.filter || [])) u.searchParams.append('filter', f);
  if (spec.author) u.searchParams.set('author', spec.author);
  if (spec.pipeline) u.searchParams.set('pipeline_tag', spec.pipeline);
  const text = [spec.search, q].filter(Boolean).join(' ').trim(); if (text) u.searchParams.set('search', text);
  u.searchParams.set('sort', ['downloads', 'likes', 'lastModified', 'trendingScore'].includes(sort) ? sort : 'downloads');
  u.searchParams.set('direction', '-1'); u.searchParams.set('limit', '30');
  for (const e of ['downloads', 'likes', 'lastModified', 'tags', 'gated', 'pipeline_tag', 'library_name']) u.searchParams.append('expand[]', e);
  return u.toString();
}
// the model this one was made from, as the site's own tags say it
const baseTag = tags => { const t = (tags || []).map(x => /^base_model:(?:\w+:)?([\w.-]+\/[\w.-]+)$/.exec(String(x))).find(Boolean); return t ? t[1] : null; };
async function searchHf(spec, q, sort, cursor) {
  const { json, headers } = await getJson(hfQuery(spec, q, sort, cursor), { headers: hfHeaders() });
  const next = ((headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/) || [])[1] || null;
  return { next, results: (Array.isArray(json) ? json : []).map(r => ({ source: 'huggingface', repo: r.id, downloads: r.downloads || 0, likes: r.likes || 0, updated: r.lastModified || null,
    gated: !!r.gated, tags: (r.tags || []).filter(t => !/^(base_model|license|region|arxiv|dataset):|^[a-z]{2}$/.test(t)).slice(0, 6),
    params: null, page: `${HF}/${r.id}`, task: r.pipeline_tag || null, formats: formatsOf([...(r.tags || []), r.library_name], r.id), marks: marksOf(r.tags), base: baseTag(r.tags) })) };
}
// ModelScope's own words for the kinds of file and of model
const MS_FILES = ['gguf', 'safetensors', 'onnx', 'mlx'];
const MS_KIND = { 'text-generation': 'text-generation', 'image-text-to-text': 'image-text-to-text', 'text-to-image': 'text-to-image-synthesis', 'automatic-speech-recognition': 'auto-speech-recognition', 'text-to-speech': 'text-to-speech', 'feature-extraction': 'sentence-embedding', 'text-to-video': 'text-to-video-synthesis', 'any-to-any': 'any-to-any' };
async function searchMs(spec, q, sort, cursor) {
  const page = +cursor || 1; const filters = [].concat(spec.filter || []), files = filters.filter(f => MS_FILES.includes(f)), tags = filters.filter(f => !MS_FILES.includes(f)), kind = MS_KIND[spec.pipeline];
  const body = { PageSize: 30, PageNumber: page, SortBy: { downloads: 'DownloadsCount', likes: 'StarsCount', lastModified: 'GmtModified', trendingScore: 'Default' }[sort] || 'DownloadsCount', Target: '', SingleCriterion: [],
    Name: [spec.author, spec.search, q].filter(Boolean).join(' ').trim(),
    Criterion: [...files.map(f => ['libraries', f]), ...tags.map(t => ['tags', t]), ...(kind ? [['tasks', kind]] : [])].map(([category, v]) => ({ category, predicate: 'contains', values: [v] })) };
  const { json } = await getJson(`${MS}/api/v1/dolphin/models`, { method: 'PUT', headers: { ...UA, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = (json && json.Data && json.Data.Model) || {}; const list = data.Models || [];
  return { next: page * 30 < (data.TotalCount || 0) ? String(page + 1) : null, results: list.map(r => ({ source: 'modelscope', repo: `${r.Path}/${r.Name}`, downloads: r.Downloads || 0, likes: r.Stars || 0,
    updated: r.LastUpdatedTime ? new Date(r.LastUpdatedTime * 1000).toISOString() : null, gated: false, tags: (r.Tags || []).slice(0, 6), page: `${MS}/models/${r.Path}/${r.Name}`,
    task: msTask(r), formats: formatsOf([...(r.Tags || []), ...(r.Libraries || [])], r.Name), marks: marksOf([...(r.Tags || []), ...(r.Libraries || [])]) })) };
}
// The model formats a search result is published in, read from its tags and library: what decides which engines can load it.
const FORMAT_TAGS = { gguf: 'gguf', safetensors: 'safetensors', onnx: 'onnx', openvino: 'openvino', mlx: 'mlx', exl2: 'exl2', exl3: 'exl3', 'mlc-llm': 'mlc', mlc: 'mlc', 'ggml': 'bin', 'whisper.cpp': 'bin' };
function formatsOf(tags, repo = '') {
  const out = new Set(); for (const t of tags || []) { const f = FORMAT_TAGS[String(t || '').toLowerCase()]; if (f) out.add(f); }
  // a "-GGUF" repo keeps its base model's "safetensors" tag but holds only GGUF files
  if (out.has('gguf') && /gguf/i.test(repo)) out.delete('safetensors');
  return [...out];
}
// every tag in lower case, for matching an engine's own catalog tags (basalt, janas, strata…)
const marksOf = tags => [...new Set((tags || []).map(t => String(t || '').toLowerCase()).filter(t => t && !/^(base_model|license|region|arxiv|dataset|doi|endpoints)/.test(t)))];
const MS_TASK = { 'text-generation': 'text-generation', chat: 'text-generation', 'text-to-image-synthesis': 'text-to-image', 'auto-speech-recognition': 'automatic-speech-recognition', 'sentence-embedding': 'feature-extraction', 'text-to-speech': 'text-to-speech', 'text-to-video-synthesis': 'text-to-video' };
const msTask = r => { const t = String((r.Tasks && r.Tasks[0] && r.Tasks[0].Name) || '').toLowerCase(); return MS_TASK[t] || t || null; };   // (a kind without a word of ours keeps its own, so it is not taken for a chat model)
// Kinds of model a person looks for, as the sites name them.
const TASKS = {
  text: { pipeline: 'text-generation' }, vision: { pipeline: 'image-text-to-text' }, image: { pipeline: 'text-to-image' },
  speech: { pipeline: 'automatic-speech-recognition' }, voice: { pipeline: 'text-to-speech' }, embed: { pipeline: 'feature-extraction' }, any: {},
  video: { pipeline: 'text-to-video' },
  // Kinds the sites have no one word for. also: further searches, put together with the first; keep: which results of a
  // search are of this kind; tags: the makers' own words for it; is: the kind of all of them; ms: how ModelScope is asked, which has fewer kinds and its own tags
  hears: { pipeline: 'audio-text-to-text', also: { pipeline: 'any-to-any', keep: r => HEARS_NAME.test(`${r.repo} ${(r.marks || []).join(' ')}`) }, is: 'audio-text-to-text', ms: { pipeline: 'any-to-any', keep: r => HEARS_NAME.test(r.repo) } },
  live: { tags: ['full-duplex'], keep: r => !/^(text-generation|image-text-to-text|text-to-speech|automatic-speech-recognition)$/.test(r.task || ''), also: [{ tags: ['personaplex'] }, { tags: ['lfm3-omni', 'gguf'] }, { tags: ['lfm3-audio', 'gguf'] }], is: 'audio-to-audio', ms: { tags: ['full-duplex'] } },
  music: { pipeline: 'text-to-audio', is: 'text-to-audio', ms: { tags: ['music'], keep: r => !r.task || /audio|music/.test(r.task) } },
  documents: { pipeline: 'image-text-to-text', tags: ['ocr'] },
};
const HEARS_NAME = /omni|gemma-?(4|3n)|minicpm-?o(?![a-z])|audio|voxtral|ultravox/i;
const FILES = ['gguf', 'safetensors', 'onnx', 'openvino', 'mlx', 'exl2', 'exl3', 'mlc-llm'];
// What to ask a site for when only one engine's models are wanted: the tag its models carry, else its file type. null when
// neither says anything (Ollama has a catalog of its own). A tag of its own already says what kind of model it is, and
// many who use it name no kind, or "sees pictures" for a chat model: then the kind is left out.
function engineFilter(m) { const p = plan(m); const tags = [].concat((p.community && p.community.filter) || []); return tags.length ? tags : p.formats.filter(f => ['gguf', 'safetensors'].includes(f)).slice(0, 1); }
function engineSpec(m, task) {
  const p = plan(m); if (!p.community && p.official[0]) return { ...p.official[0], own: true };   // runs only what its own makers publish
  const filter = engineFilter(m); if (!filter.length) return null; const own = filter.some(f => !FILES.includes(f));
  return { ...(own && task === 'text' ? {} : TASKS[task] || {}), filter };
}
// One kind of model on one site: one search, or two put together (the second only for the first page).
async function searchKind({ also, keep, is, ms, tags, ...spec }, source, q, sort, cursor) {
  if (ms && source === 'modelscope') { delete spec.pipeline; Object.assign(spec, { pipeline: ms.pipeline }); tags = ms.tags; keep = ms.keep; also = null; }
  const ask = (s, t) => { const o = { ...s, filter: [...new Set([...spec.filter, ...(t || [])])] }; return source === 'modelscope' ? searchMs(o, q, sort, cursor) : searchHf(o, q, sort, cursor); };
  const [first, ...others] = await Promise.all([ask(spec, tags), ...(also && !cursor ? [].concat(also) : []).map(x => ask({ ...spec, pipeline: x.pipeline }, x.tags).then(r => ({ results: x.keep ? r.results.filter(x.keep) : r.results }), () => ({ results: [] })))]);
  let results = keep ? first.results.filter(keep) : first.results;
  if (others.length) {
    const have = new Set(results.map(r => r.repo)), more = others.flatMap(o => o.results).filter(r => !have.has(r.repo) && have.add(r.repo));
    const by = { downloads: r => r.downloads, likes: r => r.likes, lastModified: r => Date.parse(r.updated) || 0 }[sort];
    if (by) results = [...results, ...more].sort((x, y) => by(y) - by(x));
    else { const out = []; for (let i = 0; i < Math.max(results.length, more.length); i++) out.push(results[i], more[i]); results = out.filter(Boolean); }   // "Trending" gives no figure to sort by: taken in turn
  }
  return { ...first, results: is ? results.map(r => ({ ...r, task: is })) : results };
}
// One search over a whole site, for the Models page. The window tells which engines run each result. engine: a plug-in,
// when only the models of that engine are wanted.
async function discover({ source = 'huggingface', q = '', sort = 'downloads', cursor = null, task = 'text', format = '', engine = null } = {}) {
  const of = engine ? engineSpec(engine, task) : { ...(TASKS[task] || {}), filter: [] };
  if (!of) throw Object.assign(new Error(`${engine.name} has a list of models of its own. Open it from the Engines page.`), { status: 400 });
  // the makers' own words for live voice say enough: an engine's own tag beside them would leave out nearly all of them
  if (engine && !of.own && task === 'live') of.filter = [];
  const kind = format === 'mlc' ? 'mlc-llm' : format; const spec = { ...of, filter: [...new Set([...[].concat(of.filter || []), ...(kind ? [kind] : [])])] };
  const out = await searchKind(spec, source, q, sort, cursor);
  return of.own ? { ...out, results: out.results.map(r => ({ ...r, madeFor: engine.id })) } : out;
}
// scope: "official" (index into the plug-in's official list) or "all"; source: huggingface | modelscope
async function search(m, { scope = 'all', which = 0, source = 'huggingface', q = '', sort = 'downloads', cursor = null } = {}) {
  const p = plan(m);
  const spec = scope === 'official' ? p.official[+which || 0] : p.community;
  if (!spec) return { results: [], next: null };
  return source === 'modelscope' ? searchMs(spec, q, sort, cursor) : searchHf(spec, q, sort, cursor);
}

// ---- a model's own page (its README), as text ----
// Read only for a model that came from there, and at most the first 512 KB. (A test may point it at a server here.)
const CARDS = (() => { const t = process.env.ROUNDHOUSE_HF_CARDS; return t && /^http:\/\/127\.0\.0\.1:\d+$/.test(t) ? t : null; })();
async function card(repo, ms = 6000, source = 'huggingface') {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || /(^|\/)\.+(\/|$)/.test(repo)) throw new Error('That is not a model address.');
  const at = source === 'modelscope' && !CARDS ? `${MS}/models/${repo}/resolve/master/README.md` : `${CARDS || HF}/${repo}/raw/main/README.md`;
  const r = await fetch(at, { headers: CARDS || source === 'modelscope' ? UA : hfHeaders(), signal: AbortSignal.timeout(ms) });
  if (r.status === 404 || r.status === 401 || r.status === 403) { try { await r.body.cancel(); } catch { /* none */ } return null; }
  if (!r.ok || !r.body) throw new Error(`The site answered with an error (${r.status}).`);
  const parts = []; let n = 0; const reader = r.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value)); n += value.length; if (n > 512 * 1024) { reader.cancel().catch(() => {}); break; } }
  return Buffer.concat(parts).toString('utf8').slice(0, 512 * 1024);
}

// the models an account is best known for, by name
async function modelsOf(author) {
  if (CARDS) return [];
  const { json } = await getJson(`${HF}/api/models?${new URLSearchParams({ author, sort: 'likes', direction: '-1', limit: '3' })}`, { headers: hfHeaders() });
  return (Array.isArray(json) ? json : []).map(r => String(r.id || '').split('/')[1]).filter(Boolean);
}

// ---- what a repo holds, as things to download ----
async function listFiles(source, repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('That is not a model address.');
  if (source === 'modelscope') {
    const { json } = await getJson(`${MS}/api/v1/models/${repo}/repo/files?Revision=master&Recursive=true`, { headers: UA });
    return ((json.Data && json.Data.Files) || []).filter(f => f.Type === 'blob').map(f => ({ path: f.Path, size: f.Size || 0, sha256: f.Sha256 || null }));
  }
  const out = []; let url = `${HF}/api/models/${repo}/tree/main?recursive=true`;
  for (let i = 0; url && i < 20; i++) {
    const h = hfHeaders(); const { json, headers } = await getJson(url, { headers: h });
    if (!h.authorization) openrepos.note(repo);          // shown without a sign-in: it is public
    for (const f of json) if (f.type === 'file') out.push({ path: f.path, size: (f.lfs && f.lfs.size) || f.size || 0, sha256: (f.lfs && f.lfs.oid) || null });
    url = ((headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/) || [])[1] || null;
  }
  return out;
}
const sum = files => files.reduce((a, f) => a + f.size, 0);
// The choices a person gets: one per quantisation for GGUF, one per file for an engine's own format, else the whole model.
async function choices(m, source, repo) {
  const p = plan(m); const files = (await listFiles(source, repo)).filter(f => !JUNK.test(f.path));
  const out = []; const extras = [];
  const byExt = ext => files.filter(f => f.path.toLowerCase().endsWith(`.${ext}`));
  if (p.mode === 'gguf' || (p.formats.includes('gguf') && byExt('gguf').length && p.mode !== 'repo')) {
    const groups = new Map();
    for (const f of byExt('gguf')) {
      const base = path.posix.basename(f.path);
      if (HELPER.test(base)) { extras.push({ label: base, kind: /mmproj/i.test(base) ? 'Vision add-on' : 'Helper file', files: [f], size: f.size }); continue; }
      const key = base.replace(/-\d{5}-of-\d{5}\.gguf$/i, '.gguf'); const q = (base.match(QUANT) || [])[1];
      const g = groups.get(key) || { label: q ? q.toUpperCase() : key.replace(/\.gguf$/i, ''), name: key, files: [] }; g.files.push(f); groups.set(key, g);
    }
    for (const g of groups.values()) out.push({ label: g.label, detail: g.files.length > 1 ? `${g.name}, ${g.files.length} parts` : g.name, files: g.files, size: sum(g.files) });
  }
  if (p.mode === 'ext' || p.exts.length) for (const ext of p.exts) for (const f of byExt(ext)) out.push({ label: path.posix.basename(f.path), detail: `.${ext} file`, files: [f], size: f.size });
  if (p.mode === 'repo' || !out.length) {
    // the whole model folder; where a repo carries the weights twice (safetensors and an older format), the older copy is left out
    const hasSt = files.some(f => /\.safetensors$/i.test(f.path));
    const keep = files.filter(f => !/\.gguf$/i.test(f.path) && !(hasSt && /(^|\/)(pytorch_model.*\.bin|.*\.(h5|msgpack|ot|onnx|onnx_data))$/i.test(f.path)) && !/(^|\/)onnx\//i.test(f.path));
    if (keep.length && (p.mode === 'repo' || !p.mode)) out.push({ label: 'Whole model', detail: `${keep.length} files`, files: keep, size: sum(keep), folder: true });
  }
  out.sort((a, b) => a.size - b.size);
  return { repo, source, choices: out, extras, total: files.length };
}

// Whether a choice is on this computer already. saved: in the folder its download goes to; have: there, or a file of the
// same name anywhere in the library (names, in lower case).
function held(ch, dest, names) {
  const saved = !!dest && ch.files.length > 0 && ch.files.every(f => fs.existsSync(path.join(dest, ...f.path.split('/'))));
  return { saved, have: saved || (!ch.folder && ch.files.length > 0 && ch.files.every(f => names.has(path.posix.basename(f.path).toLowerCase()))) };
}

// ---- downloads ----
const jobs = new Map(); let seq = 0; let running = false; let onDone = () => {};
const view = j => ({ id: j.id, source: j.source, repo: j.repo, label: j.label, dest: j.dest, files: j.files.length, fileIndex: j.fileIndex, bytesTotal: j.total, bytesDone: j.done,
  speed: j.speed, status: j.status, error: j.error || null, startedAt: j.startedAt, endedAt: j.endedAt || null, engine: j.engine || null });
const list = () => [...jobs.values()].map(view).sort((a, b) => b.startedAt - a.startedAt);
const urlOf = (source, repo, p) => (source === 'modelscope' ? `${MS}/models/${repo}/resolve/master/` : `${HF}/${repo}/resolve/main/`) + p.split('/').map(encodeURIComponent).join('/');

// Which model folder a download goes to: the one that already holds most models of this format, else the first.
function rootFor(roots, models, format) {
  const live = roots.filter(r => fs.existsSync(r)); if (!live.length) throw new Error('Add a model folder in Settings first, so there is somewhere to put the download.');
  const count = r => models.filter(x => x.root === r && x.format === format).length;
  return live.slice().sort((a, b) => count(b) - count(a))[0];
}
function start({ source, repo, files, label, root, engine }) {
  if (!Array.isArray(files) || !files.length) throw new Error('Nothing was chosen to download.');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('That is not a model address.');
  for (const f of files) if (typeof f.path !== 'string' || f.path.includes('..') || path.isAbsolute(f.path) || /^[\\/]/.test(f.path)) throw new Error('A file name in that model is not safe to save.');
  const dest = path.join(root, 'roundhouse', ...repo.split('/'));
  if ([...jobs.values()].some(j => j.dest === dest && j.label === label && (j.status === 'queued' || j.status === 'downloading'))) throw new Error('That download is already running.');
  const total = files.reduce((a, f) => a + (+f.size || 0), 0);
  try { const s = fs.statfsSync(root); const free = Number(s.bavail) * Number(s.bsize); if (free && total + 2e9 > free) throw new Error(`There is not enough free space in ${root}: this needs ${(total / 1e9).toFixed(1)} GB and ${(free / 1e9).toFixed(1)} GB is free.`); }
  catch (e) { if (/not enough free space/.test(e.message)) throw e; }
  const j = { id: `d${Date.now().toString(36)}${seq++}`, source, repo, label: label || repo, dest, files: files.map(f => ({ path: f.path, size: +f.size || 0, sha256: f.sha256 || null })), total, done: 0,
    fileIndex: 0, speed: 0, status: 'queued', startedAt: Date.now(), engine, abort: null };
  jobs.set(j.id, j); pump();
  return view(j);
}
function cancel(id) { const j = jobs.get(id); if (!j) return; if (j.status === 'queued' || j.status === 'downloading') { j.status = 'cancelled'; j.endedAt = Date.now(); if (j.abort) j.abort.abort(); } }
function forget(id) { const j = jobs.get(id); if (j && j.status !== 'queued' && j.status !== 'downloading') jobs.delete(id); }
function retry(id) { const j = jobs.get(id); if (!j || j.status === 'queued' || j.status === 'downloading' || j.status === 'done') return; j.status = 'queued'; j.error = null; j.endedAt = null; pump(); }

async function pump() {
  if (running) return; running = true;
  try {
    for (;;) {
      const j = [...jobs.values()].filter(x => x.status === 'queued').sort((a, b) => a.startedAt - b.startedAt)[0];
      if (!j) break;
      j.status = 'downloading';
      try { await run(j); if (j.status === 'downloading') { j.status = 'done'; j.endedAt = Date.now(); try { onDone(view(j)); } catch { /* the library rescan failing must not fail the download */ } } }
      catch (e) { if (j.status !== 'cancelled') { j.status = 'failed'; j.error = e.message; j.endedAt = Date.now(); } }
      j.speed = 0;
    }
  } finally { running = false; }
}
const hashFile = file => new Promise((resolve, reject) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject); });

async function run(j) {
  fs.mkdirSync(j.dest, { recursive: true });
  const before = () => j.files.slice(0, j.fileIndex).reduce((a, f) => a + f.size, 0);
  for (j.fileIndex = 0; j.fileIndex < j.files.length; j.fileIndex++) {
    const f = j.files[j.fileIndex]; const out = path.join(j.dest, ...f.path.split('/')); const part = `${out}.part`;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (fs.existsSync(out) && (!f.size || fs.statSync(out).size === f.size)) { j.done = before() + f.size; continue; }   // already here from an earlier try
    for (let attempt = 0; ; attempt++) {
      if (j.status !== 'downloading') throw new Error('Cancelled.');
      try { await fetchFile(j, f, part, before()); break; }
      catch (e) {
        if (j.status !== 'downloading' || e.fatal || attempt >= 5) throw e;
        await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));   // a dropped connection: carry on from where it stopped
      }
    }
    if (f.sha256) {
      const got = await hashFile(part);
      if (got !== f.sha256.toLowerCase()) { fs.rmSync(part, { force: true }); const e = new Error(`${f.path} did not match the site's checksum after downloading, so it was thrown away. Try again.`); e.fatal = true; throw e; }
    }
    fs.renameSync(part, out);
    j.done = before() + f.size;
  }
}
async function fetchFile(j, f, part, base) {
  let have = 0; try { have = fs.statSync(part).size; } catch { /* nothing yet */ }
  if (f.size && have > f.size) { fs.rmSync(part, { force: true }); have = 0; }
  if (f.size && have === f.size) { j.done = base + have; return; }
  const ac = new AbortController(); j.abort = ac;
  let idle = setTimeout(() => ac.abort(), 60000);
  try {
    const headers = j.source === 'huggingface' ? hfHeaders() : { ...UA };
    if (have) headers.range = `bytes=${have}-`;
    const r = await fetch(urlOf(j.source, j.repo, f.path), { headers, signal: ac.signal, redirect: 'follow' });
    if (r.status === 401 || r.status === 403) {
      const gatedRepo = /gated/i.test(r.headers.get('x-error-code') || '') || r.status === 403;
      const e = new Error(gatedRepo ? `${j.repo} asks you to accept its terms first. Open its page on Hugging Face, accept them, sign in on the Accounts page, then try again.`
        : `${j.repo} is private or needs a sign-in. Add your Hugging Face token on the Accounts page, then try again.`); e.fatal = true; throw e;
    }
    if (r.status === 404) { const e = new Error(`${f.path} is no longer in ${j.repo}.`); e.fatal = true; throw e; }
    if (r.status === 416) { fs.rmSync(part, { force: true }); throw new Error('The partial file did not fit; starting it again.'); }
    if (!r.ok) throw new Error(`The site answered with an error (${r.status}).`);
    if (j.source === 'huggingface' && !headers.authorization) openrepos.note(j.repo);
    if (have && r.status !== 206) { fs.rmSync(part, { force: true }); have = 0; }       // the site sent the whole file again
    if (!f.size) { const len = +(r.headers.get('content-length') || 0); if (len) { f.size = have + len; j.total += f.size; } }
    const file = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    let got = have, mark = Date.now(), markBytes = have;
    await new Promise((resolve, reject) => {
      const body = Readable.fromWeb(r.body);
      body.on('data', chunk => {
        got += chunk.length; j.done = base + got;
        clearTimeout(idle); idle = setTimeout(() => ac.abort(), 60000);
        const now = Date.now(); if (now - mark > 1000) { j.speed = Math.round((got - markBytes) / ((now - mark) / 1000)); mark = now; markBytes = got; }
      });
      body.on('error', reject); file.on('error', reject); file.on('finish', resolve);
      body.pipe(file);
    });
    if (f.size && got !== f.size) throw new Error('The connection closed before the file was complete.');
  } catch (e) {
    if (e.name === 'AbortError' && j.status === 'downloading') throw new Error('No data arrived for a minute.');
    throw e;
  } finally { clearTimeout(idle); j.abort = null; }
}

module.exports = { held, engineSpec, plan, search, discover, choices, card, modelsOf, start, cancel, forget, retry, list, rootFor, whenDone: fn => { onDone = fn; } };
