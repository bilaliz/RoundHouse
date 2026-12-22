'use strict';
// "How it loads" (spec section 28): the ideas every engine has for how a model loads, each under the engine's own name
// (--ctx-size, --max-model-len, --context-length…). An engine's option list is mapped to these roles so the start sheet
// shows the same rows in the same order for every engine, a model's load settings follow it from one engine to the
// next, and what the engine reports back can be checked against what was asked.
//
// A role is found by itself when exactly one of the engine's options has a name that means it, or a featured entry
// whose own label says it ("Context length"); the plug-in's "roles" field fills in or overrides that, and says why an
// engine has no such setting. Nothing is guessed: a role nothing proves is "not offered".

// Option names (without dashes, lower case, "_" read as "-") that mean a role. typical.js builds its patterns for the
// same ideas from these, so the two never disagree.
const NAMES = {
  context: 'ctx-size|n-ctx|ctx|contextsize|context-size|context-length|max-context|max-model-len|max-seq-len|max-context-length|max-context-tokens|max-ctx|max-ctx-size|context|model-max-context',
  gpuLayers: '(?:n-)?gpu-?layers|ngl',
  gpuMemory: 'gpu-memory-utilization|mem-fraction-static',
  gpuOffload: '',
  gpuDevices: 'device',
  parallel: 'parallel|np|n-parallel|parallel-requests|max-num-seqs|max-running-requests|max-concurrent-requests|max-concurrency',
  threads: '(?:n-)?threads',
  batch: 'batch-size|n-batch',
  kvType: 'cache-type-k|cache-type-v|kv-cache-dtype|kv-cache-type|kvcache-dtype|kv-dtype',
  projector: 'mmproj|clip-model-path',
  draftModel: 'model-draft|draft-model',
  thinkingBudget: 'reasoning-budget|reasoning-budget-tokens|thinking-budget|model-thinking-budget',
  idleUnload: 'idle-unload|ttl|idle-timeout|unload-after|sleep-idle-seconds',
};
// A plug-in's own label on a featured setting, or on an item of its settings file (spec section 23), that says a role.
const LABELS = {
  context: ['context length'],
  gpuLayers: ['gpu layers'],
  gpuMemory: ['gpu memory share'],
  gpuOffload: ['gpu offload'],
  gpuDevices: ['gpus', 'devices', 'graphics card numbers'],
  parallel: ['parallel requests', 'requests at once', 'parallel conversations'],
  threads: ['cpu threads'],
  batch: ['batch size'],
  kvType: ['cache precision', 'cache precision (k)', 'cache precision (v)', 'cache format', 'conversation memory format', 'conversation cache format', 'cache bits'],
  projector: ['vision projector'],
  draftModel: ['draft model', 'drafter file'],
  thinkingBudget: ['thinking budget'],
  idleUnload: ['unload when idle'],
};
// A name or label alone is not enough for some roles: "--device" is a list of graphics cards in llama.cpp and "cpu" or
// "cuda" elsewhere, and a setting labelled "GPUs" may be how many of them. The option's description (or the featured
// entry's hint) must then say it picks which cards.
const DESC = { gpuDevices: /\bwhich (gpus?|graphics cards?)\b|nvidia-smi|split the layers across|comma-separated list of devices/i };

// The roles, in the order the start sheet shows them. shared: the value means the same number or word on every engine,
// so it is kept per model and follows the model to another engine (config.loads). The graphics-card ones, files and
// batch stay per engine and model, and so do requests at once: llama.cpp's --parallel splits the context into that
// many slots while vLLM's --max-num-seqs is how many sequences share a batch, so 64 on one is not 64 on the other.
const ROLES = [
  { id: 'context', label: 'Context length', shared: true, unit: 'tokens' },
  { id: 'gpuLayers', label: 'Layers on the graphics card' },
  { id: 'gpuMemory', label: 'Share of graphics memory' },
  { id: 'gpuOffload', label: 'Offload to the graphics card' },
  { id: 'gpuDevices', label: 'Which graphics cards' },
  { id: 'parallel', label: 'Requests at once' },
  { id: 'threads', label: 'CPU threads', shared: true },
  { id: 'batch', label: 'Batch size' },
  { id: 'kvType', label: 'KV cache', shared: true, words: true },
  { id: 'projector', label: 'Picture reader' },
  { id: 'draftModel', label: 'Draft model' },
  { id: 'thinkingBudget', label: 'Thinking budget', shared: true, unit: 'tokens' },
  { id: 'idleUnload', label: 'Unload when idle', shared: true, unit: 'seconds' },
];
const IDS = ROLES.map(r => r.id);
// Roles that are no row of "How it loads": only what a published speed says about how it was measured (lib/ranwith.js).
// They are found by the same rules, and a plug-in's "roles" may name them too. type: what the option must be, since the
// same name is a switch on one engine and a file on another.
const EXTRA = {
  flash: { names: '(?:no-?)?flash-?(?:attn|attention)', labels: ['flash attention'] },
  drafting: { names: 'spec|spec-type|drafter|drafting|draft-mode|draft-policy', labels: ['drafting', 'drafter', 'draft mode'], not: 'bool' },
  mtp: { names: 'mtp', labels: [], type: 'bool' },
  ngram: { names: 'ngram', labels: [], type: 'number' },
};
const EXTRA_IDS = Object.keys(EXTRA);
const KNOWN = [...IDS, ...EXTRA_IDS];
const SHARED = ROLES.filter(r => r.shared).map(r => r.id);
const GPU = ['gpuLayers', 'gpuMemory', 'gpuOffload', 'gpuDevices'];
// The shared words for the KV cache, and the engine values each one is when a plug-in does not say: an engine's own
// choices (or its suggested values) are searched for these, never assumed.
const KV_WORDS = { f16: /^(f16|fp16|float16)$/i, q8: /^(q8_0|q8)$/i, q4: /^(q4_0|q4)$/i };
// The numbers a shared role carries from one engine to another: only those that mean the same on every engine that has
// it. 0 and -1 are each engine's own ("the model's own limit", "unlimited", "off", "never"), so they stay with it.
const CARRY = { context: n => Number.isInteger(n) && n > 0, threads: n => Number.isInteger(n) && n > 0,
  thinkingBudget: n => Number.isInteger(n) && n > 0, idleUnload: n => Number.isInteger(n) && n > 0 };
// A size written with a unit ("32K", "128k") among an option's suggested values or choices: that engine may not count
// in plain tokens, so no number is carried to or from it.
const SIZED = /^\d+(\.\d+)?\s*[kmg]i?b?$/i;

const PATTERN = Object.fromEntries([...Object.entries(NAMES), ...Object.entries(EXTRA).map(([k, x]) => [k, x.names])].map(([k, v]) => [k, v ? new RegExp(`^(?:${v})$`) : null]));
const labelsOf = id => LABELS[id] || EXTRA[id].labels;
const norm = flag => String(flag).replace(/^-+/, '').toLowerCase().replace(/_/g, '-');
const lower = s => String(s || '').trim().toLowerCase();

// Spec section 28: what a plug-in's "roles" may say. Gives the reason it is wrong, or null. service: the plug-in is a
// service engine, whose load settings may be plain names ("num_gpu") rather than flags (section 28.1).
const READ_HTTP = /^GET \/\S*$/;
function checkPlugin(r, service = false) {
  const FLAG = service ? /^(?:-{1,2})?[A-Za-z0-9][\w.-]*=?$/ : /^-{1,2}[\w.-]+=?$/;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'must be an object, such as { "context": "--ctx-size" }.';
  for (const [k, v] of Object.entries(r)) {
    if (k === 'why') {
      if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.entries(v).every(([w, s]) => KNOWN.includes(w) && typeof s === 'string' && s.trim())) return 'has a "why" that must give a plain sentence per role, such as { "gpuDevices": "It always uses the first card." }.';
      continue;
    }
    if (!KNOWN.includes(k)) return `names a role RoundHouse does not have: ${k}. The roles are ${KNOWN.join(', ')}.`;
    if (v === null || (typeof v === 'string' && FLAG.test(v))) continue;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return `"${k}" must be a flag ("--ctx-size"), null, or an object with "flags", "setting" or "service".`;
    if (v.carry != null && v.carry !== false) return `"${k}": "carry" can only be false (the model's own value is then not sent to it).`;
    const kinds = ['flag', 'flags', 'setting', 'service'].filter(x => v[x] != null);
    if (v.carry === false && !kinds.length) continue;      // found as usual, but the model's value is not sent to it
    if (kinds.length !== 1 && !(kinds.length === 2 && kinds.includes('flag') && kinds.includes('flags'))) return `"${k}" must have one of "flags", "setting" or "service".`;
    const flags = v.flags != null ? v.flags : v.flag != null ? [v.flag] : null;
    if (flags && (!Array.isArray(flags) || !flags.length || !flags.every(f => typeof f === 'string' && FLAG.test(f)))) return `"${k}" must list its "flags", such as ["--cache-type-k", "--cache-type-v"].`;
    if (v.setting != null && (typeof v.setting !== 'string' || !v.setting.trim())) return `"${k}": "setting" must be the key of an item of "modelSetup.settings".`;
    if (v.service != null && (typeof v.service !== 'string' || !v.service.trim())) return `"${k}": "service" must say in plain words where the service sets it, such as "OLLAMA_CONTEXT_LENGTH".`;
    if (v.read != null) {
      if (v.service == null) return `"${k}": "read" goes with "service" (where the service's own value can be read).`;
      if (!v.read || typeof v.read !== 'object' || Array.isArray(v.read) || typeof v.read.http !== 'string' || !READ_HTTP.test(v.read.http) || typeof v.read.value !== 'string' || !/^[\w-]+(\.[\w-]+)*$/.test(v.read.value)) return `"${k}": "read" must say where the service shows its value without changing anything, such as { "http": "GET /config", "value": "context_size" }.`;
    }
    if (v.values != null) {
      if (k !== 'kvType') return `"${k}" cannot have "values": only kvType maps shared words.`;
      if (!v.values || typeof v.values !== 'object' || Array.isArray(v.values) || !Object.entries(v.values).every(([w, x]) => KV_WORDS[w] && (typeof x === 'string' || typeof x === 'number'))) return `"kvType": "values" must map ${Object.keys(KV_WORDS).join(', ')} to the engine's own values, such as { "q8": "q8_0" }.`;
    }
  }
  return null;
}
// Spec section 28: "readback", where a running engine says what it used. Gives the reason it is wrong, or null.
function checkReadback(r, service) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'must be an object, such as { "http": "GET /props", "context": "default_generation_settings.n_ctx" }.';
  if (service ? r.from !== 'loaded' : !(typeof r.http === 'string' && /^GET \/\S*$/.test(r.http))) return service ? 'must say "from": "loaded" (the service\'s own list of loaded models).' : 'must say where to ask, such as "http": "GET /props".';
  const fields = Object.keys(r).filter(k => k !== 'http' && k !== 'from' && !(service && k === 'memory'));
  // a service may also say how much of the model is in graphics memory: { "gpu": "size_vram", "total": "size" } (28.1)
  if (service && r.memory != null && (!r.memory || typeof r.memory !== 'object' || Array.isArray(r.memory) || Object.keys(r.memory).sort().join() !== 'gpu,total' || !['gpu', 'total'].every(x => typeof r.memory[x] === 'string' && /^[\w-]+(\.[\w-]+)*$/.test(r.memory[x])))) return 'has a "memory" that must give the dotted paths of the bytes in graphics memory and of the whole model, such as { "gpu": "size_vram", "total": "size" }.';
  if (!fields.length && !(service && r.memory)) return 'must name at least one role to read, such as "context".';
  for (const k of fields) if (!IDS.includes(k) || typeof r[k] !== 'string' || !/^[\w-]+(\.[\w-]+)*$/.test(r[k])) return `has "${k}", which must be a role (${IDS.join(', ')}) with the dotted path of its value, such as "default_generation_settings.n_ctx".`;
  return null;
}

// The KV cache's shared words for an option: the plug-in's own map, else found among the option's choices or the
// values its featured entry suggests.
function kvValues(option, featured, declared) {
  if (declared) return { ...declared };
  const pool = [...(option && Array.isArray(option.choices) ? option.choices : []), ...(featured && Array.isArray(featured.suggest) ? featured.suggest : [])].map(String);
  const out = {};
  for (const [w, re] of Object.entries(KV_WORDS)) { const hit = pool.find(v => re.test(v)); if (hit) out[w] = hit; }
  return out;
}

// What each role is on this engine. options: its option list (the help's, merged with "options" and the featured floor).
// Gives { roleId: entry }, each entry one of:
//   { state: 'option', flags, options, values?, source: 'auto'|'plugin', setting? }  set at start; setting: what the
//                                                                                   engine's settings file has as well
//   { state: 'setting', key, label, source }   held in the engine's own settings file for the model (read-only here)
//   { state: 'service', where, read?, why?, source }  the service sets it itself, for all its models (read: where its
//                                              value can be read without changing anything; why: the plug-in's reason)
//   { state: 'none', why, source }             the engine has no such setting (why: the plug-in's reason, or null)
//   { state: 'unsure', flags, source: 'auto' } several options could be it, so none is taken for it
function resolve(m, options = [], ids = IDS) {
  const list = (options || []).filter(o => o && typeof o.flag === 'string');
  const find = flag => list.find(o => o.flag === flag || (o.aliases || []).includes(flag)) || null;
  const featured = (Array.isArray(m && m.featured) ? m.featured : []).filter(f => f && typeof f.flag === 'string');
  const featOf = flag => featured.find(f => f.flag === flag || ((find(flag) || {}).aliases || []).includes(f.flag)) || null;
  const items = m && m.kind !== 'service' && m.modelSetup && m.modelSetup.settings && Array.isArray(m.modelSetup.settings.items) ? m.modelSetup.settings.items.filter(it => it && it.key && !it.answer) : [];
  const declared = m && m.roles && typeof m.roles === 'object' ? m.roles : {};
  // RoundHouse fills these itself (spec: "managed"): a role never sets one
  const managed = new Set(Array.isArray(m && m.managed) ? m.managed : []);
  const why = declared.why && typeof declared.why === 'object' ? declared.why : {};
  const itemFor = id => items.find(it => labelsOf(id).includes(lower(it.label)) || (it.read && it.read.startsWith('arg:') && PATTERN[id] && PATTERN[id].test(norm(it.read.slice(4))))) || null;
  const optionEntry = (id, flags, source, values) => {
    const opts = flags.map(f => find(f) || { flag: f, aliases: [], type: 'text', desc: '', unconfirmed: true });
    const e = { state: 'option', flags: opts.map(o => o.flag), options: opts, source };
    if (id === 'kvType') e.values = kvValues(opts[0], featOf(opts[0].flag), values);
    if (CARRY[id] && opts.some(o => [...(Array.isArray(o.choices) ? o.choices : []), ...(((featOf(o.flag) || {}).suggest) || [])].some(x => SIZED.test(String(x))))) e.carry = false;
    const it = itemFor(id); if (it) e.setting = { key: it.key, label: it.label };
    return e;
  };
  const out = {};
  for (const id of ids) {
    const only = v => v && typeof v === 'object' && !['flag', 'flags', 'setting', 'service'].some(x => v[x] != null);   // { "carry": false } alone
    if (Object.prototype.hasOwnProperty.call(declared, id) && !only(declared[id])) {
      const v = declared[id];
      if (v === null) { out[id] = { state: 'none', why: why[id] || null, source: 'plugin' }; continue; }
      if (typeof v === 'string') { out[id] = managed.has(v) ? { state: 'none', why: why[id] || null, source: 'plugin' } : optionEntry(id, [v], 'plugin'); continue; }
      if (v.setting) { const it = items.find(x => x.key === v.setting); out[id] = { state: 'setting', key: v.setting, label: it ? it.label : v.setting, source: 'plugin' }; continue; }
      if (v.service) { out[id] = { state: 'service', where: v.service, ...(v.read ? { read: v.read } : {}), ...(why[id] ? { why: why[id] } : {}), source: 'plugin' }; continue; }
      const fl = v.flags || [v.flag];
      out[id] = fl.some(f => managed.has(f)) ? { state: 'none', why: why[id] || null, source: 'plugin' } : optionEntry(id, fl, 'plugin', v.values); continue;
    }
    // by the plug-in's own label first, then by name; one setting (the K and V of a cache count as one) or none
    const said = o => (!EXTRA[id] || ((!EXTRA[id].type || o.type === EXTRA[id].type) && (!EXTRA[id].not || o.type !== EXTRA[id].not))) && (!DESC[id] || DESC[id].test(o.desc || '') || featured.some(f => (f.flag === o.flag || (o.aliases || []).includes(f.flag)) && DESC[id].test(f.hint || '')));
    const byLabel = featured.filter(f => labelsOf(id).includes(lower(f.label)) && find(f.flag) && said(find(f.flag))).map(f => find(f.flag).flag);
    const byName = PATTERN[id] ? list.filter(o => [o.flag, ...(o.aliases || [])].some(a => PATTERN[id].test(norm(a))) && said(o)).map(o => o.flag) : [];
    const pick = [...new Set(byLabel.length ? byLabel : byName)].filter(f => !managed.has(f));
    const pair = id === 'kvType' && pick.length === 2 && pick.every(f => /[-_](k|v)$/i.test(f));
    if (pick.length === 1 || pair) { out[id] = optionEntry(id, pick, 'auto'); continue; }
    if (pick.length > 1) { out[id] = { state: 'unsure', flags: pick, source: 'auto' }; continue; }
    const it = itemFor(id);
    out[id] = it ? { state: 'setting', key: it.key, label: it.label, source: 'auto' } : { state: 'none', why: why[id] || null, source: 'auto' };
  }
  // "carry": false: the row is the engine's own setting as usual, but a model's stored value is never sent to it (its
  // values are not proven to mean the same as on other engines); "why" may say so in the engine's words
  for (const id of ids) {
    const d = declared[id];
    if (d && typeof d === 'object' && d.carry === false && out[id].state === 'option') { out[id].carry = false; if (why[id]) out[id].why = why[id]; }
  }
  return out;
}
// The roles that are no row of the start sheet. A draft model's own setting is not also how the engine drafts.
function extra(m, options = []) {
  const out = resolve(m, options, EXTRA_IDS); const file = resolve(m, options, ['draftModel']).draftModel;
  if (out.drafting.state === 'option' && file.state === 'option' && file.flags.includes(out.drafting.flags[0])) out.drafting = { state: 'none', why: null, source: 'auto' };
  return out;
}
// Whether anything about how a model loads is known for this engine: otherwise the start sheet looks as it always did.
const anyKnown = resolved => Object.values(resolved || {}).some(e => e.state !== 'none' || e.why);

// ---- values: role values (per model, the same on every engine) and an engine's own flag values ----
const num = v => (typeof v === 'number' ? v : /^-?\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : null);
const flagValue = (entry, values, i = 0) => {
  const o = entry.options[i]; const keys = [o.flag, ...(o.aliases || [])];
  const k = keys.find(f => values && values[f] !== undefined && values[f] !== '' && values[f] !== null && values[f] !== false);
  return k ? values[k] : undefined;
};
// A role value as this engine's flags: { "--ctx-size": "32768" }. null when the engine cannot take it (no such
// setting, or a KV cache word it has no value for).
function toFlags(entry, id, v) {
  if (!entry || entry.state !== 'option' || v === undefined || v === null || v === '') return null;
  if (id === 'kvType') { const x = entry.values && entry.values[v]; return x == null ? null : Object.fromEntries(entry.flags.map(f => [f, String(x)])); }
  return { [entry.flags[0]]: String(v) };
}
// Whether a model's load setting goes to this engine as it is: the engine has the setting, counts it the same way, and
// the value means the same there (a KV cache word it has a value for; a number in the range every engine agrees on).
function carries(entry, id, v) {
  if (!entry || entry.state !== 'option' || entry.carry === false || v === undefined || v === null || v === '') return false;
  if (id === 'kvType') return !!(entry.values && entry.values[v] != null);
  return !CARRY[id] || CARRY[id](num(v));
}
// A role's number in an engine's flag values, as asked of it (any number, for the read-back), or null.
function numberIn(entry, values) {
  if (!entry || entry.state !== 'option') return null;
  const v = flagValue(entry, values); return v === undefined ? null : num(v);
}
// The shared role values in an engine's flag values (the reverse of toFlags): { context: 32768, kvType: 'q8' }. Only
// values that carry to another engine: "0" (the model's own limit on one engine, an error on another) stays behind.
function fromValues(resolved, values) {
  const out = {};
  for (const id of SHARED) {
    const e = resolved && resolved[id]; if (!e || e.state !== 'option' || e.carry === false) continue;
    const v = flagValue(e, values); if (v === undefined) continue;
    if (id === 'kvType') {
      // the K and V of a cache count only when they agree
      const all = e.flags.map((f, i) => flagValue(e, values, i));
      if (all.some(x => String(x) !== String(v))) continue;
      const w = Object.keys(e.values || {}).find(k => String(e.values[k]) === String(v)); if (w) out[id] = w;
    } else if (num(v) !== null && carries(e, id, num(v))) out[id] = num(v);
  }
  return out;
}
// The number the extra arguments give a role's flag ("-c 4096", "--ctx-size=4096"): undefined when they do not give it,
// null when they give it something that is not a number. That is what the engine is asked, since it is passed last.
function extraValue(entry, extra) {
  if (!entry || entry.state !== 'option') return undefined;
  const words = String(extra || '').split(/\s+/).filter(Boolean); let found;
  const names = entry.options.flatMap(o => [o.flag, ...(o.aliases || [])]);
  words.forEach((w, i) => { for (const n of names) { if (w === n) found = i + 1 < words.length ? num(words[i + 1]) : null; else if (w.startsWith(`${n}=`)) found = num(w.slice(n.length + 1)); } });
  return found;
}
// Whether the extra arguments give one of a role's flags themselves ("--ctx-size 4096", "-c=4096"): they were typed by
// the user, so a load setting does not add the same flag a second time beside them.
const inExtra = (entry, extra) => {
  const words = String(extra || '').split(/\s+/).filter(Boolean);
  return entry.options.some(o => [o.flag, ...(o.aliases || [])].some(a => words.some(w => w === a || w.startsWith(`${a}=`))));
};
// The values a model's load settings are taken from after a start, when the extra arguments may give a role's flag
// themselves ("-c 4096" beside a Context length row of 32768): the engine got the extra arguments' value, so that is
// the one kept, when it is a value that carries for that role (a number above 0); else the model's stored value is left
// as it was. Gives { values, cleared } for merge.
function withExtra(resolved, values, extra, cleared = []) {
  let out = { ...(values || {}) }; let gone = Array.isArray(cleared) ? [...cleared] : [];
  if (!String(extra || '').trim()) return { values: out, cleared: gone };
  for (const id of SHARED) {
    const e = resolved && resolved[id]; if (!e || e.state !== 'option' || !inExtra(e, extra)) continue;
    const x = extraValue(e, extra);
    for (const o of e.options) for (const a of [o.flag, ...(o.aliases || [])]) delete out[a];
    gone = gone.filter(r => r !== id);
    if (typeof x === 'number' && id !== 'kvType' && carries(e, id, x)) out = expand({ [id]: e }, { ...out, [`@${id}`]: x });
  }
  return { values: out, cleared: gone };
}
// Values with "@role" keys ({ "@context": 32768 }, as features and tests may give them) turned into the engine's own
// flags. A role value replaces whatever its flags held; a role this engine cannot take is left out.
function expand(resolved, values) {
  const keys = Object.keys(values || {}).filter(k => k.startsWith('@'));
  if (!keys.length) return values || {};
  const out = Object.fromEntries(Object.entries(values).filter(([k]) => !k.startsWith('@')));
  for (const k of keys) {
    const id = k.slice(1); const e = resolved && resolved[id]; const f = toFlags(e, id, values[k]);
    if (!f) continue;
    for (const o of e.options) for (const a of [o.flag, ...(o.aliases || [])]) delete out[a];
    Object.assign(out, f);
  }
  return out;
}

// The model's shared load settings laid over what lib/startsettings.js remembers for a start (the whole rule is there,
// and in spec section 26). sheet (given for this start, used whole), last, engineDefault: { values, extra } or null;
// loads: { context: 32768, … } (shared roles only); keep: the shared roles this model has a value of its own for on this
// engine, which stands above the shared one.
// A load setting is used only where it carries (see carries) and where the extra arguments do not give its flag.
// Gives { values, extra, from: 'sheet'|'last'|'default'|'none', fromLoads: [role ids the load settings decided] }.
function prepare({ resolved, sheet = null, loads = null, last = null, engineDefault = null, keep = [] } = {}) {
  if (sheet) return { values: { ...(sheet.values || {}) }, extra: sheet.extra || '', from: 'sheet', fromLoads: [] };
  const base = last || engineDefault || null;
  const from = last ? 'last' : engineDefault ? 'default' : 'none';
  let values = { ...((base && base.values) || {}) }; const fromLoads = [];
  for (const id of SHARED) {
    const v = loads && loads[id]; if (v === undefined || v === null || v === '' || keep.includes(id)) continue;
    const e = resolved && resolved[id]; if (!carries(e, id, v) || inExtra(e, base && base.extra)) continue;
    values = expand({ [id]: e }, { ...values, [`@${id}`]: v }); fromLoads.push(id);
  }
  return { values, extra: (base && base.extra) || '', from, fromLoads };
}
// The model's load settings after a start or a save on an engine: the shared roles this engine offers take the values
// given for them; the others keep theirs, so a setting this engine does not have is not lost.
// cleared: the roles whose row showed a value when the sheet opened and that the user emptied, or changed to a value
// that does not carry ("0" for the model's own limit). Only those take the model's setting out: a row that was empty
// all along, a start from run history, or a caller that does not say, never deletes one.
function merge(resolved, loads, values, cleared = []) {
  const out = {};
  for (const id of SHARED) if (loads && loads[id] !== undefined && loads[id] !== null && loads[id] !== '') out[id] = loads[id];
  const now = fromValues(resolved, values);
  for (const id of SHARED) {
    const e = resolved && resolved[id]; if (!e || e.state !== 'option' || e.carry === false) continue;
    if (now[id] !== undefined) out[id] = now[id];
    else if (Array.isArray(cleared) && cleared.includes(id)) delete out[id];
  }
  return out;
}
// Before a model has load settings of its own: the role values found in its remembered starts (config.launches),
// newest first per role. Shown as starting values; nothing is written until the user starts or saves.
// starts: [{ resolved, values, at }].
function derive(starts) {
  const out = {};
  for (const s of [...(starts || [])].sort((a, b) => (+b.at || 0) - (+a.at || 0))) {
    const v = fromValues(s.resolved, s.values || {});
    for (const [k, x] of Object.entries(v)) if (out[k] === undefined) out[k] = x;
  }
  return out;
}
// The model's load settings this engine does not take, each with the reason, so the start sheet says so before the
// start ("Requests at once: not offered by Project Maya, so it is not sent").
function notApplied(resolved, loads, engineName) {
  const out = [];
  for (const id of SHARED) {
    const v = loads && loads[id]; if (v === undefined || v === null || v === '') continue;
    const e = (resolved && resolved[id]) || { state: 'none' }; const label = ROLES.find(r => r.id === id).label;
    if (carries(e, id, v)) continue;
    const why = e.state === 'option' && e.carry === false && e.why ? e.why.replace(/\.$/, '')
      : e.state === 'option' && e.carry === false && id === 'kvType' ? `RoundHouse cannot tell whether ${engineName}'s values mean the same`
      : e.state === 'option' && e.carry === false ? `RoundHouse cannot tell whether ${engineName} counts it the same way`
      : e.state === 'option' && id !== 'kvType' ? `${v} is a value that means something else on each engine`
      : e.state === 'option' ? `${engineName} has no value for "${v}"`
      : e.state === 'setting' ? `${engineName} takes it from its own settings for this model`
      : e.state === 'service' ? `${engineName} sets it itself, for all its models`
      : e.state === 'unsure' ? `RoundHouse cannot tell which of ${engineName}'s settings it is`
      : `not offered by ${engineName}`;
    out.push({ role: id, label, value: v, why, text: `${label}: ${why}, so it is not sent.` });
  }
  return out;
}

module.exports = { ROLES, IDS, EXTRA_IDS, SHARED, GPU, NAMES, LABELS, KV_WORDS, checkPlugin, checkReadback, resolve, extra, anyKnown, toFlags, carries, numberIn, extraValue, inExtra, withExtra, fromValues, expand, prepare, merge, derive, notApplied, norm };
