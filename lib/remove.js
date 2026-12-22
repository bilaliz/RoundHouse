'use strict';
// Permanently deleting one model. The plan is worked out first and shown to the user; the same plan is worked out
// again when they confirm, and only then are files removed. Nothing outside the model folders is ever touched, and
// nothing another model in the library still needs.
const fs = require('fs');
const path = require('path');
const platform = require('./platform');

const key = p => platform.pathKey(path.resolve(p));
const within = (dir, p) => { const d = key(dir), x = key(p); return x === d || x.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };
const lstat = p => { try { return fs.lstatSync(p); } catch { return null; } };
const real = p => { try { return fs.realpathSync(p); } catch { return null; } };

// every file and link under a path (links are not followed)
function walk(p, out = []) {
  const s = lstat(p); if (!s) return out;
  if (s.isDirectory()) { let names = []; try { names = fs.readdirSync(p); } catch { /* unreadable */ } for (const n of names) walk(path.join(p, n), out); }
  else out.push({ path: p, link: s.isSymbolicLink() });
  return out;
}
// where a link leads, hop by hop, down to the stored file itself
function chain(p) {
  const out = [];
  for (let i = 0; i < 12; i++) { const s = lstat(p); if (!s || !s.isSymbolicLink()) break; try { p = path.resolve(path.dirname(p), fs.readlinkSync(p)); } catch { break; } out.push(p); }
  return out;
}
// the space a path gives back; a file with several names (hard links) is counted once, through "seen"
function bytesOf(p, seen) {
  let n = 0;
  for (const f of walk(p)) { if (f.link) continue; try { const s = fs.statSync(f.path, { bigint: true }); const id = s.nlink > 1n ? `${s.dev}:${s.ino}` : null; if (id && seen.has(id)) continue; if (id) seen.add(id); n += Number(s.size); } catch { /* gone */ } }
  return n;
}

// the other pieces of a split GGUF
function pieces(file) {
  const m = path.basename(file).match(/^(.*)-00001-of-(\d{5})\.gguf$/i); if (!m) return [];
  const out = []; for (let i = 2; i <= +m[2]; i++) out.push(path.join(path.dirname(file), `${m[1]}-${String(i).padStart(5, '0')}-of-${m[2]}.gguf`));
  return out.filter(p => lstat(p));
}
const hfRepoDir = file => { const m = String(file).match(/^(.*[\\/]models--[^\\/]+)[\\/]snapshots[\\/]/); return m ? m[1] : null; };

// { blocked } when it cannot be deleted from here, else { targets: [{ path, bytes }], bytes, ollama?, notes }
function plan(model, models, roots, running) {
  if (!model) return { blocked: 'That model is no longer in the library.' };
  if (running) return { blocked: 'This model is running. Stop it first.' };
  if (!model.file) return { blocked: `This model is kept by ${model.source}, not in your model folders. Delete it in ${model.source}.` };
  if (model.keptIn) return { blocked: `This file is in a ComfyUI models folder (${model.keptIn}), where ComfyUI may use it too, so RoundHouse does not delete it. Delete it there.` };
  const others = models.filter(o => o.id !== model.id && o.file);
  const notes = [];
  const own = [model.file, ...pieces(model.file)];
  let paths, ollama = null;
  const repo = hfRepoDir(model.file);
  if (model.source === 'Ollama' && model.tag) {
    ollama = model.tag; paths = [...model.alsoAt];
    notes.push('Ollama removes it from its own store, and keeps any file another Ollama model still uses.');
  } else {
    // this model's own names, and the stored files those names lead to when they are links
    const names = [...own, ...model.alsoAt];
    const mine = names.flatMap(p => walk(p)); const mineKeys = new Set(mine.map(f => key(f.path)));
    const whole = repo && !others.some(o => within(repo, o.file));           // a Hugging Face download nothing else in the library uses
    const kept = new Set();
    if (repo && !whole) for (const f of walk(path.join(repo, 'snapshots'))) if (!mineKeys.has(key(f.path))) for (const hop of chain(f.path)) kept.add(key(hop));
    const stored = mine.flatMap(f => chain(f.path)).filter(h => !kept.has(key(h)));
    for (const h of stored) if (!roots.some(r => within(r, h))) notes.push(`Its data is at ${h}, outside your model folders, and is left there.`);
    const inRoots = stored.filter(h => roots.some(r => within(r, h)));
    paths = whole ? [repo, ...[...inRoots, ...names].filter(p => !within(repo, p))] : [...inRoots, ...names];
    if (repo && !whole) notes.push('Other models from the same download stay.');
  }

  const seen = new Set(), counted = new Set(); const targets = [];
  for (const p of paths) {
    const k = key(p); if (seen.has(k) || !lstat(p)) continue; seen.add(k);
    const root = roots.find(r => within(r, p) && key(r) !== k);
    if (!root) return { blocked: `"${p}" is not inside one of your model folders, so RoundHouse will not delete it.` };
    const clash = others.find(o => [o.file, o.real, ...(o.alsoAt || [])].filter(Boolean).some(x => within(p, x)));
    if (clash) return { blocked: `"${clash.name}" uses files in the same place (${p}). Delete this model by hand, or delete that one first.` };
    targets.push({ path: p, bytes: bytesOf(p, counted) });
  }
  if (!targets.length && !ollama) return { blocked: 'Its files are already gone. Scan the library again in Settings.' };
  const bytes = ollama ? model.size : targets.reduce((a, t) => a + t.bytes, 0);
  return { targets, bytes, ollama, notes };
}

// Removes what the plan lists, the large stored files first so a file that is in use stops it before anything is half done.
function run(p) {
  const done = [];
  for (const t of [...p.targets].sort((a, b) => b.bytes - a.bytes)) {
    try { fs.rmSync(t.path, { recursive: true, maxRetries: 0 }); done.push(t.path); }
    catch (e) {
      const busy = /EBUSY|EPERM|EACCES/.test(e.code || '');
      const err = new Error(`${busy ? 'A file is in use by another program, or cannot be changed' : 'A file could not be deleted'}: ${t.path}${done.length ? `. Already deleted: ${done.join(', ')}` : '. Nothing was deleted.'}`);
      err.done = done; throw err;
    }
  }
  return done;
}

module.exports = { plan, run };
