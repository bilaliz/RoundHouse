// The four ready-made presets of every engine (spec section 40): what each gives for a model here and now, for the
// window and for every way of starting. The rules are in lib/startpresets.js and lib/fit.js; this gathers what they need.
//   GET /api/engines/<id>/presets?model=<id>&running=<instance>
//     -> { presets: [{ id, label, say, values, from, depends, rules, memory, source?, unless?, fill, each? }], keeps, chosen, model }
//   fill: what the settings sheet shows when it is chosen (its values, over what the engine and the model already have for
//   the settings it leaves alone). running: the model's own memory counts as free, since a restart stops it first.
//   each: without a model, what the settings left empty become for the models here, those for pictures and video too on
//   an engine that makes them: { flag: [{ id, name, value }] }.
//   Choosing is done with the sheet's own Save or Start: { "preset": { "id", "shown", "level" } } beside its values.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const startpresets = require('../startpresets');
const startsettings = require('../startsettings');
const hardware = require('../hardware');
const modelsetup = require('../modelsetup');
const { unlessOf } = require('../startpresets/field');
const { compute, cardFor, ruledOut } = require('../../public/features/estimate-sum.js');
const { shapeOf } = require('./estimate');

const DAY = 86400000, MB = 1048576;
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);

module.exports = ctx => {
  // ---- the model's own page ----
  const DIR = path.join(ctx.DATA, 'cards'); const busy = new Map(); const pages = new Map();
  const trim = () => { try { const all = fs.readdirSync(DIR).map(f => path.join(DIR, f)).map(f => ({ f, at: fs.statSync(f).mtimeMs })).sort((a, b) => b.at - a.at); for (const x of all.slice(200)) fs.unlinkSync(x.f); } catch { /* none kept */ } };
  function beside(model) {
    if (!model.file) return null;
    let dir = model.file; try { if (!fs.statSync(dir).isDirectory()) { if (!model.repo) return null; dir = path.dirname(dir); } } catch { return null; }   // (a file alone in a shared folder: a README there may be about anything)
    try { const f = path.join(dir, 'README.md'); const fd = fs.openSync(f, 'r'); try { const b = Buffer.alloc(Math.min(fs.fstatSync(fd).size, 512 * 1024)); fs.readSync(fd, b, 0, b.length, 0); return b.toString('utf8'); } finally { fs.closeSync(fd); } } catch { return null; }
  }
  // Kept a week; one that could not be read (offline) is asked for again after ten minutes. Waits at most "wait" ms, so a
  // settings sheet and a start never hang on it: a page that comes later is there the next time.
  async function pageOf(model, wait, ask = true) {
    const hf = model.repo && /^[\w.-]+\/[\w.-]+$/.test(model.repo) && model.source === 'Hugging Face' ? model.repo : null; const url = hf ? `https://huggingface.co/${hf}` : null;
    const own = beside(model); if (own) return { text: own, url };
    if (!hf) return null;
    const have = pages.get(hf); if (have && Date.now() < have.until) return have.text ? { text: have.text, url } : null;
    const file = path.join(DIR, `${crypto.createHash('sha256').update(hf).digest('hex').slice(0, 32)}.md`);
    try { const st = fs.statSync(file); if (Date.now() - st.mtimeMs < 7 * DAY) { const text = fs.readFileSync(file, 'utf8'); pages.set(hf, { text, until: st.mtimeMs + 7 * DAY }); return text ? { text, url } : null; } } catch { /* not kept */ }
    if (!ask) return null;
    if (!busy.has(hf)) busy.set(hf, ctx.hub.card(hf).then(t => { const text = t || ''; pages.set(hf, { text, until: Date.now() + 7 * DAY }); try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(`${file}.tmp`, text); fs.renameSync(`${file}.tmp`, file); trim(); } catch { /* read again next time */ } return text; },
      () => { let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { /* never read */ } pages.set(hf, { text, until: Date.now() + 600000 }); return text; }).finally(() => busy.delete(hf)));
    let t; const text = await Promise.race([busy.get(hf), new Promise(r => { t = setTimeout(() => r(null), wait); })]); clearTimeout(t);
    return text ? { text, url } : null;
  }

  // ---- the graphics cards this engine can use, and what is free on them ----
  async function cardsFor(m, hw) {
    const makers = m.hardware && m.hardware.gpu ? [].concat(m.hardware.gpu).map(x => String(x).toLowerCase()) : null; const may = v => !makers || makers.includes(v);
    const list = (await ctx.gpus(true)).filter(g => may(g.vendor || 'nvidia')).map(g => ({ totalMb: g.totalMb, freeMb: Math.max(0, g.freeMb ?? g.totalMb - g.usedMb) }));
    if (list.length || !hw) return list;
    // a card whose free memory no program tells (AMD, Intel): its size is known, so nearly all of it is counted on
    return (hw.gpus || []).filter(g => g.vendor && g.vendor !== 'nvidia' && g.vendor !== 'apple' && may(g.vendor) && !g.capped && g.vramMb >= (g.unified ? 16384 : 4096)).map(g => ({ totalMb: g.vramMb, freeMb: Math.round(g.vramMb * 0.9), guessed: true }));
  }
  const perf = () => { const f = (ctx.features() || []).find(x => x.name === 'perf'); return f && f.store ? f.store : null; };
  function runsOf(m, model) {
    const s = perf(); if (!s || m.kind === 'service') return [];
    const out = [];
    for (const r of s.list()) {
      if (r.engine !== m.id || r.model !== model.id) continue;
      let full; try { full = s.read(r.id); } catch { full = null; } if (!full) continue;
      out.push({ ok: !!r.readyAt, oom: !!(r.failure && r.failure.kind === 'out-of-memory'), measured: !r.shared && r.readyAt && r.vramBaseMb != null && r.peakVramMb > 0 ? r.peakVramMb * MB : null,
        freeMb: r.vramTotalMb != null && r.vramBaseMb != null ? r.vramTotalMb - r.vramBaseMb : null, values: full.values || {}, extra: full.extra || '' });
      if (out.length >= 12) break;
    }
    return out;
  }

  // The context and cache type an engine's own settings file gives this model (PolyStrata's terminal/strata-<model>.json,
  // spec section 27): { context, kv }, { missing: true } while the model is not set up yet, or null when it has none.
  function setupOf(m, model) {
    const spec = m.kind === 'service' || !model ? null : modelsetup.specOf(m); const items = spec && spec.settings && spec.settings.items;
    if (!Array.isArray(items) || !items.some(i => i && i.key === 'context')) return null;
    try {
      const exe = ctx.engines.resolveExe(m, ctx.config.engines[m.id]); if (!exe) return null; const opts = { models: ctx.lib().models, roots: ctx.config.roots };
      const s = modelsetup.settingsFor(m, exe, model, opts); if (!s) return modelsetup.readiness(m, exe, model, { ...opts, quick: true }).state === 'needs-setup' ? { missing: true } : null;
      const of = key => (s.items.find(i => i.key === key) || {}).value; const context = Number(of('context'));
      return { context: context > 0 ? context : null, kv: typeof of('kv') === 'string' ? of('kv') : null };
    } catch { return null; }
  }

  function free(cards, ram, used) {
    let left = used.card || 0; for (const c of cards) { const x = Math.min(left, c.totalMb - c.freeMb); if (x > 0) { c.freeMb += x; left -= x; } }
    ram.freeMb = Math.min(ram.totalMb, ram.freeMb + (used.ram || 0));
  }
  // What a running model holds, in MB, for load on demand: { card, ram }, as its run measured when it ran alone, else by the
  // sum; null when neither can be told.
  async function holds(inst) {
    try { const r = perf() && perf().read(inst.id); if (r && !r.shared && r.peakVramMb > 0) return { card: r.peakVramMb, ram: r.ramMb || 0 }; } catch { /* no figures */ }
    const m = ctx.manifestOf(inst.engine), model = ctx.lib().models.find(x => x.id === inst.model); if (!m || !model) return null;
    const o = await ctx.readingOf(m, ctx.engines.resolveExe(m, ctx.config.engines[m.id])); const cards = await cardsFor(m, null); if (!cards.length) return null;
    // counted against empty cards: what was free when it started is not known any more
    const e = startpresets.build({ m, options: o.options, resolved: ctx.rolesOf(m, o.options), model, shape: shapeOf(model), cards: cards.map(c => ({ ...c, freeMb: c.totalMb })), ram: ctx.ram(), setup: setupOf(m, model) }).needs(inst.values || {}, inst.extra || '');
    return e && { card: e.kind === 'cpu' ? 0 : Math.round(e.need / MB), ram: e.kind === 'cpu' ? Math.round(e.need / MB) : 0 };
  }
  // What a start with these settings needs now (lib/startpresets.js "needs"), or null without a graphics card that tells
  // what is free on it.
  async function needs(m, model, o, { values, extra }, gone = []) {
    if (!(await cardsFor(m, null)).length) return null;
    return (await build(m, model, o, { gone, wait: 1500, ask: false })).needs(values, extra);
  }

  // What the presets give for this engine, and for this model when one is named. o: a reading of the engine's settings
  // (with the featured floor); running: an instance that is stopped before the start; gone: what others that would be
  // stopped hold, as holds() gives it, counted as free. own: gives what was set by hand, { values, extra }, from the presets:
  // a cache type among it stands over theirs, so they are worked out again with it.
  async function build(m, model, o, { running = null, gone = [], wait = 2500, ask = true, own = null } = {}) {
    const resolved = ctx.rolesOf(m, o.options); const hw = await Promise.race([hardware.get(), new Promise(r => setTimeout(() => r(hardware.now()), 4000).unref())]).catch(() => null);
    const [cards, page] = await Promise.all([cardsFor(m, hw), model ? pageOf(model, wait, ask).catch(() => null) : null]);
    const ram = { ...ctx.ram() }; const shape = model ? shapeOf(model) : null; const setup = setupOf(m, model);
    if (running && model && m.kind !== 'service') {
      let used = null; try { const r = perf() && perf().read(running.id); if (r && !r.shared) used = { card: r.peakVramMb, ram: r.ramMb }; } catch { /* no figures */ }
      if (!used || used.card == null) { const st = { values: running.values || {}, extra: running.extra || '', options: o.options }; const e = compute({ model, shape, st, setup, card: cardFor(cards, st), ram }); used = e.onGpu ? { card: Math.round((e.reserve || e.need) / MB), ram: Math.round((e.cpuPart || 0) / MB) } : { card: 0, ram: Math.round(e.need / MB) }; }
      free(cards, ram, used);
    }
    for (const x of gone) free(cards, ram, x);
    const cpu = { real: (hw && hw.cpu && hw.cpu.physical) || null, fast: (hw && hw.cpu && hw.cpu.fast) || null, threads: (hw && hw.cpu && hw.cpu.cores) || null };
    const all = { m, options: o.options, resolved, model, shape, cards, ram, cpu, runs: model ? runsOf(m, model) : [], card: page, setup };
    const b = startpresets.build(all); if (!own || !model) return b;
    const mine = own(b.presets, resolved); return Object.keys(b.cacheSet(mine)).length ? startpresets.build({ ...all, own: mine }) : b;
  }
  // What the chosen preset gives now, for startsettings.settle: { id, values, rules } or null when none is chosen.
  // ask: false asks no website for the model's page (for a look at many models, not a start).
  async function current(m, model, o, { ask = true, gone = [] } = {}) {
    const c = startsettings.choiceOf(ctx.config, m.id, model && model.id); if (!c || !startpresets.has(o.options)) return null;
    // what this start gets that is not the preset's
    const own = (presets, resolved) => {
      const s = startsettings.settle({ config: ctx.config, engine: m.id, model: model.id, resolved, loads: (ctx.config.loads || {})[model.id], o, preset: presets.find(x => x.id === c.id) });
      return { values: Object.fromEntries(Object.entries(s.values).filter(([k]) => !s.preset.flags.includes(k))), extra: s.extra };
    };
    const p = (await build(m, model, o, { wait: 1500, ask, gone, own: c.id === 'best' ? own : null })).presets.find(x => x.id === c.id);
    // for a model, settle holds them against its own settings too
    return { ...p, ...(model ? {} : { values: startsettings.beside(p.values, p.unless, startsettings.engineOf(ctx.config, m.id) || {}) }), level: c.level, left: c.left };
  }
  // The choice a sheet sent, with what it gives now: null (it said nothing), { id: null } (none), or
  // { id, shown, rules, inherited, unless, now }. opts.given: { values, extra } it is laid under; what cannot stand beside them is left out.
  async function asked(sent, m, model, o, opts) {
    if (sent === undefined || sent === null) return null;
    if (!plain(sent) || !startsettings.READY.includes(sent.id) || !startpresets.has(o.options)) return { id: null };
    const shown = Object.fromEntries(Object.entries(plain(sent.shown) ? sent.shown : {}).slice(0, 400).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)));
    const own = opts && opts.given && sent.id === 'best' ? () => ({ values: startsettings.apart(opts.given.values, shown).own, extra: opts.given.extra }) : null;
    const p = (await build(m, model, o, { wait: 1500, ...opts, own })).presets.find(x => x.id === sent.id);
    const e = startsettings.choiceOf(ctx.config, m.id, null); const inherited = !!model && sent.level === 'engine' && !!e && e.id === sent.id;
    return { id: sent.id, shown, rules: p.rules, inherited, unless: p.unless, now: opts && opts.given ? startsettings.beside(p.values, p.unless, { values: startsettings.apart(opts.given.values, shown).own, extra: opts.given.extra }) : p.values };
  }
  // For an engine as a whole: what each preset gives the models here for the settings it leaves empty, so the sheet can show
  // the numbers and not only the engine's own default. { <preset>: { <flag>: [{ id, name, value }] } }. It asks no website,
  // and stops after a moment in a very large library.
  async function eachOf(m, o, presets) {
    const out = Object.fromEntries(presets.map(p => [p.id, {}])); const until = Date.now() + 2000; const media = startpresets.makesMedia(m, o.options);
    for (const x of ctx.lib().models) {
      if (Date.now() > until) break;
      if (['projector', 'embedding'].includes(x.category) || (x.category === 'media' && !media)) continue;
      let b; try { if (!ctx.engines.runsOn(m, x)) continue; b = await build(m, x, o, { ask: false }); } catch { continue; }
      for (const p of b.presets) { const own = presets.find(y => y.id === p.id).values;
        for (const [flag, value] of Object.entries(p.values)) if (own[flag] === undefined) (out[p.id][flag] = out[p.id][flag] || []).push({ id: x.id, name: x.name, value }); }
    }
    return out;
  }
  // what the settings sheet shows when a preset is chosen there
  function fill(m, model, o, p) {
    if (!model) return { values: { ...p.values }, extra: null };
    const own = startsettings.engineOf(ctx.config, m.id) || { values: {}, extra: '' };
    const config = { defaults: { [m.id]: own }, launches: { [`${m.id}::${model.id}`]: { values: {}, extra: own.extra, base: own, preset: p.id } } };
    const s = startsettings.settle({ config, engine: m.id, model: model.id, resolved: ctx.rolesOf(m, o.options), loads: (ctx.config.loads || {})[model.id], o, preset: p });
    return { values: s.values, extra: s.extra };
  }

  // What of a preset's values (shown) cannot stand beside the settings given, by flag: for a change to a model that runs.
  const outOf = (m, id, options, shown, given) => { const no = ruledOut(unlessOf(m.presets, id, options), given); return Object.keys(shown || {}).filter(k => k in no && startsettings.same((given.values || {})[k], shown[k])); };

  ctx.startPresets = { build, current, asked, outOf, holds, needs, LABELS: startpresets.LABELS };
  return {
    api: async ({ p, M, url, res }) => {
      if (p[0] !== 'engines' || p[2] !== 'presets' || p[3] || M !== 'GET') return false;
      const m = ctx.manifestOf(p[1]); if (!m) { ctx.fail(res, 404, 'That engine is not in the list.'); return true; }
      const id = url.searchParams.get('model'); const model = id ? ctx.lib().models.find(x => x.id === id) : null;
      if (id && !model) { ctx.fail(res, 404, 'That model is no longer in the library.'); return true; }
      const o = await ctx.readingOf(m, ctx.engines.resolveExe(m, ctx.config.engines[m.id]));
      if (!startpresets.has(o.options)) { ctx.send(res, 200, { presets: [], keeps: [], chosen: null, model: id || null }); return true; }
      const rid = url.searchParams.get('running'); const running = rid ? ctx.runner.get(rid) : null;
      const { needs: _, cacheSet: _c, ...b } = await build(m, model, o, { running }); const each = model ? null : await eachOf(m, o, b.presets); const c = startsettings.choiceOf(ctx.config, m.id, model && model.id);
      ctx.send(res, 200, { ...b, presets: b.presets.map(x => ({ ...x, fill: fill(m, model, o, x), ...(each ? { each: each[x.id] } : {}) })), chosen: c ? { id: c.id, level: c.level } : null, engineChoice: (startsettings.choiceOf(ctx.config, m.id, null) || {}).id || null, model: id || null });
      return true;
    },
  };
};
