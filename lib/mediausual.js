// What a running model's picture or video settings are when nobody sets them (spec sections 31 and 34): what the engine
// itself answers, and what its plug-in says for the model (public/features/media-ask.js).
'use strict';
const H = require('./videos/http');
const A = require('../public/features/media-ask.js');

const last = s => String(s).split(/[\\/]/).filter(Boolean).pop() || '';
const namesOf = t => [t.modelName, t.alias, ...[t.model, t.serviceModel, t.driverModel, t.servedAs].filter(x => typeof x === 'string').map(last)];
const pick = (list, target) => A.pick(list, namesOf(target));
// The engine's answer (JSON) by a plug-in's paths: { size, seconds, fps, steps, guidance }, only sound numbers.
function read(json, paths) {
  const out = {}; if (!paths) return out;
  const num = (k, whole = true) => { const v = paths[k] ? H.get(json, paths[k]) : null; return typeof v === 'number' && Number.isFinite(v) && (whole ? Number.isInteger(v) && v > 0 : v >= 0) ? v : null; };
  const size = paths.size ? H.get(json, paths.size) : null; const w = num('width'), h = num('height');
  if (typeof size === 'string' && /^\d{2,5}x\d{2,5}$/.test(size)) out.size = size; else if (w && h) out.size = `${w}x${h}`;
  for (const k of ['seconds', 'fps', 'steps', 'guidance']) { const v = num(k, k !== 'guidance'); if (v != null) out[k] = Math.round(v * 1000) / 1000; }
  return out;
}
// A picture engine's settings: { usual, words, offers }. An engine that does not answer leaves its plug-in's word.
async function pictures(target, block) {
  const p = pick(block && block.usual, target); if (!block || !block.ask) return p;
  try {
    const [method, path] = block.ask.http.split(' '); const at = target.upstream || { host: target.host || '127.0.0.1', port: target.port, prefix: '' };
    const r = await H.call(at, method, path, { ms: 5000 }); if (r.status !== 200 || !r.json) return p;
    const said = read(r.json, block.ask.usual); for (const k of Object.keys(said)) delete p.words[k];
    return { ...p, usual: { ...p.usual, ...said } };
  } catch { return p; }
}
module.exports = { pick, read, pictures };
