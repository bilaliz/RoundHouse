'use strict';
// "How it answers": the answer settings the user chose for a model (or for every model), filled into a request at
// RoundHouse's own gateway, so they work with every engine. Spec section 27.
// Which wins: the request > the model's settings > the settings for every model > the engine's own defaults.
// RoundHouse never invents a value: only what the user chose is filled in, and only where the request has none.

// The settings, as stored in config.json under "answers": { "all": {…}, "models": { "<model id>": {…} } }.
const NUM = (min, max, int = false) => ({ kind: 'number', min, max, int });
const FIELDS = {
  temperature: NUM(0, 5), top_p: NUM(0, 1), top_k: NUM(0, 100000, true), min_p: NUM(0, 1), repeat_penalty: NUM(0, 10),
  presence_penalty: NUM(-2, 2), frequency_penalty: NUM(-2, 2), max_tokens: NUM(1, 100000000, true), seed: NUM(-9007199254740991, 9007199254740991, true),
  stop: { kind: 'list' }, system: { kind: 'text' }, reasoning_effort: { kind: 'word' },
};
const NUMBERS = Object.keys(FIELDS).filter(k => FIELDS[k].kind === 'number');
const SAMPLING = NUMBERS.filter(k => k !== 'max_tokens');     // the ones a request carries under their own name
// What a page calls each one, for the header and the Running card.
const LABELS = { temperature: 'temperature', top_p: 'top-p', top_k: 'top-k', min_p: 'min-p', repeat_penalty: 'repeat penalty', presence_penalty: 'presence penalty',
  frequency_penalty: 'frequency penalty', max_tokens: 'longest reply', seed: 'seed', stop: 'stop words', system: 'system prompt', reasoning_effort: 'thinking' };

const unset = v => v === undefined || v === null;
// One set of settings from the page or the file: only known fields, each checked. Empty means "not set".
// Throws an Error that names the field and says what it takes.
function clean(input) {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('The answer settings must be an object.');
  const out = {};
  for (const [k, raw] of Object.entries(input)) {
    const f = FIELDS[k];
    if (!f) throw new Error(`"${k}" is not an answer setting.`);
    if (raw === null || raw === '' || (Array.isArray(raw) && !raw.length)) continue;
    if (f.kind === 'number') {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(n) || (f.int && !Number.isInteger(n))) throw new Error(`${cap(LABELS[k])} must be ${f.int ? 'a whole number' : 'a number'}.`);
      if (n < f.min || n > f.max) throw new Error(`${cap(LABELS[k])} must be from ${f.min} to ${f.max}.`);
      out[k] = n;
    } else if (f.kind === 'list') {
      const list = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n/) : null);
      if (!list || !list.every(s => typeof s === 'string')) throw new Error('Stop words must be a list of words.');
      const words = list.filter(s => s !== '');
      if (words.length > 16 || words.some(s => s.length > 200)) throw new Error('Stop words: at most 16, each at most 200 characters.');
      if (words.length) out[k] = words;
    } else if (f.kind === 'text') {
      if (typeof raw !== 'string') throw new Error('The system prompt must be text.');
      if (raw.length > 100000) throw new Error('The system prompt is longer than 100,000 characters.');
      if (raw.trim()) out[k] = raw;
    } else {
      const w = String(raw).trim().toLowerCase();
      if (!/^[a-z][a-z0-9_-]{0,23}$/.test(w)) throw new Error('Thinking must be one word, such as none, low, medium or high.');
      out[k] = w;
    }
  }
  return out;
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// The settings in config.json, read safely.
function stored(config) {
  const a = config && config.answers && typeof config.answers === 'object' ? config.answers : {};
  return { all: a.all && typeof a.all === 'object' ? a.all : {}, models: a.models && typeof a.models === 'object' ? a.models : {} };
}
// What one model answers with: its own settings over the ones for every model.
function forModel(config, modelId) {
  const a = stored(config);
  const own = modelId != null && Object.prototype.hasOwnProperty.call(a.models, modelId) ? a.models[modelId] : {};
  const out = {};
  for (const k of Object.keys(FIELDS)) { const v = !unset(own[k]) ? own[k] : a.all[k]; if (!unset(v)) out[k] = v; }
  return out;
}

// A plug-in's "answers" block (spec section 27): how the engine takes the standard fields. Returns the reason it is
// wrong, or null.
function checkPlugin(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'must be an object.';
  const known = k => Object.prototype.hasOwnProperty.call(FIELDS, k);
  if (b.rename != null) {
    if (typeof b.rename !== 'object' || Array.isArray(b.rename)) return '"rename" must map a field to the engine\'s name for it, such as { "repeat_penalty": "repetition_penalty" }.';
    for (const [k, v] of Object.entries(b.rename)) if (!known(k) || !SAMPLING.includes(k) || typeof v !== 'string' || !/^[A-Za-z_][\w.-]*$/.test(v)) return `"rename" cannot rename "${k}" to ${JSON.stringify(v)}.`;
  }
  if (b.ignores != null && (!Array.isArray(b.ignores) || !b.ignores.every(known))) return `"ignores" must list answer settings: ${Object.keys(FIELDS).join(', ')}.`;
  if (b.limits != null) {
    if (typeof b.limits !== 'object' || Array.isArray(b.limits)) return '"limits" must give [lowest, highest] for a number setting, such as { "top_k": [0, 64] }.';
    for (const [k, v] of Object.entries(b.limits)) if (!NUMBERS.includes(k) || !Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite) || v[0] > v[1]) return `"limits" for "${k}" must be [lowest, highest].`;
  }
  if (b.thinking != null) {
    const t = b.thinking;
    if (typeof t !== 'object' || Array.isArray(t)) return '"thinking" must be an object.';
    if (t.effort != null) {
      if (typeof t.effort !== 'object' || typeof t.effort.field !== 'string' || !/^[A-Za-z_][\w.]*$/.test(t.effort.field)) return '"thinking.effort" needs "field": the request field the engine reads the level from.';
      if (t.effort.values != null && (!Array.isArray(t.effort.values) || !t.effort.values.length || !t.effort.values.every(v => typeof v === 'string' && v))) return '"thinking.effort.values" must list the levels the engine knows.';
    }
    if (t.budget != null && (typeof t.budget !== 'string' || !t.budget)) return '"thinking.budget" must name the request field for a thinking budget in tokens.';
    if (t.off != null && (typeof t.off !== 'object' || Array.isArray(t.off))) return '"thinking.off" must be the request fields that turn thinking off.';
  }
  if (b.checked != null && (typeof b.checked !== 'string' || !b.checked.trim())) return '"checked" must name the engine version these were checked with.';
  return null;
}

const PATHS = { '/v1/chat/completions': 'chat', '/v1/completions': 'completions', '/v1/responses': 'responses' };
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
// a field "dotted.name" inside an object, written without touching the object it came from (it is a copy already)
function put(body, dotted, value) {
  const parts = dotted.split('.'); let o = body;
  for (const p of parts.slice(0, -1)) { if (!isObj(o[p])) o[p] = {}; else o[p] = { ...o[p] }; o = o[p]; }
  o[parts[parts.length - 1]] = value;
}
const get = (body, dotted) => dotted.split('.').reduce((o, k) => (isObj(o) ? o[k] : undefined), body);

// The request with the user's answer settings filled in where it has none of its own.
// body: the request as the app sent it (never changed: a copy is returned). path: the URL path. defaults: the model's
// settings (forModel). plugin: the engine's "answers" block, or null.
// Gives { body, applied: [{ field, value }], skipped: [{ field, why }] }.
function apply(body, path, defaults, plugin) {
  const kind = PATHS[path];
  const none = { body, applied: [], skipped: [] };
  if (!kind || !isObj(body) || !isObj(defaults) || !Object.keys(defaults).length) return none;
  const p = isObj(plugin) ? plugin : {};
  const ignores = new Set(Array.isArray(p.ignores) ? p.ignores : []);
  const rename = isObj(p.rename) ? p.rename : {};
  const limits = isObj(p.limits) ? p.limits : {};
  const out = { ...body }; const applied = [], skipped = [];
  const skip = (field, why) => skipped.push({ field, why });
  const ok = field => { if (!ignores.has(field)) return true; skip(field, 'the engine ignores it'); return false; };
  const limit = (field, v) => { const l = limits[field]; return Array.isArray(l) && typeof v === 'number' ? Math.min(l[1], Math.max(l[0], v)) : v; };

  // the number settings a request names the same way on every path that takes them
  const numbers = kind === 'responses' ? ['temperature', 'top_p'] : SAMPLING;
  for (const field of NUMBERS) {
    if (unset(defaults[field]) || field === 'max_tokens') continue;
    if (!numbers.includes(field)) { skip(field, 'not a field of this kind of request'); continue; }
    const name = rename[field] || field;
    if (!unset(out[field]) || !unset(out[name])) continue;              // the app chose: never touched
    if (!ok(field)) continue;
    const v = limit(field, defaults[field]); out[name] = v; applied.push({ field, value: v });
  }
  // the longest reply
  if (!unset(defaults.max_tokens)) {
    const v = limit('max_tokens', defaults.max_tokens);
    if (kind === 'responses') { if (unset(out.max_output_tokens) && ok('max_tokens')) { out.max_output_tokens = v; applied.push({ field: 'max_tokens', value: v }); } }
    else if (unset(out.max_tokens) && (kind !== 'chat' || unset(out.max_completion_tokens)) && ok('max_tokens')) { out.max_tokens = v; applied.push({ field: 'max_tokens', value: v }); }
  }
  // stop words: chat and completions
  if (!unset(defaults.stop)) {
    if (kind === 'responses') skip('stop', 'not a field of this kind of request');
    else if (unset(out.stop) && ok('stop')) { out.stop = [...defaults.stop]; applied.push({ field: 'stop', value: defaults.stop.length }); }
  }
  // the system prompt: chat as a first system message, responses as "instructions"
  if (!unset(defaults.system)) {
    if (kind === 'completions') skip('system', 'not a field of this kind of request');
    else if (kind === 'responses') { if (unset(out.instructions) && ok('system')) { out.instructions = defaults.system; applied.push({ field: 'system', value: 'yes' }); } }
    else if (Array.isArray(out.messages) && !out.messages.some(m => isObj(m) && (m.role === 'system' || m.role === 'developer')) && ok('system')) {
      out.messages = [{ role: 'system', content: defaults.system }, ...out.messages]; applied.push({ field: 'system', value: 'yes' });
    }
  }
  // the thinking level
  if (!unset(defaults.reasoning_effort)) {
    const level = defaults.reasoning_effort;
    const t = isObj(p.thinking) ? p.thinking : {}; const eff = isObj(t.effort) ? t.effort : null;
    const known = eff && Array.isArray(eff.values) ? eff.values : null;
    if (kind === 'completions') skip('reasoning_effort', 'not a field of this kind of request');
    else if (kind === 'responses') {
      if (!unset(out.reasoning) && !(isObj(out.reasoning) && unset(out.reasoning.effort))) { /* the app chose */ }
      else if (ok('reasoning_effort')) {
        if (known && !known.includes(level)) skip('reasoning_effort', `the engine does not know the level "${level}"`);
        else { out.reasoning = { ...(isObj(out.reasoning) ? out.reasoning : {}), effort: level }; applied.push({ field: 'reasoning_effort', value: level }); }
      }
    } else {
      const kw = isObj(out.chat_template_kwargs) ? out.chat_template_kwargs : {};
      const field = eff ? eff.field : 'reasoning_effort';
      const chosen = !unset(out.reasoning_effort) || !unset(out.reasoning) || !unset(kw.enable_thinking) || !unset(kw.reasoning_effort) || !unset(get(out, field));
      if (!chosen && ok('reasoning_effort')) {
        if (level === 'none' && isObj(t.off)) {
          for (const [k, v] of Object.entries(t.off)) if (unset(get(out, k))) put(out, k, JSON.parse(JSON.stringify(v)));
          applied.push({ field: 'reasoning_effort', value: level });
        } else if (known && !known.includes(level)) skip('reasoning_effort', `the engine does not know the level "${level}"`);
        else { put(out, field, level); applied.push({ field: 'reasoning_effort', value: level }); }
      }
    }
  }
  return applied.length ? { body: out, applied, skipped } : { body, applied, skipped };
}

// The response header: "temperature=0.6; max_tokens=8192; system=yes". Never the prompt or the stop words themselves.
const header = applied => applied.map(a => `${a.field}=${a.field === 'stop' ? 'yes' : a.value}`).join('; ');

module.exports = { FIELDS, LABELS, clean, stored, forModel, checkPlugin, apply, header, put, PATHS };
