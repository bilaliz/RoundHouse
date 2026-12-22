'use strict';
// Sensible values for every setting that takes a number (spec section 41): its lowest and highest, the steps between
// them, and what a special value means ("-1, no limit").

// ---- the plug-in's own "ranges": only numbers the engine's makers document ----
const OF = ['model.context', 'model.layers', 'cpu.cores', 'cpu.threads', 'gpu.count', 'context'];
const UNITS = ['tokens', 'GB', 'MB', 'seconds', 'share', 'layers', 'threads'];
const FIELDS = ['min', 'max', 'step', 'values', 'unit', 'special'];
const num = n => typeof n === 'number' && Number.isFinite(n);
const plainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
// What is wrong with a plug-in's "ranges", as the end of the sentence 'Its "ranges" …', or null.
function checkPlugin(r) {
  if (!plainObject(r)) return 'must be an object with one entry per setting, such as { "--threads": { "min": 1, "max": 64 } }.';
  for (const [flag, e] of Object.entries(r)) {
    const bad = why => `has "${flag}", which ${why}`;
    if (!/^(?:-{1,2})?[A-Za-z0-9][\w.-]*=?$/.test(flag)) return bad('is not a setting\'s name. Use the engine\'s own name for it, such as "--threads".');
    if (!plainObject(e)) return bad('must be an object, such as { "min": 1, "max": 64 }.');
    const odd = Object.keys(e).find(k => !FIELDS.includes(k));
    if (odd) return bad(`has "${odd}", which RoundHouse does not know. It knows ${FIELDS.join(', ')}.`);
    if (!Object.keys(e).length) return bad('says nothing. Give its lowest ("min"), its highest ("max"), or leave the setting out.');
    if (e.min != null && !num(e.min)) return bad('has a "min" that is not a number. Write it without quotes, such as 1.');
    if (e.max != null && !num(e.max)) {
      const m = e.max;
      if (!plainObject(m) || !OF.includes(m.of)) return bad(`has a "max" that must be a number, or { "of": one of ${OF.join(', ')} }.`);
      const k = Object.keys(m).find(x => !['of', 'times', 'min', 'max'].includes(x));
      if (k) return bad(`has a "max" with "${k}". Beside "of" it can have "times", "min" and "max".`);
      for (const x of ['times', 'min', 'max']) if (m[x] != null && !num(m[x])) return bad(`has a "max" whose "${x}" is not a number.`);
      if (m.times != null && m.times <= 0) return bad('has a "max" whose "times" must be above 0.');
      if (num(m.min) && num(m.max) && m.min > m.max) return bad('has a "max" whose own "min" is above its "max".');
    }
    if (num(e.min) && num(e.max) && e.min >= e.max) return bad(`has a "min" (${e.min}) that is not below its "max" (${e.max}).`);
    if (e.step != null && !(num(e.step) && e.step > 0)) return bad('has a "step" that must be a number above 0.');
    if (e.values != null) {
      if (!Array.isArray(e.values) || !e.values.length || e.values.length > 40 || !e.values.every(v => num(v) || (typeof v === 'string' && /^[^\s\u0000-\u001f]{1,60}$/.test(v)))) return bad('must list its "values" as 1 to 40 numbers or words, such as [1, 2, 4].');
      const out = e.values.find(v => num(v) && ((num(e.min) && v < e.min) || (num(e.max) && v > e.max)));
      if (out !== undefined) return bad(`lists the value ${out}, which is outside its own "min" and "max". A value with a meaning of its own, such as -1, belongs in "special".`);
    }
    if (e.unit != null && !UNITS.includes(e.unit)) return bad(`has a "unit" RoundHouse does not know. Use ${UNITS.join(', ')}, or leave it out.`);
    if (e.special != null && (!plainObject(e.special) || !Object.keys(e.special).length || !Object.entries(e.special).every(([k, v]) => /^\S{1,40}$/.test(k) && typeof v === 'string' && v.trim() && v.length <= 80 && !/[\u0000-\u001f]/.test(v)))) return bad('must give each "special" value a few plain words (up to 80 letters), such as { "-1": "no limit" }.');
  }
  return null;
}

module.exports = { checkPlugin, OF, UNITS };
