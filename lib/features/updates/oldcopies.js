// Old engine versions: what happens to the copy an update replaces. settings().oldVersions is 'all' (keep every old
// copy), 'one' (keep the copy just replaced, so "Use previous version" still works; the default) or 'none' (remove that
// one too, but only once the new copy has started a model here).
//
// Only a copy RoundHouse made itself is ever removed by itself: when an update unpacks a copy into a folder it creates, it
// writes a marker file there (MARKER). A copy without one (everything from before this, and anything the user installed)
// is only listed on the Clean up page, unticked, for the user to remove. A marked folder is removed only when it is in
// the engine's history, is not the copy in use, holds no other engine's program, no model folder and no copy that is
// kept, is not a drive root or one of RoundHouse's or the user's own folders, and nothing runs from it. Removal is the
// Clean up feature's: the folder is renamed first, which Windows refuses while a file in it is open, then deleted.
'use strict';
const fs = require('fs');
const path = require('path');
const { VERSION } = require('../../version');

const MARKER = '.roundhouse-copy.json';
const KIND = 'roundhouse-engine-copy';
const CHOICES = ['all', 'one', 'none'];
const UP = 4;                                   // how far above a program its copy's folder may be (vllm: <v>\venv\Scripts\vllm.exe)

module.exports = ({ ctx, platform, settings, runtimeDir, remover, proof, jobActive = () => false, nameOf = id => id, verOf = (id, v) => v }) => {
  const key = p => platform.pathKey(path.resolve(p));
  const within = (dir, p) => { const d = key(dir), x = key(p); return x === d || x.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };
  const abs = p => { const x = p ? platform.expand(String(p)) : ''; return x && path.isAbsolute(x) ? path.resolve(x) : null; };
  const isDir = p => { try { const s = fs.lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } };
  const choice = () => (CHOICES.includes(settings().oldVersions) ? settings().oldVersions : 'one');
  const history = () => (settings().history = settings().history || {});
  const pending = () => (Array.isArray(settings().oldPending) ? settings().oldPending : (settings().oldPending = []));
  const save = () => { try { ctx.saveConfig(); } catch { /* next time */ } };

  // ---- the marker ----
  function mark(dir, engine, version, folder = path.basename(dir)) {
    try { fs.writeFileSync(path.join(dir, MARKER), `${JSON.stringify({ kind: KIND, engine, version: version || null, folder, installedAt: new Date().toISOString(), roundhouse: VERSION }, null, 1)}\n`); return true; }
    catch { return false; }                  // a copy without its marker is only never removed by itself
  }
  function readMarker(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8')); } catch { return null; } }
  // The folder of the copy a program belongs to: the nearest folder above it with a marker. Gives { dir, mine } where
  // mine says the marker is a valid one of this engine for this very folder (one copied elsewhere names another folder).
  function copyOf(id, exe) {
    const p = abs(exe); if (!p) return null;
    const rt = runtimeDir();
    let d = path.dirname(p);
    for (let i = 0; i < UP; i++) {
      if (key(d) === key(rt) || path.dirname(d) === d) return null;
      if (fs.existsSync(path.join(d, MARKER))) {
        const m = readMarker(d);
        const mine = !!(m && m.kind === KIND && m.engine === id && typeof m.folder === 'string' && platform.pathKey(m.folder) === platform.pathKey(path.basename(d)));
        return { dir: d, mine, version: m && m.version };
      }
      d = path.dirname(d);
    }
    return null;
  }

  // ---- what may never be removed ----
  // every program an engine uses now (resolved, or chosen on the Engines page), across all engines
  function programsInUse() {
    const out = [];
    for (const m of ctx.engines.load()) {
      if (m.broken) continue;
      const own = ((ctx.config.engines || {})[m.id]) || {};
      const configured = abs(own.exe); if (configured) out.push({ engine: m.id, exe: configured });
      let r = null; try { r = abs(ctx.engines.resolveExe(m, own)); } catch { /* not installed */ }
      if (r) out.push({ engine: m.id, exe: r });
    }
    for (const [id, e] of Object.entries(ctx.config.engines || {})) { const x = abs(e && e.exe); if (x) out.push({ engine: id, exe: x }); }
    return out;
  }
  const currentOf = id => { const all = programsInUse().filter(x => x.engine === id); return all.length ? all[all.length - 1].exe : null; };
  // why a folder may not be removed at all, or null. keep: programs that must stay (in use, kept copies).
  function unsafe(dir, keep) {
    if (!dir || !path.isAbsolute(dir)) return 'not a full path';
    const d = path.resolve(dir);
    const parts = path.relative(path.parse(d).root, d).split(path.sep).filter(Boolean);
    if (parts.length < 2) return 'too near the top of the drive';
    if (!isDir(d)) return 'not a folder';
    const rt = runtimeDir();
    if (within(d, rt)) return 'holds the folder engines are installed in';
    if (key(path.dirname(d)) === key(rt)) return 'holds every version of an engine';
    const home = require('os').homedir();
    for (const own of [ctx.DATA, ctx.ROOT, home]) if (own && (within(d, own) || within(own, d) && key(own) !== key(home))) return "is one of RoundHouse's own folders or holds your home folder";
    if (['downloads', 'desktop', 'documents'].some(n => key(d) === key(path.join(home, n)))) return 'is a general folder';
    for (const r of ctx.config.roots || []) { const x = abs(r); if (x && (within(d, x) || within(x, d))) return 'holds a model folder or is inside one'; }
    for (const k of keep) if (within(d, k.exe)) return k.engine ? `holds ${k.why || 'a program in use'}` : 'holds a copy that is kept';
    // the copy in use may run on a Python that lives in the old one (a venv made from it)
    for (const k of keep) {
      if (!k.current) continue;
      for (let up = path.dirname(k.exe), i = 0; i < UP; i++, up = path.dirname(up)) {
        let cfg = ''; try { cfg = fs.readFileSync(path.join(up, 'pyvenv.cfg'), 'utf8'); } catch { continue; }
        for (const m of cfg.matchAll(/^(home|executable|base-executable)\s*=\s*(.+)$/gm)) if (path.isAbsolute(m[2].trim()) && within(d, m[2].trim())) return 'holds the Python the copy in use runs on';
      }
    }
    return null;
  }
  // whether anything RoundHouse runs is using a folder now (or might be: an instance from before a restart that does
  // not say which copy it runs)
  // inJob: asked by the update job itself, which counts as busy for everyone else
  function running(id, dir, inJob) {
    for (const i of ctx.runner.list()) {
      if (i.status !== 'starting' && i.status !== 'ready') continue;
      if (i.engine === id && !i.engineExe) return true;
      const paths = [i.engineExe, i.exe, ...(Array.isArray(i.args) ? i.args : [])].map(String).filter(x => path.isAbsolute(x));
      if (paths.some(x => within(dir, x))) return true;
    }
    return !inJob && jobActive(id);
  }

  // ---- found missing: a copy that is gone leaves the history ----
  function prune(id) {
    const h = history()[id]; if (!Array.isArray(h) || !h.length) return false;
    // a drive that is not there right now (unplugged, not mounted) says nothing about the copy
    const gone = e => { const x = abs(e.exe); return !!x && fs.existsSync(path.parse(x).root) && !fs.existsSync(x); };
    const left = h.filter(e => !gone(e));
    if (left.length === h.length) return false;
    history()[id] = left; save(); return true;
  }
  function forget(id, dir) {
    const h = history()[id] || [];
    history()[id] = h.filter(e => { const x = abs(e.exe); return !x || !within(dir, x); });
    settings().oldPending = pending().filter(p => !(p.engine === id && key(p.dir) === key(dir)));
    save();
  }

  // ---- what the current choice removes for one engine ----
  // Each history entry whose copy holds a valid marker: under 'one' all but the first (the copy just replaced), under
  // 'none' the first too, once the copy in use has become ready here since the switch (needsProof).
  function candidates(id, ch = choice()) {
    if (ch === 'all') return [];
    const h = history()[id] || []; const out = [];
    h.forEach((e, i) => {
      if (i === 0 && ch === 'one') return;
      const c = copyOf(id, e.exe); if (!c || !c.mine) return;
      if (out.some(o => key(o.dir) === key(c.dir))) return;
      out.push({ engine: id, exe: e.exe, dir: c.dir, version: e.version || c.version || null, at: e.at || 0, needsProof: i === 0 });
    });
    return out;
  }
  function keepList(id, removing) {
    const keep = programsInUse().map(x => ({ ...x, current: x.engine === id, why: x.engine === id ? 'the copy in use' : `${nameOf(x.engine)}'s program` }));
    for (const [eid, h] of Object.entries(history())) for (const e of h || []) {
      const x = abs(e.exe); if (!x || removing.some(r => within(r.dir, x) && r.engine === eid)) continue;
      keep.push({ exe: x, engine: null });
    }
    return keep;
  }
  const proven = (id, since) => { const cur = currentOf(id); return !!(cur && proof && proof.copyReady(id, cur) >= since); };
  function sizeOf(p, depth = 0) {
    let st; try { st = fs.lstatSync(p); } catch { return 0; }
    if (st.isSymbolicLink()) return 0;
    if (!st.isDirectory()) return st.size;
    if (depth > 16) return 0;
    let n = 0; let names = []; try { names = fs.readdirSync(p); } catch { /* unreadable */ }
    for (const x of names) n += sizeOf(path.join(p, x), depth + 1);
    return n;
  }
  function addPending(c, waiting) {
    const list = pending().filter(p => !(p.engine === c.engine && key(p.dir) === key(c.dir)));
    list.push({ engine: c.engine, dir: c.dir, exe: c.exe, version: c.version, waiting: !!waiting, at: Date.now() });
    settings().oldPending = list.slice(-50);
  }
  // Tries to remove one copy. Gives { removed, bytes } | { waiting } | { busy } | { refused: why }.
  function removeOne(c, all, inJob) {
    if (c.needsProof && !proven(c.engine, c.at)) { addPending(c, true); return { waiting: true }; }
    const why = unsafe(c.dir, keepList(c.engine, all));
    if (why) { settings().oldPending = pending().filter(p => key(p.dir) !== key(c.dir)); return { refused: why }; }
    if (running(c.engine, c.dir, inJob)) { addPending(c, false); return { busy: true }; }
    const bytes = sizeOf(c.dir);
    const r = remover(c.dir, bytes);
    if (!r || !r.ok) { addPending(c, false); return { busy: true }; }
    forget(c.engine, c.dir);
    return { removed: true, bytes };
  }
  function run(list, inJob = false) {
    const out = { removed: [], waiting: [], busy: [], refused: [], freed: 0 };
    // a copy still waiting for proof is kept, so it guards its folder like any kept copy
    const going = list.filter(c => !c.needsProof || proven(c.engine, c.at));
    for (const c of list) {
      const r = removeOne(c, going, inJob);
      const item = { engine: c.engine, name: nameOf(c.engine), version: c.version ? verOf(c.engine, c.version) : null, dir: c.dir };
      if (r.removed) { out.removed.push({ ...item, bytes: r.bytes }); out.freed += r.bytes; }
      else if (r.waiting) out.waiting.push(item);
      else if (r.busy) out.busy.push(item);
      else out.refused.push({ ...item, why: r.refused });
    }
    save(); return out;
  }
  // after an update switched to a new copy, and for "Remove them now": the current choice, applied
  function apply(id, { inJob = false } = {}) { prune(id); return run(candidates(id), inJob); }
  function applyAll() {
    const all = { removed: [], waiting: [], busy: [], refused: [], freed: 0 };
    for (const id of Object.keys(history())) { if (jobActive(id)) continue; const r = apply(id); for (const k of Object.keys(all)) all[k] = k === 'freed' ? all.freed + r.freed : all[k].concat(r[k]); }
    return all;
  }
  // Later: the copies that were due but in use, or waiting for the new copy to run a model. Only what the current choice
  // still removes: a looser choice made since then keeps them. onlyWaiting: just those waiting for proof (checked often).
  function retry({ onlyWaiting = false } = {}) {
    const list = pending(); if (!list.length) return null;
    const due = [];
    for (const p of list) {
      if (onlyWaiting && !p.waiting) continue;
      if (jobActive(p.engine)) continue;
      prune(p.engine);
      const c = candidates(p.engine).find(x => key(x.dir) === key(p.dir));
      if (!c) { settings().oldPending = pending().filter(x => x !== p); continue; }
      due.push(c);
    }
    const r = run(due);
    return r.removed.length ? r : null;
  }
  // a choice changed: pending removals the new choice would not make are dropped (a stricter one adds none by itself)
  function setChoice(v) {
    if (!CHOICES.includes(v)) throw Object.assign(new Error('Choose all, one or none.'), { status: 400 });
    settings().oldVersions = v;
    settings().oldPending = pending().filter(p => candidates(p.engine, v).some(c => key(c.dir) === key(p.dir)));
    save();
  }

  // ---- copies RoundHouse did not mark: listed on the Clean up page for the user ----
  // Their folder is the one RoundHouse would have made: <runtime>\<engine>\<version>, a version folder with the program
  // in its bin (Basalt), or a folder named like a version. Anything else is not offered: it may be a folder of the user's.
  const VERSIONISH = /^[vb]?\d+(?:\.\d+)*(?:[-+.][\w.]+)?$/i;
  function folderOf(exe) {
    const x = abs(exe); if (!x) return null;
    const rt = runtimeDir();
    if (within(rt, x)) { const rel = path.relative(rt, x).split(path.sep); return rel.length >= 3 ? path.join(rt, rel[0], rel[1]) : null; }
    let d = path.dirname(x);
    if (/^(bin|scripts)$/i.test(path.basename(d)) && VERSIONISH.test(path.basename(path.dirname(d)))) return path.dirname(d);
    return VERSIONISH.test(path.basename(d)) ? d : null;
  }
  function older() {
    const out = []; const inUse = programsInUse();
    for (const id of Object.keys(history())) {
      prune(id);
      for (const e of history()[id] || []) {
        if (!abs(e.exe) || !fs.existsSync(abs(e.exe))) continue;
        if (copyOf(id, e.exe)) continue;                         // marked (this engine's or not): never listed here
        const dir = folderOf(e.exe); if (!dir || out.some(o => key(o.path) === key(dir))) continue;
        // a program that cannot say its version: its folder does
        if (unsafe(dir, inUse.map(p => ({ ...p, current: p.engine === id })))) continue;
        out.push({ path: dir, engine: id, name: nameOf(id), version: e.version ? verOf(id, e.version) : VERSIONISH.test(path.basename(dir)) ? path.basename(dir) : null, inUse: running(id, dir) });
      }
    }
    return out;
  }

  // ---- what the window shows ----
  let usageCache = null;
  function usage(fresh) {
    if (!fresh && usageCache && Date.now() - usageCache.at < 60000) return usageCache;
    let marked = 0, unmarked = 0, count = 0; const seen = new Set();
    for (const [id, h] of Object.entries(history())) for (const e of h || []) {
      if (!abs(e.exe) || !fs.existsSync(abs(e.exe))) continue;
      const c = copyOf(id, e.exe); const dir = c ? c.dir : folderOf(e.exe);
      if (!dir || seen.has(key(dir))) continue; seen.add(key(dir));
      const cur = currentOf(id); if (cur && within(dir, cur)) continue;
      const n = sizeOf(dir); count++;
      if (c && c.mine) marked += n; else unmarked += n;
    }
    usageCache = { at: Date.now(), marked, unmarked, count };
    return usageCache;
  }
  const size = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
  const list = xs => (xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  // one or two plain sentences for an update's result
  function say(r) {
    if (!r) return null;
    const bits = [];
    const v = x => (x.version ? ` (${x.version})` : '');
    if (r.removed.length === 1) bits.push(`The old copy${v(r.removed[0])} was removed: ${size(r.freed)} freed.`);
    else if (r.removed.length) bits.push(`${r.removed.length} old copies were removed: ${size(r.freed)} freed.`);
    if (r.waiting.length) bits.push(`The copy it replaced${v(r.waiting[0])} is kept until the new one has started a model.`);
    if (r.busy.length) bits.push(`${r.busy.length === 1 ? `An old copy${v(r.busy[0])} is` : `${r.busy.length} old copies are`} in use, so RoundHouse removes ${r.busy.length === 1 ? 'it' : 'them'} later.`);
    return bits.join(' ') || null;
  }
  // what an update's confirmation says will happen to the copy in use now
  function planSay(id, current) {
    const ch = choice(); if (!current || ch === 'all') return null;
    const c = copyOf(id, current);
    // what is in the history now is one step further back after the update: older than the copy that stays
    const older = (history()[id] || []).some(e => { const x = copyOf(id, e.exe); return x && x.mine; });
    const rest = older ? ' Older copies RoundHouse installed are removed.' : '';
    if (!c || !c.mine) return `Your current copy stays where it is: RoundHouse did not install it, so it never removes it.${rest}`;
    if (ch === 'one') return `Your current copy stays, so you can switch back.${rest}`;
    return `Your current copy is removed once the new one has started a model. Until then you can switch back.${rest}`;
  }

  return { MARKER, mark, readMarker, copyOf, choice, setChoice, candidates, apply, applyAll, retry, prune, forget, older, usage, say, planSay, unsafe, list,
    pending: () => pending().slice() };
};
