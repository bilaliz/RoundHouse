// Saved presets and each engine's default model, kept in config.presets. Shared by the presets and ondemand features.
// config.presets = { items: [{ id, name, engine, values, extra, model, note, at }], defaults: { [engineId]: { model, preset } },
//                   aliases: [{ id, name, targets: [{ kind: 'preset' | 'model', id }], at }] }
// An alias is a name an app can ask for that stands for a list of presets and models, tried in order.
'use strict';

const clean = v => String(v == null ? '' : v).trim();
const lower = v => clean(v).toLowerCase();
const aliasOf = name => String(name || '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'model';

module.exports = ctx => {
  const P = () => {
    const c = ctx.config;
    if (!c.presets || typeof c.presets !== 'object') c.presets = {};
    if (!Array.isArray(c.presets.items)) c.presets.items = [];
    if (!c.presets.defaults || typeof c.presets.defaults !== 'object') c.presets.defaults = {};
    if (!Array.isArray(c.presets.aliases)) c.presets.aliases = [];
    return c.presets;
  };
  const model = id => ctx.lib().models.find(x => x.id === id) || null;
  const preset = id => P().items.find(p => p.id === id) || null;

  // The settings to start a model with on an engine, when no preset is named: the last ones used for that model there,
  // else the engine's saved starting point, else nothing.
  function lastSettings(engine, modelId) {
    const last = (ctx.config.launches || {})[`${engine}::${modelId}`];
    if (last) return { values: { ...(last.values || {}) }, extra: last.extra || '', from: 'last' };
    const d = (ctx.config.defaults || {})[engine];
    if (d) return { values: { ...(d.values || {}) }, extra: d.extra || '', from: 'engine' };
    return { values: {}, extra: '', from: 'none' };
  }

  // What the engine's default would start: { engine, model, values, extra, preset } or null.
  function defaultPlan(engine) {
    const d = P().defaults[engine]; if (!d || !d.model) return null;
    const p = d.preset ? preset(d.preset) : null;
    const s = p ? { values: { ...p.values }, extra: p.extra || '' } : lastSettings(engine, d.model);
    return { engine, model: d.model, values: s.values, extra: s.extra, preset: p, label: p ? `preset "${p.name}"` : 'the last settings used' };
  }

  // A library model named by an app: its name, the name RoundHouse serves it as, its file name, or a service's id for it.
  function findModel(name) {
    const w = lower(name); if (!w) return null;
    const ms = ctx.lib().models.filter(m => m.category !== 'projector');
    const base = f => lower(String(f || '').split(/[\\/]/).pop().replace(/\.(gguf|basalt|bin|safetensors)$/i, ''));
    return ms.find(m => lower(m.name) === w) || ms.find(m => lower(aliasOf(m.name)) === w)
      || ms.find(m => m.file && base(m.file) === w)
      || ms.find(m => Object.values(m.services || {}).some(s => lower(s.id) === w)) || null;
  }

  // The order engines are tried in when a model could run on more than one (config.presets.priority, set in Settings).
  // Engines not in the list come after it, by name.
  function priority() {
    const set = Array.isArray(P().priority) ? P().priority.filter(x => typeof x === 'string') : [];
    const rest = ctx.engines.load().filter(m => !m.broken && !set.includes(m.id)).sort((a, b) => String(a.name).localeCompare(String(b.name))).map(m => m.id);
    return [...set, ...rest];
  }
  // Every way to start one model, best first. One plan per engine, with that engine's best settings for it: a preset made
  // for this model there, else the engine's default (when this model is it), else the settings it was last started with.
  // Engines are ordered by the priority list; within that list nothing else counts.
  function plansForModel(modelId) {
    const S = P(); const byEngine = new Map();
    const put = (engine, plan, rank) => { const have = byEngine.get(engine); if (!have || rank < have.rank) byEngine.set(engine, { ...plan, rank }); };
    for (const p of S.items.filter(x => x.model === modelId)) {
      const isDefault = S.defaults[p.engine] && S.defaults[p.engine].preset === p.id;
      put(p.engine, { engine: p.engine, model: modelId, values: { ...p.values }, extra: p.extra || '', preset: p, label: `preset "${p.name}"`, at: p.at || 0 }, isDefault ? 0 : 1);
    }
    for (const e of Object.keys(S.defaults)) if (S.defaults[e] && S.defaults[e].model === modelId) { const d = defaultPlan(e); if (d) put(e, d, 0); }
    for (const [k, v] of Object.entries(ctx.config.launches || {})) {
      const at = k.indexOf('::'); if (at < 0 || k.slice(at + 2) !== modelId) continue;
      put(k.slice(0, at), { engine: k.slice(0, at), model: modelId, values: { ...(v.values || {}) }, extra: v.extra || '', preset: null, label: 'the last settings used', at: v.at || 0 }, 2);
    }
    const order = priority(); const known = new Set(ctx.engines.load().filter(m => !m.broken).map(m => m.id));
    const told = [...byEngine.values()].filter(p => known.has(p.engine))
      .sort((a, b) => order.indexOf(a.engine) - order.indexOf(b.engine) || a.rank - b.rank || (b.at || 0) - (a.at || 0));
    // then every other installed engine that runs it, so a model nobody has set up yet still starts by name
    return [...told, ...autoPlans(modelId).filter(p => !byEngine.has(p.engine))];
  }
  // Installed engines (their check passed) that run a model, best first, each with its saved starting settings.
  // Best: the reference engine for the file type, then one that runs directly on this computer rather than inside WSL
  // or Docker, then the priority list. A model a service holds (Ollama's own models) is left to that service.
  const REFERENCE = { gguf: 'llama-cpp' };
  const inVm = exe => /^(wsl|docker)(\.exe)?$/i.test(String(exe || '').split(/[\\/]/).pop());
  function autoPlans(modelId) {
    const mdl = model(modelId); if (!mdl || mdl.category === 'projector' || mdl.category === 'media') return [];
    const order = priority(); const out = [];
    for (const m of ctx.engines.load()) {
      if (m.broken || !ctx.engines.runsOn(m, mdl)) continue;
      let exe = null; try { exe = ctx.engines.resolveExe(m, (ctx.config.engines || {})[m.id]); } catch { exe = null; }
      if (!exe) continue;
      try { if (ctx.engines.missing(m, exe)) continue; } catch { continue; }
      const d = ctx.engines.detectNow(m, exe); if (!d || !d.ok) continue;      // not checked yet, or the check failed
      if (ctx.autoHold && ctx.autoHold(m, exe, mdl)) continue;              // not run by RoundHouse yet, or not set up for this model
      const s = lastSettings(m.id, modelId);
      out.push({ engine: m.id, model: modelId, values: s.values, extra: s.extra, preset: null, auto: true, vm: inVm(exe),
        label: s.from === 'none' ? `${m.name}'s own defaults` : s.from === 'engine' ? `${m.name}'s saved starting settings` : 'the last settings used' });
    }
    const ref = REFERENCE[mdl.format];
    return out.sort((a, b) => (b.engine === ref) - (a.engine === ref) || a.vm - b.vm || order.indexOf(a.engine) - order.indexOf(b.engine));
  }
  // How to start one model when nobody said which engine: the first of plansForModel, or null.
  function planForModel(modelId) { return plansForModel(modelId)[0] || null; }
  function planForModelOld(modelId) {
    const S = P();
    const own = S.items.filter(p => p.model === modelId);
    if (own.length) {
      const p = own.find(x => S.defaults[x.engine] && S.defaults[x.engine].preset === x.id) || own.slice().sort((a, b) => (b.at || 0) - (a.at || 0))[0];
      return { engine: p.engine, model: modelId, values: { ...p.values }, extra: p.extra || '', preset: p, label: `preset "${p.name}"` };
    }
    const eng = Object.keys(S.defaults).find(e => S.defaults[e] && S.defaults[e].model === modelId);
    if (eng) return defaultPlan(eng);
    let best = null;
    for (const [k, v] of Object.entries(ctx.config.launches || {})) {
      const at = k.indexOf('::'); if (at < 0 || k.slice(at + 2) !== modelId) continue;
      if (!best || (v.at || 0) > (best.v.at || 0)) best = { engine: k.slice(0, at), v };
    }
    if (best) return { engine: best.engine, model: modelId, values: { ...(best.v.values || {}) }, extra: best.v.extra || '', preset: null, label: 'the last settings used' };
    return null;
  }

  // Why a model cannot be started by name: no installed engine whose check passed runs it.
  function noEngine(m) {
    const can = ctx.engines.load().filter(e => !e.broken && ctx.engines.runsOn(e, m)).map(e => e.name);
    const kind = String(m.format || '').toUpperCase() || 'this kind of';
    if (!can.length) return `No engine in RoundHouse runs ${kind} models like "${m.name}".`;
    // installed engines that run it but are never picked by themselves: say why, and where to start it by choice
    const held = [];
    for (const e of ctx.engines.load()) {
      if (e.broken || !ctx.engines.runsOn(e, m) || !ctx.autoHold) continue;
      let exe = null; try { exe = ctx.engines.resolveExe(e, (ctx.config.engines || {})[e.id]); } catch { exe = null; }
      const d = exe && ctx.engines.detectNow(e, exe); if (!d || !d.ok) continue;
      const why = ctx.autoHold(e, exe, m); if (why) held.push(why);
    }
    if (held.length) return `No engine RoundHouse picks by itself can run "${m.name}" right now: ${held.join('; ')}. Open RoundHouse and start it from the Models page, where you choose the engine.`;
    return `No installed engine can run "${m.name}" right now. ${can.length === 1 ? can[0] : `${can.slice(0, 3).join(', ')}${can.length > 3 ? ` and ${can.length - 3} more` : ''}`} can. Install one on the Engines page, or press Check again there if it is installed.`;
  }

  // ---- aliases ----
  const aliasItem = id => P().aliases.find(a => a.id === id) || null;
  const aliasNamed = name => { const w = lower(name); return w ? P().aliases.find(a => lower(a.name) === w) || null : null; };
  // How one entry of an alias would start: { label, model, plans } or { label, error }.
  function aliasTarget(t) {
    if (t.kind === 'preset') {
      const p = preset(t.id); if (!p) return { label: 'A preset that was deleted', error: 'That preset no longer exists.' };
      const r = resolve(p.name, true);
      return r && r.plan ? { label: `preset "${p.name}"`, model: model(r.plan.model), plans: [r.plan] } : { label: `preset "${p.name}"`, error: (r && r.error) || 'It cannot be started.' };
    }
    const m = model(t.id); if (!m) return { label: 'A model no longer in the library', error: 'That model is no longer in the library.' };
    const plans = plansForModel(m.id);
    return plans.length ? { label: m.name, model: m, plans } : { label: m.name, model: m, error: noEngine(m) };
  }
  // Whether a name is already a model's, a preset's or another alias's (an app could not tell them apart).
  function nameTaken(name, { alias: exceptAlias, preset: exceptPreset } = {}) {
    const w = lower(name); if (!w) return null;
    const m = ctx.lib().models.find(x => x.category !== 'projector' && (lower(x.name) === w || lower(aliasOf(x.name)) === w));
    if (m) return `the model "${m.name}"`;
    const p = P().items.find(x => x.id !== exceptPreset && lower(x.name) === w); if (p) return `the preset "${p.name}"`;
    const a = P().aliases.find(x => x.id !== exceptAlias && lower(x.name) === w); if (a) return `the alias "${a.name}"`;
    return null;
  }

  // Everything a request's "model" can mean. { plan } to start, { error } when it names a model nothing can start,
  // or null when it names nothing RoundHouse knows (the core then answers as usual).
  // An alias gives { alias, targets: [aliasTarget…] } in its order.
  function resolve(wanted, noAlias) {
    const w = lower(wanted); if (!w) return null;
    const S = P();
    const al = !noAlias && aliasNamed(wanted);
    if (al) return { alias: al, targets: al.targets.map(t => ({ ...t, ...aliasTarget(t) })) };
    const p = S.items.find(x => lower(x.name) === w);
    if (p) {
      const mid = p.model || (S.defaults[p.engine] && S.defaults[p.engine].model);
      const engName = (ctx.manifestOf(p.engine) || {}).name || p.engine;
      if (!mid || !model(mid)) return { error: `The preset "${p.name}" is not tied to a model, and ${engName} has no default model. Open Engines in RoundHouse and choose a default model for ${engName}.` };
      return { plan: { engine: p.engine, model: mid, values: { ...p.values }, extra: p.extra || '', preset: p, label: `preset "${p.name}"` } };
    }
    let m = findModel(wanted);
    if (m) {
      const plans = plansForModel(m.id);
      return plans.length ? { plan: plans[0], plans } : { model: m, error: noEngine(m) };
    }
    const slash = String(wanted).indexOf('/');
    if (slash > 0) {
      const en = lower(String(wanted).slice(0, slash)); const rest = String(wanted).slice(slash + 1);
      const man = ctx.engines.load().find(x => !x.broken && (lower(x.id) === en || lower(x.name) === en));
      m = man && findModel(rest);
      if (man && m) {
        const d = S.defaults[man.id];
        const own = S.items.find(x => x.engine === man.id && x.model === m.id);
        if (d && d.model === m.id) return { plan: defaultPlan(man.id) };
        if (own) return { plan: { engine: man.id, model: m.id, values: { ...own.values }, extra: own.extra || '', preset: own, label: `preset "${own.name}"` } };
        const s = lastSettings(man.id, m.id);
        return { plan: { engine: man.id, model: m.id, values: s.values, extra: s.extra, preset: null, label: s.from === 'none' ? `${man.name}'s own defaults` : 'the last settings used' } };
      }
    }
    return null;
  }

  // Library models an app could start by name now (for GET /v1/models), with the plan for each.
  function startable() {
    const out = [];
    for (const m of ctx.lib().models) { if (m.category === 'projector' || m.category === 'media') continue; const plan = planForModel(m.id); if (plan) out.push({ name: m.name, model: m, plan }); }
    return out;
  }

  return { P, model, preset, autoPlans, aliasItem, aliasNamed, aliasTarget, nameTaken, lastSettings, defaultPlan, findModel, planForModel, plansForModel, priority, resolve, startable, aliasOf, clean, lower };
};
