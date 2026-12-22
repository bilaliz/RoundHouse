'use strict';
// Section 41 over everything RoundHouse knows: every recorded help and every plug-in's own options. Every setting that
// takes a number offers a list of sensible length, in order, inside the known limits, with the default in it. An engine
// or a help text added later is walked too, with nothing to add here. RANGES_REPORT=1 prints the count of each rule and
// the settings that only got common values, for whoever fills in the plug-ins' "ranges".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { parseHelp } = require('../../lib/helpparse');
const engines = require('../../lib/engines');
const ranges = require('../../lib/ranges');
const { num } = { num: v => { const m = String(v).match(/^(-?[\d.]+)([KMGTkmgt])?(?:i?B)?$/); return m ? +m[1] * (m[2] ? 1024 ** ('kmgt'.indexOf(m[2].toLowerCase()) + 1) : 1) : null; } };

const DIR = path.join(__dirname, '..'); const PLUG = path.join(DIR, '..', 'engines');
const plugins = Object.fromEntries(fs.readdirSync(PLUG).filter(f => f.endsWith('.json')).map(f => { const m = JSON.parse(fs.readFileSync(path.join(PLUG, f), 'utf8').replace(/^\uFEFF/, '')); return [m.id, m]; }));
const sources = {};
for (const d of ['fixtures/help', 'fixtures/addengine/help']) for (const f of fs.readdirSync(path.join(DIR, d)).filter(x => x.endsWith('.txt'))) {
  const id = f.replace(/\.txt$/, ''); const m = plugins[id] || {}; const o = parseHelp(fs.readFileSync(path.join(DIR, d, f), 'utf8'));
  sources[`${d === 'fixtures/help' ? 'help/' : ''}${id}`] = { m, options: m.id ? engines.withFeatured(m, o) : o };
}
for (const m of Object.values(plugins)) for (const on of [null, 'windows', 'linux', 'mac']) {
  if (on && !(m[on] && (m[on].options || m[on].featured || m[on].ranges))) continue;
  const eff = on ? { ...m, ...m[on] } : m; let o; try { o = engines.pluginOptions(eff); } catch { continue; }
  if (o && o.length) sources[`plug-in ${m.id}${on ? ` on ${on}` : ''}`] = { m: eff, options: o };
}
// Which token, or a list of cards or words: not an amount, so there are no steps to offer.
const NOT_AMOUNTS = o => /^<?id>?$/i.test(String(o.value || '')) || /(token-id|pad-id|role-token|turn-token|image-at)$/.test(o.flag) || /^<?list>?$/i.test(String(o.value || '')) || /: [a-z]+\d\w*(?:,| \()/.test(o.desc || '');
const machine = { threads: 24, cores: 12, coresKnown: true, fast: 8, gpus: 2, vramMb: 24463, ramMb: 65341 };
const CASES = { 'with a model and a computer': { machine, model: { context: 40960, layers: 48 } }, 'with nothing known': { machine: {}, model: {} } };

for (const [what, ctx] of Object.entries(CASES)) test(`every number setting of every engine offers sensible values, ${what}`, () => {
  const count = Object.fromEntries(ranges.RULES.map(r => [r, 0])); const common = {}; const bad = []; let n = 0;
  for (const [id, { m, options }] of Object.entries(sources)) for (const o of ranges.annotate(options, { ...ctx, ranges: m.ranges, featured: m.featured })) {
    const at = `${id} ${o.flag}`; const r = o.range;
    if (!r) { if (o.type === 'number' && !NOT_AMOUNTS(o)) bad.push(`${at}: no values`); continue; }
    n++; count[r.from]++; if (r.from === 'common') (common[id] = common[id] || []).push(o.flag);
    if (r.from === 'choices') continue;
    const all = o.typical; const scale = all.filter(x => x[2] !== 'special'); const v = scale.map(([x]) => num(x)); const show = all.map(x => x[0]).join(' ');
    if (v.some(x => x == null || !Number.isFinite(x))) bad.push(`${at}: a value is no number: ${show}`);
    if (new Set(all.map(([x]) => x)).size !== all.length) bad.push(`${at}: a value twice: ${show}`);
    // a port is no amount: the engine's own comes first, the others in order after it, and RoundHouse's own never
    const port = /port$/.test(o.flag); if (port && r.default != null && scale[0][0] !== r.default) bad.push(`${at}: does not start with its own port: ${show}`);
    if (port && v.includes(7777) && r.default !== '7777') bad.push(`${at}: offers RoundHouse's own port`);
    if (v.slice(port ? 1 : 0).some((x, i, a) => i && !(x > a[i - 1]))) bad.push(`${at}: not in order: ${show}`);
    if (v.some(x => x < r.min || x > r.max || (r.minOpen && x === r.min) || (r.maxOpen && x === r.max))) bad.push(`${at}: outside ${r.min}..${r.max}: ${show}`);
    const few = r.max != null && ['gpus', 'gpuIndex'].includes(r.why) || (r.min != null && r.max != null && r.max - r.min <= 8) || (m.ranges || {})[o.flag] || /prio|mirostat|verbos|normalize|optimization-level|ssl-cert-reqs/.test(o.flag) || /^--(main-?gpu|sdmaingpu|gpu|gpu-device|device|device-id|gpu-idx|device-ordinal)$/.test(o.flag);
    if (all.length < (few ? 1 : 6)) bad.push(`${at}: only ${all.length}: ${show}`);
    if (scale.length > (r.why === 'context' || r.unit === 'tokens' && v.includes(49152) ? 25 : 16)) bad.push(`${at}: too many, ${scale.length}: ${show}`);
    if (r.default != null && !all.some(([x, note]) => x === r.default && /default/.test(note)) && !(r.max != null && num(r.default) > r.max)) bad.push(`${at}: its default ${r.default} is not there: ${show}`);
    if ((r.min != null && !['plugin', 'help'].includes(r.minFrom)) || (r.max != null && !['plugin', 'help', 'model', 'computer'].includes(r.maxFrom))) bad.push(`${at}: calls a common value a limit`);
    if (r.min != null && !r.minOpen && !all.some(([x]) => num(x) === r.min)) bad.push(`${at}: its lowest ${r.min} is not there: ${show}`);
    if (r.max != null && !r.maxOpen && !all.some(([x]) => num(x) === r.max)) bad.push(`${at}: its highest ${r.max} is not there: ${show}`);
  }
  assert.deepStrictEqual(bad, [], `${bad.length} of ${n} settings`);
  assert.ok(n > 700, `${n} settings looked at`);
  if (process.env.RANGES_REPORT) console.log(what, n, count, ...(ctx.model.layers ? [Object.entries(common).map(([k, x]) => `${k}: ${x.join(' ')}`).join('\n')] : []));
});
