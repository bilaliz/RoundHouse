'use strict';
// The plug-in field "presets" (spec section 40): what an engine adds to the four ready-made presets, and the check of it.
// RoundHouse fills the settings that have a role (section 28) by itself for every engine, so a plug-in lists only its
// other settings, or a role's where the ordinary rule would give a value the engine refuses.
const IDS = ['recommended', 'maximum', 'minimum', 'best'];
const LABELS = { recommended: "Creator's recommendation", maximum: 'Maximum', minimum: 'Minimum', best: 'Best for this computer' };
const OF = ['model.context', 'model.layers', 'cpu.cores', 'cpu.threads', 'gpu.count', 'context'];
const OFFLOAD = ['auto', 'layers', 'experts', 'none'];
const RESERVE = ['share', 'none'];

const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && !!v.trim() && v.length <= 600 && !/[\u0000-\u001f]/.test(v);
const norm = f => String(f).replace(/^-+/, '').replace(/=$/, '').toLowerCase().replace(/[_.]+/g, '-');

// The kinds of setting no preset ever sets, by name and by what the engine itself says about it. One place: the check of
// a plug-in, the presets worked out for an engine nobody wrote anything for, and the test of the shipped plug-ins.
const NEVER = [
  [/(^|-)(host|hostname|port|ports|listen|bind|address|addr|url|uri|uds|socket|origins?|cors|endpoint|root-path|api-prefix|proxy)(-|$)/, 'an address or a port'],
  [/(^|-)(api-?keys?|keys?-file|password|passwd|secret|auth|credentials?|ssl|tls|certs?|certfile|keyfile)(-|$)|(hf|access|auth|api|admin|hub)-token$/, 'a key or a password'],
  [/^(alias|name|served-model-name|model-name|served-name|model-alias)$/, 'a name'],
  [/(^|-)(logs?|logging|loglevel|verbose|verbosity|debug|debugmode|trace|tracing|otlp|metrics?|telemetry|analytics|usage-stats|crash-dump|profiler?|profiling)(-|$)/, 'logging or telemetry'],
  [/(^|-)(file|files|path|paths|dir|dirs|directory|folder|folders)$/, 'a file or a folder'],
  [/remote-code|(^|-)(unsafe|insecure|dangerous|dangerously|untrusted|no-sandbox|disable-safe|allow-credentials|trust)(-|$)/, 'something that lowers security or runs code that comes with a model'],
  [/(^|-)(license|licence|eula|agree|tos)(-|$)|accept-(terms|license|licence)/, 'an agreement to a licence'],
];
const SAID = /\b(experimental|unsafe|deprecated|insecure|dangerous|untrusted|not recommended)\b/i;
// Why a preset may not set this, or null. o: the engine's own entry for the setting, where it is known.
function forbidden(flag, o) {
  for (const f of [flag, ...((o && o.aliases) || [])]) { const hit = /^-\w$/.test(f) ? null : NEVER.find(([re]) => re.test(norm(f))); if (hit) return hit[1]; }
  if (o && o.type === 'path') return 'a file or a folder';
  const said = o && SAID.exec(`${o.desc || ''} ${o.section || ''}`);
  return said ? `something its makers call ${said[1].toLowerCase()}` : null;
}

function checkValue(v) {
  if (v === null || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? null : 'must be an ordinary number';
  if (typeof v === 'string') return v.trim() && v.length <= 400 && !/[\u0000-\u001f]/.test(v) ? null : 'must be a short text on one line';
  if (!plain(v)) return 'must be a text, a number, true, false, null (leave it alone) or { "of": … }';
  if (!OF.includes(v.of)) return `has "of": ${JSON.stringify(v.of)}, which must be one of ${OF.join(', ')}`;
  const bad = Object.keys(v).find(k => !['of', 'times', 'min', 'max'].includes(k)); if (bad) return `has "${bad}", which RoundHouse does not know. Beside "of" it takes "times", "min" and "max"`;
  for (const k of ['times', 'min', 'max']) if (v[k] != null && !(typeof v[k] === 'number' && Number.isFinite(v[k]) && (k !== 'times' || v[k] > 0))) return `has a "${k}" that must be ${k === 'times' ? 'a number above 0' : 'a number'}`;
  if (v.min != null && v.max != null && v.min > v.max) return 'has a "min" above its "max"';
  return null;
}

const FIELDS = { recommended: ['values', 'source', 'checked', 'say', 'why'], maximum: ['values', 'say'], minimum: ['values', 'say'], best: ['values', 'offload', 'reserve', 'say'] };
// Gives the reason the field is wrong, in plain words that follow `Its "presets" `, or null. m: the plug-in.
function check(p, m = {}) {
  if (!plain(p)) return `must be an object with ${IDS.map(x => `"${x}"`).join(', ')}.`;
  const other = Object.keys(p).find(k => !IDS.includes(k)); if (other) return `has "${other}", which is not a preset. The presets are ${IDS.join(', ')}.`;
  const listed = [...(Array.isArray(m.options) ? m.options : []), ...(Array.isArray(m.featured) ? m.featured : [])].filter(o => o && typeof o.flag === 'string');
  const managed = new Set(Array.isArray(m.managed) ? m.managed : []);
  for (const id of IDS) {
    const e = p[id]; if (e === undefined) continue;
    if (!plain(e)) return `"${id}" must be an object, such as { "values": { "--flag": 4 } }.`;
    const strange = Object.keys(e).find(k => !FIELDS[id].includes(k)); if (strange) return `"${id}" has "${strange}", which RoundHouse does not know. It takes ${FIELDS[id].join(', ')}.`;
    if (e.say != null && !text(e.say)) return `"${id}": "say" must be one plain sentence.`;
    if (id === 'recommended') {
      if (e.checked == null || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.checked)) || Number.isNaN(Date.parse(e.checked))) return '"recommended" needs "checked": the day somebody read it at its source, such as "2026-12-21".';
      if ((e.why != null) === (e.values != null)) return '"recommended" needs either "values" with the page they are from ("source"), or "why": one plain sentence saying its makers publish none.';
      if (e.why != null && !text(e.why)) return '"recommended": "why" must be one plain sentence.';
      if (e.why != null && e.source != null) return '"recommended" has "source", which goes with "values".';
      if (e.values != null && !(typeof e.source === 'string' && e.source.length <= 500 && /^https:\/\/[^\s"<>]+$/.test(e.source))) return '"recommended" needs "source": the https address of the page where its makers recommend these values.';
    }
    if (id === 'best') {
      if (e.offload != null && !OFFLOAD.includes(e.offload)) return `"best": "offload" must be one of ${OFFLOAD.join(', ')}: what the engine does with a model larger than the graphics card.`;
      if (e.reserve != null && !RESERVE.includes(e.reserve)) return `"best": "reserve" must be "share" (it sets aside a share of the graphics card at start) or "none".`;
    }
    if (e.values == null) continue;
    if (!plain(e.values)) return `"${id}": "values" must be an object, such as { "--flag": 4 }.`;
    if (Object.keys(e.values).length > 60) return `"${id}" has more than 60 values.`;
    for (const [flag, v] of Object.entries(e.values)) {
      const o = listed.find(x => x.flag === flag || (x.aliases || []).includes(flag));
      if (!(o || /^-{1,2}[A-Za-z0-9][\w.-]*=?$/.test(flag) || (m.kind === 'service' && /^[A-Za-z0-9][\w.-]*$/.test(flag)))) return `"${id}" sets "${flag}", which must be one of the engine's own settings as its help writes it, such as "--ctx-size".`;
      const why = checkValue(v); if (why) return `"${id}": the value of "${flag}" ${why}.`;
      if (v === null) continue;
      if (managed.has(flag)) return `"${id}" sets "${flag}", which RoundHouse fills in itself.`;
      const no = forbidden(flag, o); if (no) return `"${id}" sets "${flag}". A preset never sets ${no}.`;
    }
  }
  return null;
}

// What a plug-in's presets get wrong against the engine's own list of settings: every flag must be in it, and every plain
// value must be one the engine takes. Gives sentences (empty: all right).
function against(p, options) {
  const out = []; const { problem } = require('../startsettings');
  for (const id of IDS) for (const [flag, v] of Object.entries((p && p[id] && p[id].values) || {})) {
    const o = (options || []).find(x => x.flag === flag || (x.aliases || []).includes(flag));
    if (!o) { out.push(`"${id}" sets "${flag}", which the engine's own list of settings does not have.`); continue; }
    if (v === null) continue;
    const no = forbidden(o.flag, o); if (no) { out.push(`"${id}" sets "${flag}". A preset never sets ${no}.`); continue; }
    if (plain(v)) { if (o.type === 'bool' || o.choices) out.push(`"${id}" gives "${flag}" a number, which it does not take.`); continue; }
    const why = problem(o, v); if (why) out.push(`"${id}": ${why}`);
  }
  return out;
}

module.exports = { IDS, LABELS, OF, OFFLOAD, RESERVE, check, against, forbidden, norm };
