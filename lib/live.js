'use strict';
// Changing a running model's settings (engine spec section 29, "live"). A plug-in says which of the "How it loads" rows
// (lib/roles.js) its engine can change while it runs, and how: one request to the instance's own port, with a body
// built from the plug-in's template and a value RoundHouse has typed and range-checked itself. Every other row the
// engine takes as a start setting needs a restart, which goes through the normal start path.
//
// What is here is pure (no requests, no files), for the plug-in checks and the tests; lib/features/live.js does the rest.
const { ROLES, IDS, SHARED } = require('./roles');

const METHOD = /^(POST|PUT|PATCH) \/[\w\-./]*$/;           // a fixed path: no query, no placeholder, never built from a value
const GETTER = /^GET \/[\w\-./]*$/;
const DOTTED = /^[\w-]+(\.[\w-]+)*$/;
const TAKES = ['now', 'next-request', 'reload'];
const FIELDS = new Set(['http', 'body', 'type', 'choices', 'min', 'max', 'also', 'range', 'current', 'confirm', 'wait', 'takes', 'saved', 'label']);
const plainObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = v => typeof v === 'number' && Number.isInteger(v);

// The places in a body template that hold "{value}": exactly one is allowed, and it must be a whole string. Any other
// string must be plain (no braces), so nothing else in the body is ever filled from anywhere.
function holes(t, depth = 0, out = { value: 0, bad: null }) {
  if (depth > 4) { out.bad = 'is nested more than 4 levels deep'; return out; }
  if (typeof t === 'string') { if (t === '{value}') out.value++; else if (/[{}]/.test(t)) out.bad = `has "${t.slice(0, 40)}", which is not "{value}" and holds a brace`; return out; }
  if (Array.isArray(t)) { for (const x of t) holes(x, depth + 1, out); return out; }
  if (plainObj(t)) { for (const [k, x] of Object.entries(t)) { if (/[{}]/.test(k)) out.bad = `has the key "${k}", which holds a brace`; holes(x, depth + 1, out); } return out; }
  if (t === null || typeof t === 'number' || typeof t === 'boolean') return out;
  out.bad = 'holds something that is not JSON'; return out;
}

// Spec section 29: what a plug-in's "live" may say. m: the whole plug-in (its "readback" may confirm a role's value).
// Gives the reason it is wrong, or null.
function checkPlugin(live, m = {}) {
  if (!plainObj(live)) return 'must be an object, such as { "context": { "http": "POST /api/context", … } }.';
  if (m.kind === 'service') return 'belongs to engines RoundHouse starts itself: a service has no port of its own to ask.';
  for (const [key, e] of Object.entries(live)) {
    if (key === 'why') { if (typeof e !== 'string' || !e.trim()) return 'has a "why" that must be one plain sentence.'; continue; }
    const role = IDS.includes(key);
    if (!role && !/^(--?)?[A-Za-z][\w.-]*$/.test(key)) return `names "${key}", which is neither a role (${IDS.join(', ')}) nor an option flag or settings key.`;
    const at = `"${key}"`;
    if (!plainObj(e)) return `${at} must be an object with "http", "body" and "takes".`;
    const extra = Object.keys(e).filter(k => !FIELDS.has(k)); if (extra.length) return `${at} has ${extra.map(k => `"${k}"`).join(', ')}, which RoundHouse does not know.`;
    if (!role && (typeof e.label !== 'string' || !e.label.trim())) return `${at} is not a role, so it needs a "label" to show.`;
    if (e.label != null && (typeof e.label !== 'string' || !e.label.trim())) return `${at}: "label" must be text.`;
    if (typeof e.http !== 'string' || !METHOD.test(e.http)) return `${at} must say where to send the change, such as "http": "POST /api/context" (a fixed path).`;
    if (!plainObj(e.body)) return `${at} must have a "body" object with "{value}" in one place, such as { "max_context": "{value}" }.`;
    const hs = holes(e.body); if (hs.bad) return `${at}: its "body" ${hs.bad}.`;
    if (hs.value !== 1) return `${at}: its "body" must hold "{value}" exactly once, as a whole value.`;
    const type = e.type == null ? 'number' : e.type;
    if (type !== 'number' && type !== 'enum') return `${at}: "type" must be "number" (a whole number) or "enum".`;
    if (type === 'enum' && (!Array.isArray(e.choices) || !e.choices.length || !e.choices.every(c => typeof c === 'string' && /^[\w.+-]{1,40}$/.test(c)))) return `${at}: an "enum" must list its "choices", such as ["f16", "q8_0"].`;
    if (type === 'number' && e.choices != null) return `${at}: "choices" belong to an "enum".`;
    for (const k of ['min', 'max']) if (e[k] != null && (type !== 'number' || !whole(e[k]))) return `${at}: "${k}" must be a whole number (for a "number").`;
    if (whole(e.min) && whole(e.max) && e.min > e.max) return `${at}: "min" is above "max".`;
    if (e.also != null && (type !== 'number' || !Array.isArray(e.also) || !e.also.every(whole))) return `${at}: "also" must list whole numbers allowed outside the range, such as [0].`;
    if (e.range != null && (!plainObj(e.range) || !GETTER.test(String(e.range.http)) || (e.range.min == null && e.range.max == null) || ![e.range.min, e.range.max].every(x => x == null || (typeof x === 'string' && DOTTED.test(x))) || Object.keys(e.range).some(k => !['http', 'min', 'max'].includes(k)))) return `${at}: "range" must say where the engine gives its limits, such as { "http": "GET /api/context", "min": "min", "max": "max" }.`;
    if (e.current != null && (!plainObj(e.current) || !GETTER.test(String(e.current.http)) || typeof e.current.value !== 'string' || !DOTTED.test(e.current.value) || Object.keys(e.current).some(k => !['http', 'value'].includes(k)))) return `${at}: "current" must say where the engine gives the value now, such as { "http": "GET /api/thinking-budget", "value": "budget" }.`;
    if (e.confirm != null && (typeof e.confirm !== 'string' || !DOTTED.test(e.confirm))) return `${at}: "confirm" must be the dotted path of the new value in the engine's answer, such as "budget".`;
    if (e.wait != null) {
      const w = e.wait;
      if (!plainObj(w) || !GETTER.test(String(w.http)) || typeof w.state !== 'string' || !DOTTED.test(w.state)
        || !Array.isArray(w.done) || !w.done.length || !w.done.every(x => typeof x === 'string')
        || !Array.isArray(w.failed) || !w.failed.every(x => typeof x === 'string')
        || (w.error != null && (typeof w.error !== 'string' || !DOTTED.test(w.error)))
        || (w.timeoutSec != null && (!whole(w.timeoutSec) || w.timeoutSec < 1 || w.timeoutSec > 3600))
        || Object.keys(w).some(k => !['http', 'state', 'done', 'failed', 'error', 'timeoutSec'].includes(k))) return `${at}: "wait" must say where the engine tells how the change went, such as { "http": "GET /api/context", "state": "reload.state", "done": ["done"], "failed": ["failed"], "error": "reload.error" }.`;
    }
    if (!TAKES.includes(e.takes)) return `${at} must say when the change takes effect: "takes" is ${TAKES.map(t => `"${t}"`).join(', ')}.`;
    if (e.saved != null && typeof e.saved !== 'boolean') return `${at}: "saved" must be true (the engine writes it into its own settings for the model) or false.`;
    // the new value must be confirmed by the engine itself, never assumed
    const readsRole = role && plainObj(m.readback) && typeof m.readback[key] === 'string';
    if (!e.confirm && !e.current && !readsRole) return `${at} must say how the engine confirms the new value: "confirm", "current", or the plug-in's "readback" naming this role.`;
  }
  return null;
}

// The roles and other settings a plug-in's "live" names, in the order the sheets show them.
const keysOf = live => (plainObj(live) ? Object.keys(live).filter(k => k !== 'why') : []);
const labelOf = (key, e) => (e && e.label) || (ROLES.find(r => r.id === key) || {}).label || key;

// A value typed in the sheet, checked against the plug-in's own limits and the engine's (range: { min, max } it
// reported now, or null). Gives { value } (a number, or one of the choices) or { error } in plain words. Nothing is
// sent unless this passes.
function checkValue(e, raw, range = null) {
  const type = e.type || 'number';
  if (type === 'enum') {
    const v = typeof raw === 'string' ? raw.trim() : raw;
    return e.choices.includes(v) ? { value: v } : { error: `Choose one of ${e.choices.join(', ')}.` };
  }
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim().replace(/[,_\s]/g, '') : '';
  if (!/^-?\d{1,12}$/.test(s)) return { error: 'Type a whole number.' };
  const v = Number(s);
  const lo = Math.max(...[e.min, range && range.min].filter(Number.isFinite)), hi = Math.min(...[e.max, range && range.max].filter(Number.isFinite));
  if ((e.also || []).includes(v)) return { value: v };
  if ((Number.isFinite(lo) && v < lo) || (Number.isFinite(hi) && v > hi)) {
    const n = x => x.toLocaleString('en-US');
    const span = Number.isFinite(lo) && Number.isFinite(hi) ? `from ${n(lo)} to ${n(hi)}` : Number.isFinite(lo) ? `of at least ${n(lo)}` : `of at most ${n(hi)}`;
    return { error: `Use a whole number ${span}${(e.also || []).length ? `, or ${e.also.join(' or ')}` : ''}.` };
  }
  return { value: v };
}

// The request body: the plug-in's template with "{value}" replaced by the checked value (a number stays a number).
function buildBody(template, value) {
  const fill = t => (t === '{value}' ? value : Array.isArray(t) ? t.map(fill) : plainObj(t) ? Object.fromEntries(Object.entries(t).map(([k, x]) => [k, fill(x)])) : t);
  return fill(template);
}

// The engine's own words for a refusal, as plain text: { error: { message } }, { error: "…" }, { message }, { detail }.
function engineMessage(json, status) {
  const pick = [json && json.error && json.error.message, json && typeof json.error === 'string' && json.error, json && json.message, json && typeof json.detail === 'string' && json.detail].find(x => typeof x === 'string' && x.trim());
  if (!pick) return status ? `it answered ${status}` : 'it gave no answer';
  const t = pick.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return t.length > 300 ? `${t.slice(0, 297)}…` : t;
}

// What each "How it loads" row is while the model runs. resolved: roles.resolve for the engine; live: the plug-in's
// "live". Gives { role: 'now' | 'restart' | 'setting' | 'service' | 'unsure' | 'none' }: "now" when the plug-in says the
// engine changes it while it runs; "restart" when it is a start setting of the engine (an option RoundHouse passes);
// otherwise as in the start sheet. A service engine's rows restart too (unload, then load), never "now".
function states(resolved, live, service = false) {
  const out = {};
  for (const id of IDS) {
    const e = (resolved && resolved[id]) || { state: 'none' };
    if (!service && plainObj(live) && plainObj(live[id])) out[id] = 'now';
    else out[id] = e.state === 'option' ? 'restart' : e.state;
  }
  return out;
}

// A restart with changed start settings: the instance's own values with the changed rows' flags put in, and its extra
// arguments without the words that give one of those flags (the row is what the person changed, and a flag the extra
// arguments give would win over it). changes: { "--flag": value } as the start sheet's controls give them; only the
// flags of rows that need a restart are taken, and with options (the engine's list) those of its other start settings.
// Gives { values, extra, roles: [role ids changed], flags: [other settings changed], dropped: [words] }.
function restartPlan(resolved, st, values, extra, changes, options = []) {
  const out = { ...(values || {}) }; const changed = new Set(); let words = String(extra || '').split(/\s+/).filter(Boolean); const dropped = [];
  const ofRole = new Set(IDS.flatMap(id => { const e = resolved[id]; return (e && e.options ? e.options : []).flatMap(o => [o.flag, ...(o.aliases || [])]); }));
  const rows = IDS.filter(id => st[id] === 'restart').map(id => ({ id, names: resolved[id].options.flatMap(o => [o.flag, ...(o.aliases || [])]), flags: resolved[id].flags }));
  for (const o of options) if (o.type !== 'unknown' && !ofRole.has(o.flag)) rows.push({ id: o.flag, other: true, names: [o.flag, ...(o.aliases || []), ...(o.negate ? [o.negate] : [])], flags: [o.flag] });
  for (const { id, names, flags } of rows) {
    const mine = Object.keys(changes || {}).filter(k => flags.includes(k));
    if (!mine.length) continue;
    for (const k of mine) {
      const v = changes[k];
      if (String(v ?? '') === String(out[k] ?? '')) continue;
      changed.add(id);
      if (v === '' || v == null || v === false) delete out[k]; else out[k] = v;
    }
    if (!changed.has(id)) continue;
    // "-c 4096" or "-c=4096" in the extra arguments: taken out, with the value after the flag
    const keep = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (names.includes(w)) { const next = words[i + 1]; const take = next != null && !/^-[^\d]/.test(next); dropped.push(take ? `${w} ${next}` : w); if (take) i++; continue; }
      if (names.some(n => w.startsWith(`${n}=`))) { dropped.push(w); continue; }
      keep.push(w);
    }
    words = keep;
  }
  return { values: out, extra: dropped.length ? words.join(' ') : String(extra || ''), roles: [...changed].filter(id => IDS.includes(id)), flags: [...changed].filter(id => !IDS.includes(id)), dropped };
}

// Whether a role is one of the model's load settings (spec section 28: kept per model) and this value carries.
const keptFor = (id, v) => SHARED.includes(id) && (id === 'kvType' ? typeof v === 'string' : Number.isInteger(v) && v > 0);

module.exports = { checkPlugin, keysOf, labelOf, checkValue, buildBody, engineMessage, states, restartPlan, keptFor, TAKES };
