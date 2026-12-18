'use strict';
// Storage: what takes the space. The library per model folder with the drive's free space, the space by format, every
// model by size with when it was last started, the same model kept in several forms, and Switchboard's own files
// (engine logs, the options cache, unfinished downloads). Deleting a model goes through the core's own delete route.
const fs = require('fs');
const path = require('path');

const DAY = 864e5;

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'disk');
  const USAGE = path.join(DIR, 'usage.json');
  const LOGS = path.join(ctx.DATA, 'logs');
  const OPTIONS = path.join(ctx.DATA, 'options');

  // ---- when each model was last started: { since, models: { id: { last, count, name } } } ----
  let usage = { since: Date.now(), models: {} };
  try { const u = JSON.parse(fs.readFileSync(USAGE, 'utf8')); if (u && typeof u === 'object' && u.models) usage = { since: +u.since || Date.now(), models: u.models }; } catch { /* tracking begins now */ }
  const saveUsage = () => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(`${USAGE}.tmp`, JSON.stringify(usage)); fs.renameSync(`${USAGE}.tmp`, USAGE); } catch (e) { console.error('Storage: usage not saved:', e.message); } };
  if (!fs.existsSync(USAGE)) saveUsage();
  const seen = new Set();                                   // instance ids already counted
  function record(inst) {
    if (!inst || !inst.model || seen.has(inst.id)) return;
    seen.add(inst.id);
    const at = +inst.startedAt || Date.now(); const was = usage.models[inst.model] || { count: 0, last: 0 };
    usage.models[inst.model] = { last: Math.max(was.last || 0, at), count: (was.count || 0) + 1, name: inst.modelName || was.name };
    saveUsage();
  }
  // The core tells features about a start from the Start button and from other features; a start of a model an app like
  // Ollama keeps does not reach "started", so the list of instances is also looked at every few seconds.
  let timer = null;
  const sweep = () => { try { for (const i of ctx.runner.list()) if (!seen.has(i.id) && (Date.now() - i.startedAt < 60000 || i.status === 'starting' || i.status === 'ready')) record(i); } catch { /* next time */ } };

  // ---- sizes ----
  function sizeOf(p, depth = 0) {
    let st; try { st = fs.lstatSync(p); } catch { return { bytes: 0, files: 0 }; }
    if (st.isSymbolicLink()) return { bytes: 0, files: 0 };
    if (!st.isDirectory()) return { bytes: st.size, files: 1 };
    let bytes = 0, files = 0; if (depth > 12) return { bytes, files };
    let names = []; try { names = fs.readdirSync(p); } catch { /* unreadable */ }
    for (const n of names) { const s = sizeOf(path.join(p, n), depth + 1); bytes += s.bytes; files += s.files; }
    return { bytes, files };
  }
  function drive(p) {
    // the folder itself, or the nearest one above it that exists
    let at = path.resolve(p);
    for (let i = 0; i < 40 && !fs.existsSync(at); i++) { const up = path.dirname(at); if (up === at) break; at = up; }
    try { const s = fs.statfsSync(at); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize, name: ctx.platform.WIN ? path.parse(at).root.replace(/\\$/, '') : path.parse(at).root }; }
    catch { return null; }
  }
  const liveLogs = () => new Set(ctx.runner.list().filter(i => i.status === 'starting' || i.status === 'ready').map(i => ctx.platform.pathKey(path.resolve(i.log || ''))));
  function oldLogs() {
    const live = liveLogs(); const out = [];
    let names = []; try { names = fs.readdirSync(LOGS); } catch { return out; }
    for (const n of names) {
      const p = path.join(LOGS, n); let st; try { st = fs.statSync(p); } catch { continue; }
      if (!st.isFile() || live.has(ctx.platform.pathKey(p)) || Date.now() - st.mtimeMs < 7 * DAY) continue;
      out.push({ path: p, bytes: st.size, at: st.mtimeMs });
    }
    return out;
  }
  // unfinished downloads: *.part under <model folder>/switchboard, untouched for a week and not being downloaded now
  function leftovers() {
    const active = new Set(); try { for (const d of ctx.hub.list()) if (d.status === 'queued' || d.status === 'downloading') active.add(ctx.platform.pathKey(path.resolve(d.dest || ''))); } catch { /* no downloads */ }
    const out = [];
    const walk = (d, depth) => {
      let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (depth < 10) walk(p, depth + 1); continue; }
        if (!/\.part$/i.test(e.name)) continue;
        let st; try { st = fs.statSync(p); } catch { continue; }
        if (Date.now() - st.mtimeMs < 7 * DAY) continue;
        if ([...active].some(a => ctx.platform.pathKey(p).startsWith(a))) continue;
        out.push({ path: p, bytes: st.size, at: st.mtimeMs });
      }
    };
    for (const r of ctx.config.roots || []) walk(path.join(r, 'switchboard'), 0);
    return out;
  }

  // ---- the same model in several forms ----
  const QUANT = /(^|[-_.\s])(?:ud-)?(?:i?q\d(?:_[a-z0-9]+)*|bf16|f16|f32|fp8|fp16|fp4|nvfp4|mxfp4|int[48]|w[48]a\d+|awq|gptq|exl[23]|[2-8]bit|[2-8]bpw|q\df\d+(?:_\d)?)(?=$|[-_.\s])/gi;
  const JUNK = new Set(['gguf', 'ggml', 'basalt', 'mlc', 'mlx', 'awq', 'gptq', 'ud', 'imatrix', 'imat', 'i1', 'bnb', 'hf', 'mx8', 'q8', 'onnx', 'openvino', 'ov', 'safetensors', 'model', 'dynamic', 'unsloth', 'quantized', 'quant']);
  function stem(s) {
    let x = String(s || '').toLowerCase().replace(/:latest$/, '').replace(/[:/]/g, '-');
    for (let i = 0; i < 3; i++) x = x.replace(QUANT, '$1');
    const t = x.split(/[-_\s]+/).filter(w => w && !JUNK.has(w));
    return t.join('-');
  }
  function groupsOf(models) {
    const pool = models.filter(m => m.file && m.category !== 'projector' && m.size > 0);
    const parent = new Map(pool.map(m => [m.id, m.id]));
    const find = id => { while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); } return id; };
    const join = (a, b) => { const x = find(a), y = find(b); if (x !== y) parent.set(x, y); };
    const why = new Map();                                   // root id -> reasons
    const by = (keyOf, reason) => { const k = new Map(); for (const m of pool) { const key = keyOf(m); if (!key) continue; if (k.has(key)) { join(m.id, k.get(key)); why.set(`${m.id}|${k.get(key)}`, reason); } else k.set(key, m.id); } };
    by(m => { const s = stem(m.name); return s.length >= 3 ? s : null; }, 'name');
    by(m => { if (!m.repo || m.service) return null; const base = stem(m.repo.split('/').pop()); return base.length >= 3 && base === stem(m.name) ? base : null; }, 'name');
    by(m => (m.size >= 100e6 ? `${m.size}` : null), 'size');
    const out = new Map();
    for (const m of pool) { const r = find(m.id); if (!out.has(r)) out.set(r, []); out.get(r).push(m); }
    return [...out.values()].filter(g => g.length > 1).map(g => {
      const sameSize = g.every(m => m.size === g[0].size);
      const pairs = [...why.entries()].filter(([k]) => g.some(m => k.startsWith(`${m.id}|`)));
      const pick = g.filter(m => m.source !== 'Ollama').sort((a, b) => a.name.length - b.name.length)[0] || g[0];
      const label = pick.name.replace(QUANT, '').replace(/[-_.\s]+$/, '') || pick.name;
      return { label, sameSize, bySize: pairs.some(([, r]) => r === 'size'), ids: g.sort((a, b) => b.size - a.size).map(m => m.id), bytes: g.reduce((a, m) => a + m.size, 0) };
    }).sort((a, b) => b.bytes - a.bytes);
  }

  // when a model was last started: what Switchboard tracked, else the last settings it remembered for it on any engine
  function lastUsed(m) {
    const u = usage.models[m.id];
    let remembered = 0; for (const [k, v] of Object.entries(ctx.config.launches || {})) if (k.endsWith(`::${m.id}`) && v && +v.at > remembered) remembered = +v.at;
    const live = ctx.runner.list().some(i => i.model === m.id && (i.status === 'starting' || i.status === 'ready'));
    return { last: Math.max(u ? u.last : 0, remembered) || null, count: u ? u.count : 0, live };
  }

  let toolsCache = null;                                     // the conversion tools' folder size, read at most every 10 minutes
  function convertTools() {
    const f = ctx.features().find(x => x.name === 'convert');
    const dir = f && f.toolsDir ? f.toolsDir() : null;
    if (!dir || !fs.existsSync(dir)) return null;
    if (!toolsCache || toolsCache.dir !== dir || Date.now() - toolsCache.at > 600000) toolsCache = { dir, at: Date.now(), ...sizeOf(dir) };
    return { path: dir, bytes: toolsCache.bytes, files: toolsCache.files };
  }

  function report() {
    const lib = ctx.lib();
    const files = lib.models.filter(m => m.file);
    const roots = (ctx.config.roots || []).map(r => {
      const ms = files.filter(m => m.root === r);
      return { path: r, missing: (lib.missing || []).includes(r), models: ms.length, bytes: ms.reduce((a, m) => a + m.size, 0), drive: drive(r) };
    });
    const formats = {};
    for (const m of files) { const f = formats[m.format] || (formats[m.format] = { format: m.format, bytes: 0, models: 0 }); f.bytes += m.size; f.models++; }
    const models = files.map(m => ({ id: m.id, name: m.name, format: m.format, quant: m.quant, size: m.size, category: m.category, repo: m.repo, source: m.source, root: m.root, file: m.file, ...lastUsed(m) }))
      .sort((a, b) => b.size - a.size);
    const logs = sizeOf(LOGS), old = oldLogs();
    const left = leftovers();
    return {
      since: usage.since, roots, formats: Object.values(formats).sort((a, b) => b.bytes - a.bytes), models, groups: groupsOf(files),
      own: {
        logs: { path: LOGS, bytes: logs.bytes, files: logs.files, old: { count: old.length, bytes: old.reduce((a, f) => a + f.bytes, 0) } },
        options: { path: OPTIONS, ...sizeOf(OPTIONS) },
        leftovers: { count: left.length, bytes: left.reduce((a, f) => a + f.bytes, 0), files: left.map(f => ({ path: f.path, bytes: f.bytes, at: f.at })) },
        tools: convertTools(),
      },
    };
  }

  const removeAll = list => { const done = []; const failed = []; for (const f of list) { try { fs.rmSync(f.path, { force: true }); done.push(f); } catch (e) { failed.push({ path: f.path, error: e.code || e.message }); } } return { done, failed, freed: done.reduce((a, f) => a + f.bytes, 0) }; };

  return {
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'disk') return false;
      if (M === 'GET' && !p[1]) { ctx.send(res, 200, report()); return true; }
      // Clear old logs / delete download leftovers: without "confirm" it lists what would go; with it, it deletes that.
      if (M === 'POST' && p[1] === 'logs' && p[2] === 'clear') {
        const list = oldLogs();
        if (!body.confirm) { ctx.send(res, 200, { count: list.length, bytes: list.reduce((a, f) => a + f.bytes, 0) }); return true; }
        const r = removeAll(list); ctx.send(res, 200, { cleared: r.done.length, freed: r.freed, failed: r.failed }); return true;
      }
      if (M === 'POST' && p[1] === 'leftovers' && p[2] === 'delete') {
        const list = leftovers();
        const want = Array.isArray(body.paths) ? new Set(body.paths.map(x => ctx.platform.pathKey(path.resolve(String(x))))) : null;
        const pick = want ? list.filter(f => want.has(ctx.platform.pathKey(path.resolve(f.path)))) : list;
        if (!body.confirm) { ctx.send(res, 200, { files: pick, bytes: pick.reduce((a, f) => a + f.bytes, 0) }); return true; }
        const r = removeAll(pick); ctx.send(res, 200, { deleted: r.done.length, freed: r.freed, failed: r.failed }); return true;
      }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
    started: inst => record(inst),
    ready: async () => { sweep(); timer = setInterval(sweep, 30000); timer.unref(); },   // every 30 s: a start is still seen (sweep looks back 60 s)
    quit: async () => { clearInterval(timer); },
    status: () => ({ since: usage.since }),
    stem, groupsOf, leftovers, oldLogs,                        // for tests and other features (clean up)
  };
};
