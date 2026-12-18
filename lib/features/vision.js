// Vision projectors: which of the library's projector files (mmproj) belongs to a chat model, so its start sheet can fill
// in the engine's projector option by itself. Pairs are found by where the files are and what they are called, never
// across model families.
//   GET  /api/vision?model=<id>    { pick, others, offered }   pick = { id, file, name, why, sure } or null
//   GET  /api/vision               every GGUF chat model with its pick (for checking the pairs)
//   POST /api/vision/off           { model, off }  remembers that the user turned the projector off for one model
// The "turned off" list lives in config.vision.off.
'use strict';
const path = require('path');

const PRECISION = /^(f16|bf16|f32|fp16|fp32|q8_0|q8|q6_k|q5_k|q4_k|q4_0|q4_1|q5_0|q5_1|q[2-8](_[a-z0-9]+)*|iq\d\w*|ud|mxfp4|nvfp4|fp8|int8|int4)$/;
const NOISE = new Set(['mmproj', 'model', 'gguf', 'projector', 'vision', 'clip', 'proj', 'mm']);
const norm = s => String(s || '').toLowerCase().replace(/[\s_]+/g, '-');
const tokens = s => norm(s).split('-').filter(Boolean);
// what is left of a name without quantisation, precision and file-type words: "Qwen3.8-27B-UD-Q4_K_M" -> "qwen3.8-27b"
const stem = s => tokens(String(s || '').replace(/\.gguf$/i, '').replace(/[_-](\d{5})-of-\d{5}$/i, '')).filter(t => !PRECISION.test(t) && !NOISE.has(t)).join('-');
// the family a name belongs to: the first word with a version number ("qwen3.8", "gemma4", "inkling2")
function family(s) {
  const t = tokens(s).filter(x => !PRECISION.test(x) && !NOISE.has(x));
  for (let i = 0; i < t.length; i++) {
    if (/^[a-z]+\d[\d.]*$/.test(t[i])) return t[i];
    if (/^[a-z]{3,}$/.test(t[i]) && /^\d[\d.]*$/.test(t[i + 1] || '')) return t[i] + t[i + 1];
  }
  return null;
}
const sizeOf = s => { const m = norm(s).match(/(?:^|-)(\d+(?:\.\d+)?)b(?:-|$)/); return m ? m[1] : null; };
const precisionRank = p => { const n = norm(p.name); return /(^|-)(f16|bf16|fp16)$/.test(n) ? 0 : /(^|-)q8/.test(n) ? 1 : /(^|-)(f32|fp32)$/.test(n) ? 3 : 2; };
const dirKey = f => norm(path.dirname(String(f || '')).replace(/\\/g, '/'));
const repoName = r => String(r || '').split(':')[0].split('/').pop().replace(/-gguf$/i, '');

module.exports = ctx => {
  const cfg = () => { const c = ctx.config.vision && typeof ctx.config.vision === 'object' ? ctx.config.vision : (ctx.config.vision = {}); if (!Array.isArray(c.off)) c.off = []; return c; };

  // The words that say which model a file is: its own name, its general.name, its repo, its folder.
  const identity = x => [x.meta && x.meta.title, x.name, repoName(x.repo), path.basename(path.dirname(String(x.file || '')))].filter(Boolean);

  // Two files that each name a family or a size must name the same ones.
  function sameFamily(model, proj) {
    const fm = identity(model).map(family).filter(Boolean), fp = identity(proj).map(family).filter(Boolean);
    const famM = fm[0] || null, famP = fp[0] || null;
    if (famM && famP && !fm.includes(famP) && !fp.includes(famM)) return false;
    const sm = identity(model).map(sizeOf).find(Boolean), sp = identity(proj).map(sizeOf).find(Boolean);
    if (sm && sp && sm !== sp) return false;
    return true;
  }

  // How sure a projector is for a model: 0 = beside it, 1 = same download, 2 = same name, 3 = a guess from the family. null = not it.
  function tier(model, p) {
    if (!sameFamily(model, p)) return null;
    const md = new Set([model.file, ...(model.alsoAt || [])].map(dirKey)); const pd = [p.file, ...(p.alsoAt || [])].map(dirKey);
    const ms = stem(model.name), ps = stem(p.name);
    if (pd.some(d => md.has(d))) {
      // a shared folder that holds many models: the projector must not name another model
      if (ps && ms && !ms.includes(ps) && !ps.includes(ms)) return null;
      return { rank: 0, why: 'found beside the model', sure: true };
    }
    if (model.repo && p.repo && model.repo === p.repo) return { rank: 1, why: 'from the same download', sure: true };
    if (ps && ms && ps.length >= 4 && (ms.includes(ps) || ps.includes(ms))) return { rank: 2, why: 'named for this model', sure: true };
    const folder = stem(path.basename(path.dirname(String(p.file || ''))));
    if (folder && ms && folder === ms) return { rank: 2, why: 'in a folder named for this model', sure: true };
    const tm = norm(model.meta && model.meta.title), tp = norm(p.meta && p.meta.title);
    if (tm && tp && tm === tp && tm.length >= 6) return { rank: 2, why: 'made for this model', sure: true };
    // only the family matches: the base model's projector often works for its fine-tunes, but that is a guess
    const base = stem(repoName(p.repo)) || stem(p.meta && p.meta.title);
    if (base && ms && base.length >= 4 && ms.includes(base) && family(base)) return { rank: 3, why: `made for ${(p.meta && p.meta.title) || repoName(p.repo)}`, sure: false };
    return null;
  }

  function match(model) {
    if (!model || model.format !== 'gguf' || model.category !== 'chat') return { pick: null, others: [] };
    const list = ctx.lib().models.filter(p => p.category === 'projector' && p.format === 'gguf' && p.file)
      .map(p => ({ p, t: tier(model, p) })).filter(x => x.t)
      .sort((a, b) => a.t.rank - b.t.rank || precisionRank(a.p) - precisionRank(b.p) || (a.p.size || 0) - (b.p.size || 0));
    // the same file can be linked from several folders: the one beside the model reads best
    const md = new Set([model.file, ...(model.alsoAt || [])].map(dirKey));
    const near = p => [p.file, ...(p.alsoAt || [])].find(f => md.has(dirKey(f))) || p.file;
    const view = x => ({ id: x.p.id, file: near(x.p), name: x.p.name, why: x.t.why, sure: x.t.sure, size: x.p.size || 0 });
    return { pick: list[0] ? view(list[0]) : null, others: list.slice(1).map(view) };
  }

  return {
    match,
    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'vision') return;
      if (M === 'GET' && !p[1]) {
        const id = url.searchParams.get('model');
        if (id) {
          const model = ctx.lib().models.find(x => x.id === id);
          if (!model) { ctx.fail(res, 404, 'That model is no longer in the library.'); return true; }
          ctx.send(res, 200, { ...match(model), off: cfg().off.includes(id) }); return true;
        }
        const out = ctx.lib().models.filter(m => m.format === 'gguf' && m.category === 'chat').map(m => { const r = match(m); return { model: m.name, id: m.id, pick: r.pick && r.pick.file, why: r.pick && r.pick.why, sure: r.pick ? r.pick.sure : null, others: r.others.map(o => o.file) }; });
        ctx.send(res, 200, { models: out }); return true;
      }
      if (M === 'POST' && p[1] === 'off') {
        const id = String(body.model || ''); if (!ctx.lib().models.some(x => x.id === id)) { ctx.fail(res, 404, 'That model is no longer in the library.'); return true; }
        const c = cfg(); c.off = c.off.filter(x => x !== id); if (body.off) c.off.push(id);
        ctx.saveConfig(); ctx.send(res, 200, { off: !!body.off }); return true;
      }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
  };
};
