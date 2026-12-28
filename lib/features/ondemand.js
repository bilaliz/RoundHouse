// Load on demand: a request to the shared /v1 address that names a model nobody is running starts it, waits until it is
// ready, and then carries on. Models started this way are stopped again after a while with no requests.
// An alias (config.presets.aliases, made in Settings) names a list of presets and models: the first one running answers,
// else they are started in order until one gets ready; if the chosen one fails before its answer begins, the gateway
// sends the request on to the next (req.sbFallback, docs/FEATURES.md). A model this feature started gets the same
// plan B with the next engine in the priority order.
//   GET  /api/ondemand        { enabled, idleMinutes }
//   POST /api/ondemand        { enabled?, idleMinutes? }
// Settings live in config.ondemand; which running models it started is kept in data/ondemand/started.json, so a
// restart of RoundHouse (which keeps models running) still knows which ones to stop when idle.
'use strict';
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const store = require('./presets/store');
const { GOAL } = require('../fit');

const OWNER = 'roundhouse-on-demand';
const ALIAS = 'roundhouse-alias';

module.exports = ctx => {
  const S = store(ctx);
  const DIR = path.join(ctx.DATA, 'ondemand');
  const FILE = path.join(DIR, 'started.json');
  const cfg = () => {
    const c = ctx.config.ondemand && typeof ctx.config.ondemand === 'object' ? ctx.config.ondemand : (ctx.config.ondemand = {});
    if (typeof c.enabled !== 'boolean') c.enabled = true;
    if (!Number.isFinite(c.idleMinutes) || c.idleMinutes < 0) c.idleMinutes = 15;
    return c;
  };
  const mine = new Map();     // instance id -> { lastUse, startedAt, model, engine, via }   (started on demand)
  const lastUse = new Map();  // instance id -> time of the last request, for every model
  const active = new Map();   // instance id -> requests in flight
  const pending = new Map();  // model id -> Promise<instance> while it loads
  const save = () => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(Object.fromEntries(mine), null, 1)); } catch (e) { console.error(`Load on demand: ${e.message}`); } };
  const live = i => i && (i.status === 'starting' || i.status === 'ready');
  const log = t => console.log(`Load on demand: ${t}`);
  const oops = (res, code, message, type, extra = {}) => ctx.send(res, code, { error: { message, type, param: 'model', code: extra.code || null } });

  // A ready instance the core will pick for this name by itself (its own lookup: alias, model name, service's name).
  const answering = (wanted, ready) => ready.find(i => i.alias === wanted) || ready.find(i => i.modelName === wanted) || ready.find(i => i.serviceModel && i.serviceModel === wanted);

  // Room on the graphics cards: stop the least recently used models this feature started, until the new one gets what it would
  // get without them. What it needs is the sum the start sheet and the presets use, with its context and on every card the
  // engine uses. A model that shrinks itself to fit (a preset, llama.cpp's own fitting) is not left with less of it on the
  // card, or less than 32K of context, while an idle one could go. A model the user started, or one a service such as
  // Ollama holds, is never stopped; nor is one that holds nothing on the cards.
  const GB = n => `${(n / 1073741824).toFixed(1)} GB`;
  const settled = ({ now, alone }) => now.fits && now.onCard >= alone.onCard - 0.02 && (now.ctx == null || alone.ctx == null || now.ctx >= Math.min(alone.ctx, GOAL));
  async function makeRoom(plan, model) {
    for (let round = 0; round < 8; round++) {
      const idle = [...mine.entries()].map(([id, m]) => ({ id, m, inst: ctx.runner.get(id) }))
        .filter(v => v.inst && v.inst.status === 'ready' && v.inst.kind !== 'service' && !(active.get(v.id) > 0))
        .sort((a, b) => (lastUse.get(a.id) || a.m.lastUse || 0) - (lastUse.get(b.id) || b.m.lastUse || 0));
      let r; try { r = await ctx.roomFor({ engine: plan.engine, model: model.id, values: plan.values, extra: plan.extra, pinned: !!plan.preset, idle: idle.map(v => v.inst) }); }
      catch (e) { log(`could not work out the memory ${model.name} needs (${e.message}), so it starts as it is.`); return; }
      if (!r || r.alone.kind === 'cpu' || settled(r)) return;                 // no card to look at, not for the card, or room enough
      const v = idle.find((x, i) => !r.holds[i] || r.holds[i].card > 0);
      if (!v) { if (!r.now.fits) log(`${model.name} needs about ${GB(r.now.need)} of graphics memory and ${GB(r.now.free)} is free. Nothing started on demand is left to stop, so it starts anyway.`); return; }
      if (active.get(v.id) > 0) continue;                                      // asked something meanwhile
      log(`stopping ${v.inst.modelName} (least recently used) to make room for ${model.name}`);
      await ctx.stopModel(v.id, { by: 'roundhouse', why: 'make-room' }).catch(() => {});
      mine.delete(v.id); save();
      await new Promise(r => setTimeout(r, 2500));                             // the driver hands the memory back
    }
  }

  // A model started with settings nobody chose for it (plan.auto): add its vision projector when the library has one
  // that surely belongs to it and the engine takes one, as the start sheet would. Never when the user turned it off.
  async function withProjector(plan, model, m) {
    if (!plan.auto || model.format !== 'gguf' || model.category !== 'chat') return plan;
    try {
      const v = (ctx.features() || []).find(f => f.name === 'vision'); if (!v || !v.match) return plan;
      if (((ctx.config.vision || {}).off || []).includes(model.id)) return plan;
      const pick = v.match(model).pick; if (!pick || !pick.sure) return plan;
      const exe = ctx.engines.resolveExe(m, (ctx.config.engines || {})[m.id]); if (!exe) return plan;
      const o = await Promise.race([ctx.engines.options(m, exe), new Promise(r => setTimeout(() => r(null), 20000))]);
      const all = ((o && o.options) || []).filter(x => x.type === 'path' && /mmproj|projector/i.test(x.flag) && !/url|device|tts|wav/i.test(x.flag));
      const opt = all.find(x => x.flag === '--mmproj') || all[0]; if (!opt || plan.values[opt.flag]) return plan;
      return { ...plan, values: { ...plan.values, [opt.flag]: pick.file }, label: `${plan.label}, with its vision projector` };
    } catch { return plan; }
  }

  // Start one model for a plan, once: a second request for the same model waits on the first one's start.
  function ensure(plan, model) {
    if (pending.has(model.id)) return pending.get(model.id);
    const job = (async () => {
      const m = ctx.manifestOf(plan.engine);
      if (!m) throw Object.assign(new Error(`The engine "${plan.engine}" chosen for ${model.name} is no longer in RoundHouse. Choose another default for this model.`), { status: 503 });
      const ms = Math.min(((m.ready && +m.ready.timeoutSec) || 600) * 1000, 3600000);
      let inst = ctx.runner.list().find(i => i.model === model.id && i.engine === plan.engine && live(i));
      if (!inst) {
        plan = await withProjector(plan, model, m);
        await makeRoom(plan, model);
        log(`starting ${model.name} on ${m.name} with ${plan.label}`);
        try { inst = await ctx.startModel({ engine: plan.engine, model: model.id, values: plan.values, extra: plan.extra, by: 'ondemand', pinned: !!plan.preset }); }
        catch (e) { throw Object.assign(new Error(`RoundHouse could not start ${model.name} on ${m.name}: ${e.message}`), { status: 503 }); }
        mine.set(inst.id, { lastUse: Date.now(), startedAt: Date.now(), model: model.id, engine: plan.engine, via: plan.label }); lastUse.set(inst.id, Date.now()); save();
      }
      const ok = await ctx.waitReady(inst.id, ms);
      const now = ctx.runner.get(inst.id);
      if (!ok) {
        if (now && now.status === 'starting' && mine.has(inst.id)) { await ctx.stopModel(inst.id, { by: 'roundhouse', why: 'not-ready-in-time' }).catch(() => {}); mine.delete(inst.id); save(); }
        const why = now && now.reason ? ` ${now.reason}` : now && now.status === 'starting' ? ` It was still loading after ${Math.round(ms / 60000)} minutes, so it was stopped.` : '';
        throw Object.assign(new Error(`${model.name} did not become ready on ${m.name}.${why}`), { status: 503 });
      }
      return now;
    })();
    pending.set(model.id, job);
    job.finally(() => pending.delete(model.id)).catch(() => {});
    return job;
  }

  // Try each way to start the model in priority order; the first engine that gets it ready wins. Only a start that fails
  // moves on to the next engine: a model that is merely slow is waited for.
  async function ensureAny(plans, model) {
    const why = [];
    for (const plan of plans) {
      try { return await ensure(plan, model); }
      catch (e) { why.push(e.message); if (plans.length > 1) log(`${e.message} Trying the next engine.`); }
    }
    throw Object.assign(new Error(why.length > 1 ? `${model.name} could not be started on any of its ${why.length} engines. ${why.join(' ')}` : why[0] || `${model.name} could not be started.`), { status: 503 });
  }

  // Hand the request on with the model named as the running instance knows it (for preset names and "engine/model").
  // The way the request came in (req.via) and its plan B (req.sbFallback) go along with it.
  // An upload (multipart form, speech to text) keeps its own body with only its "model" field changed.
  function forward(req, res, url, parsed, alias) {
    const type = String(req.headers['content-type'] || '');
    let buf;
    if (/^multipart\/form-data/i.test(type) && req.sbBody) {
      const text = req.sbBody.toString('latin1');
      const swapped = text.replace(/(name="model"\r?\n(?:[^\r\n]+\r?\n)*\r?\n)[^\r\n]*/, (m, head) => head + Buffer.from(String(alias), 'utf8').toString('latin1'));
      buf = Buffer.from(swapped, 'latin1');
    } else buf = Buffer.from(JSON.stringify({ ...parsed, model: alias }));
    const fake = Readable.from([buf], { objectMode: false });
    fake.headers = { ...req.headers, 'content-length': String(buf.length) }; fake.method = req.method; fake.url = req.url;
    fake.via = req.via; fake.sbKey = req.sbKey; fake.sbBody = buf; fake.socket = req.socket;
    if (req.sbFallback) fake.sbFallback = req.sbFallback;
    return ctx.gateway(fake, res, url);
  }

  // ---- aliases: a name that stands for a list of presets and models, tried in order ----
  // The ready instance that can answer for one entry: the model on the entry's own engine, else on any engine.
  const runningFor = (t, ready) => (t.model ? ready.find(i => i.model === t.model.id && t.plans && i.engine === t.plans[0].engine) || ready.find(i => i.model === t.model.id) : null) || null;
  // The first entry that is running answers. If none is, the entries are started in order until one gets ready.
  async function pickForAlias(r) {
    const T = r.targets; const ready = ctx.runner.list().filter(i => i.status === 'ready');
    for (let k = 0; k < T.length; k++) { const inst = runningFor(T[k], ready); if (inst) return { inst, k }; }
    if (!cfg().enabled) throw Object.assign(new Error(`None of the models for "${r.alias.name}" is running, and load on demand is off. Start one of them in RoundHouse, or turn on load on demand.`), { status: 503 });
    const why = [];
    for (let k = 0; k < T.length; k++) {
      const t = T[k];
      if (t.error) { why.push(`${t.label}: ${t.error}`); continue; }
      try { return { inst: await ensureAny(t.plans, t.model), k }; }
      catch (e) { why.push(e.message); if (k < T.length - 1) log(`"${r.alias.name}": ${e.message} Trying its next entry.`); }
    }
    throw Object.assign(new Error(T.length ? `None of the entries of "${r.alias.name}" could be started. ${why.join(' ')}` : `The alias "${r.alias.name}" has no models in it. Add one in RoundHouse's Settings.`), { status: 503 });
  }
  // Plan B for a request through an alias: the next entry after the one that failed, started if need be.
  const aliasFallback = (r, k, failed) => async why => {
    for (let j = k + 1; j < r.targets.length; j++) {
      const t = r.targets[j]; if (t.error) continue;
      let inst = runningFor(t, ctx.runner.list().filter(i => i.status === 'ready' && i.id !== failed.id));
      const plans = t.plans.filter(p => !(p.engine === failed.engine && t.model.id === failed.model));   // not the copy that just failed
      if (!inst && cfg().enabled && plans.length) { try { inst = await ensureAny(plans, t.model); } catch (e) { log(`"${r.alias.name}": ${e.message}`); continue; } }
      if (!inst || inst.id === failed.id) continue;
      log(`"${r.alias.name}": ${failed.modelName} on ${failed.engineName} ${why}, so the request went to ${t.label} on ${inst.engineName} instead`);
      if (mine.has(inst.id)) lastUse.set(inst.id, Date.now());
      return inst.alias;
    }
    return null;
  };
  // Plan B for a model this feature started: the same model on the next engine in the priority order.
  const engineFallback = (plans, model, failed) => async why => {
    const rest = plans.filter(p => p.engine !== failed.engine);
    for (const plan of rest) {
      try { const inst = await ensure(plan, model); log(`${model.name} on ${failed.engineName} ${why}, so the request went to ${inst.engineName} instead`); return inst.alias; }
      catch (e) { log(e.message); }
    }
    return null;
  };

  // Stop idle models this feature started.
  function sweep() {
    const mins = cfg().idleMinutes; let changed = false;
    for (const [id, m] of mine) {
      const inst = ctx.runner.get(id);
      if (!live(inst)) { mine.delete(id); changed = true; continue; }
      if (!mins || inst.status !== 'ready' || active.get(id) > 0) continue;
      const last = Math.max(lastUse.get(id) || 0, m.lastUse || 0, inst.readyAt || 0);
      if (Date.now() - last >= mins * 60000) {
        log(`stopping ${inst.modelName}: no requests for ${mins} minute${mins === 1 ? '' : 's'}`);
        mine.delete(id); changed = true; ctx.stopModel(id, { by: 'roundhouse', why: 'idle' }).catch(e => console.error(`Load on demand: ${e.message}`));
      }
    }
    if (changed) save();
  }
  let timer = null;

  return {
    withProjector,                                                             // for a start from a coding tool (lib/features/codingtools.js)
    ready: async () => {
      try { for (const [id, m] of Object.entries(JSON.parse(fs.readFileSync(FILE, 'utf8')))) if (live(ctx.runner.get(id))) mine.set(id, m); } catch { /* none yet */ }
      save();
      timer = setInterval(sweep, 10000); timer.unref();
    },
    quit: async () => { clearInterval(timer); },

    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'ondemand') return;
      const c = cfg();
      if (M === 'POST') {
        if ('enabled' in body) c.enabled = !!body.enabled;
        if ('idleMinutes' in body) {
          const n = Number(body.idleMinutes);
          if (!Number.isFinite(n) || n < 0 || n > 10080) { ctx.fail(res, 400, 'Choose a number of minutes from 0 to 10080. 0 means never.'); return true; }
          c.idleMinutes = Math.round(n);
        }
        ctx.saveConfig();
      }
      ctx.send(res, 200, { enabled: c.enabled, idleMinutes: c.idleMinutes }); return true;
    },

    beforeRoute: async ({ req, res, url, parsed, wanted }) => {
      if (typeof wanted !== 'string' || !wanted.trim()) return;
      const enabled = cfg().enabled;
      const ready = ctx.runner.list().filter(i => i.status === 'ready');
      const now = answering(wanted, ready);
      if (now) {                                                               // running under this name already
        if (enabled && !req.sbFallback && mine.has(now.id)) { const r = S.resolve(wanted); const model = r && r.plans && S.model(now.model); if (model && r.plans.some(p => p.engine !== now.engine)) req.sbFallback = engineFallback(r.plans, model, now); }
        return;
      }
      const r = S.resolve(wanted);
      if (r && r.alias) {
        let got;
        try { got = await pickForAlias(r); }
        catch (e) { if (!res.headersSent && !res.destroyed) oops(res, e.status || 503, e.message, 'roundhouse_start_failed', { code: 'model_not_ready' }); return true; }
        if (res.destroyed || res.writableEnded) return true;
        if (mine.has(got.inst.id)) lastUse.set(got.inst.id, Date.now());
        if (!req.sbFallback) req.sbFallback = aliasFallback(r, got.k, got.inst);
        await forward(req, res, url, parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}, got.inst.alias);
        return true;
      }
      if (!enabled || !r) return;                                              // a name RoundHouse does not know: the core answers
      if (r.error) { oops(res, 404, r.error, 'invalid_request_error', { code: 'model_not_found' }); return true; }
      const model = S.model(r.plan.model);
      if (!model) { oops(res, 404, `The model for "${wanted}" is no longer in the library.`, 'invalid_request_error', { code: 'model_not_found' }); return true; }
      // the model may be running already, on the planned engine or another: use that
      let inst = ready.find(i => i.model === model.id && i.engine === r.plan.engine) || ready.find(i => i.model === model.id);
      if (!inst) {
        const starting = ctx.runner.list().find(i => i.model === model.id && i.status === 'starting');
        try {
          if (starting && !pending.has(model.id)) { const ok = await ctx.waitReady(starting.id, 600000); inst = ok ? ctx.runner.get(starting.id) : null; if (!inst) throw Object.assign(new Error(`${model.name} was starting but did not become ready.`), { status: 503 }); }
          else inst = await ensureAny(r.plans && r.plans.length ? r.plans : [r.plan], model);
        } catch (e) { if (!res.headersSent && !res.destroyed) oops(res, e.status || 503, e.message, 'roundhouse_start_failed', { code: 'model_not_ready' }); return true; }
      }
      if (res.destroyed || res.writableEnded) return true;                     // the app gave up while it loaded
      if (mine.has(inst.id)) lastUse.set(inst.id, Date.now());
      if (!req.sbFallback && mine.has(inst.id) && r.plans && r.plans.some(p => p.engine !== inst.engine)) req.sbFallback = engineFallback(r.plans, model, inst);
      if (wanted === inst.alias || wanted === inst.modelName || (inst.serviceModel && wanted === inst.serviceModel)) return;   // the core finds it now
      await forward(req, res, url, parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}, inst.alias);
      return true;
    },

    listModels: async readyInstances => {
      const aliases = S.P().aliases;
      if (!cfg().enabled && !aliases.length) return null;
      const out = readyInstances.map(i => ({ id: i.alias, object: 'model', created: Math.floor(i.startedAt / 1000), owned_by: i.engine }));
      const seen = new Set(out.map(o => o.id.toLowerCase()));
      const now = Math.floor(Date.now() / 1000);
      // aliases: always while load on demand is on, else only those with an entry running
      for (const a of aliases) {
        if (seen.has(a.name.toLowerCase())) continue;
        if (!cfg().enabled) { const r = S.resolve(a.name); if (!r || !r.targets.some(t => runningFor(t, readyInstances))) continue; }
        seen.add(a.name.toLowerCase()); out.push({ id: a.name, object: 'model', created: Math.floor((a.at || Date.now()) / 1000), owned_by: ALIAS });
      }
      if (!cfg().enabled) return out;
      const runningModels = new Set(ctx.runner.list().filter(live).map(i => i.model));
      for (const s of S.startable()) {
        if (runningModels.has(s.model.id) || seen.has(s.name.toLowerCase())) continue;
        seen.add(s.name.toLowerCase()); out.push({ id: s.name, object: 'model', created: now, owned_by: OWNER });
      }
      for (const p of S.P().items) {                                           // presets an app can ask for by name
        if (seen.has(p.name.toLowerCase())) continue;
        const r = S.resolve(p.name, true); if (!r || !r.plan) continue;
        seen.add(p.name.toLowerCase()); out.push({ id: p.name, object: 'model', created: now, owned_by: OWNER });
      }
      return out;
    },

    requestStarted: r => { lastUse.set(r.instance, Date.now()); active.set(r.instance, (active.get(r.instance) || 0) + 1); if (mine.has(r.instance)) mine.get(r.instance).lastUse = Date.now(); },
    afterRequest: r => { lastUse.set(r.instance, Date.now()); active.set(r.instance, Math.max(0, (active.get(r.instance) || 1) - 1)); if (mine.has(r.instance)) mine.get(r.instance).lastUse = Date.now(); },

    status: () => {
      const c = cfg();
      return { enabled: c.enabled, idleMinutes: c.idleMinutes,
        started: Object.fromEntries([...mine].map(([id, m]) => [id, { lastUse: Math.max(lastUse.get(id) || 0, m.lastUse || 0), via: m.via, busy: active.get(id) || 0 }])),
        loading: [...pending.keys()] };
    },
  };
};
