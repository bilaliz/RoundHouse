// Load on demand: a request to the shared /v1 address that names a model nobody is running starts it, waits until it is
// ready, and then carries on. Models started this way are stopped again after a while with no requests.
// An alias (config.presets.aliases, made in Settings) names a list of presets and models: the first one running answers,
// else they are started in order until one gets ready; if the chosen one fails before its answer begins, the gateway
// sends the request on to the next (req.sbFallback, docs/FEATURES.md). A model this feature started gets the same
// plan B with the next engine in the priority order. An engine that failed for a model is set aside for it for a while:
// tried last, never refused (docs/FEATURES.md, "Set aside").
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
  const owed = new Map();     // instance id -> when it got ready: the request it was started for is about to come
  const moving = new Map();   // instance id -> requests that failed there and wait for another model (still counted in active)
  const busy = id => (active.get(id) || 0) - (moving.get(id) || 0) > 0 || Date.now() - (owed.get(id) || 0) < 3000;
  // One model at a time: what a model that is loading will take cannot be seen yet, so two that make room at the same
  // moment would both count the same free memory and overfill the card.
  // A model started here that got a much smaller context than it could have, because the card was full at that moment, is
  // started again once there is room: in a pause, or, when there is none for a minute, by letting new requests wait for it.
  const growing = new Map(), grownAt = new Map();            // instance id -> { model, job }; engine|model -> when it was last tried
  let line = Promise.resolve(); const inTurn = fn => { const p = line.then(fn); line = p.catch(() => {}); return p; };
  const save = () => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(Object.fromEntries(mine), null, 1)); } catch (e) { console.error(`Load on demand: ${e.message}`); } };
  const live = i => i && (i.status === 'starting' || i.status === 'ready');
  const log = t => console.log(`Load on demand: ${t}`);
  const oops = (res, code, message, type, extra = {}) => ctx.send(res, code, { error: { message, type, param: 'model', code: extra.code || null } });

  // A ready instance the core will pick for this name by itself (its own lookup: alias, model name, service's name).
  const answering = (wanted, ready) => ready.find(i => i.alias === wanted) || ready.find(i => i.modelName === wanted) || ready.find(i => i.serviceModel && i.serviceModel === wanted);

  // ---- set aside ----
  // What failed, by engine and model: { kind: 'answer' | 'start', n, at, until, why }. A failed start is kept for the preset it
  // was started with too, since another preset may well fit. It only changes the order things are tried in, so a wrong note
  // costs no one an answer. Written from real requests and starts alone: nothing is ever started or asked to find out.
  // In memory: a restart of RoundHouse forgets it.
  const aside = new Map(); const now = ctx.now || Date.now;
  const FIRST_MIN = { answer: 1, start: 10 }, MOST_MIN = 60;
  const pair = x => `${x.engine}|${x.modelId || x.model}`, startKey = p => `${pair(p)}|${(p.preset && p.preset.id) || ''}`;
  const isAside = key => { const e = aside.get(key); return !!e && now() < e.until; };
  const planAside = p => isAside(pair(p)) || isAside(startKey(p));
  function setAside(key, kind, why, name) {
    const n = ((aside.get(key) || {}).n || 0) + 1, mins = Math.min(MOST_MIN, FIRST_MIN[kind] * 2 ** (n - 1));
    aside.set(key, { kind, n, at: now(), until: now() + mins * 60000, why }); log(`${name} is set aside for ${mins} minute${mins === 1 ? '' : 's'}: ${why}. Others are tried first.`);
  }
  function restore(key, name) { if (aside.delete(key) && name) log(`${name} answers again.`); }

  // Room on the graphics cards: stop the least recently used models this feature started, until the new one gets what it would
  // get without them. What it needs is the sum the start sheet and the presets use, with its context and on every card the
  // engine uses. A model that shrinks itself to fit (a preset, llama.cpp's own fitting) is not left with less of it on the
  // card, or less than 32K of context, while an idle one could go. A model the user started, or one a service such as
  // Ollama holds, is never stopped; nor is one that holds nothing on the cards. leaving: the instance whose failed request is
  // being sent on to this model; it goes first when it has no other request. One that is answering is waited for, for a while.
  const GB = n => `${(n / 1073741824).toFixed(1)} GB`;
  const WAIT = { none: 600000, less: 60000 };                                  // for one that is answering: when there is no room at all, or only less than there could be
  const settled = ({ now, alone }) => now.fits && now.onCard >= alone.onCard - 0.02 && (now.ctx == null || alone.ctx == null || now.ctx >= Math.min(alone.ctx, GOAL));
  async function makeRoom(plan, model, leaving) {
    const from = Date.now(); let said = false; if (ctx.atRest) await ctx.atRest();
    for (const i of ctx.runner.list().filter(i => i.status === 'starting' && i.kind !== 'service')) await ctx.waitReady(i.id, 120000).catch(() => {});   // one a person started just now
    for (let round = 0; round < 8;) {
      const all = [...mine.entries()].map(([id, m]) => ({ id, m, inst: ctx.runner.get(id) }))
        .filter(v => v.inst && v.inst.status === 'ready' && v.inst.kind !== 'service')
        .sort((a, b) => (b.id === leaving) - (a.id === leaving) || (lastUse.get(a.id) || a.m.lastUse || 0) - (lastUse.get(b.id) || b.m.lastUse || 0));
      let r; try { r = await ctx.roomFor({ engine: plan.engine, model: model.id, values: plan.values, extra: plan.extra, pinned: !!plan.preset, idle: all.map(v => v.inst) }); }
      catch (e) { log(`could not work out the memory ${model.name} needs (${e.message}), so it starts as it is.`); return; }
      if (!r || r.alone.kind === 'cpu' || settled(r)) return;                 // no card to look at, not for the card, or room enough
      const onCard = all.filter((x, i) => !r.holds[i] || r.holds[i].card > 0), v = onCard.find(x => !busy(x.id));
      if (!v && onCard.length && Date.now() - from < (r.now.fits ? WAIT.less : WAIT.none)) {
        if (!said) { said = true; log(`${model.name} waits until ${onCard.map(x => x.inst.modelName).join(' or ')} has answered, to have room on the card`); }
        await new Promise(r => setTimeout(r, 300)); continue;
      }
      if (!v) { if (!r.now.fits) log(`${model.name} needs about ${GB(r.now.need)} of graphics memory and ${GB(r.now.free)} is free. Nothing started on demand is left to stop, so it starts anyway.`); return; }
      round++;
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

  const whileMoving = (id, job) => { if (!id) return job; moving.set(id, (moving.get(id) || 0) + 1); return job.finally(() => { const n = moving.get(id) - 1; if (n > 0) moving.set(id, n); else moving.delete(id); }); };
  // Start one model for a plan, once: a second request for the same model waits on the first one's start.
  function ensure(plan, model, leaving) {
    if (pending.has(model.id)) return whileMoving(leaving, pending.get(model.id));
    const job = (async () => {
      const m = ctx.manifestOf(plan.engine);
      if (!m) throw Object.assign(new Error(`The engine "${plan.engine}" chosen for ${model.name} is no longer in RoundHouse. Choose another default for this model.`), { status: 503 });
      const ms = Math.min(((m.ready && +m.ready.timeoutSec) || 600) * 1000, 3600000);
      let inst = ctx.runner.list().find(i => i.model === model.id && i.engine === plan.engine && live(i));
      let ok;
      if (!inst) ok = await inTurn(async () => {
        inst = ctx.runner.list().find(i => i.model === model.id && i.engine === plan.engine && live(i)); if (inst) return ctx.waitReady(inst.id, ms);
        plan = await withProjector(plan, model, m);
        await makeRoom(plan, model, leaving);
        log(`starting ${model.name} on ${m.name} with ${plan.label}`);
        try { inst = await ctx.startModel({ engine: plan.engine, model: model.id, values: plan.values, extra: plan.extra, by: 'ondemand', pinned: !!plan.preset }); }
        catch (e) { throw Object.assign(new Error(`RoundHouse could not start ${model.name} on ${m.name}: ${e.message}`), { status: 503 }); }
        mine.set(inst.id, { lastUse: Date.now(), startedAt: Date.now(), model: model.id, engine: plan.engine, via: plan.label, ...(plan.preset ? {} : { plan: { engine: plan.engine, values: plan.values, extra: plan.extra, label: plan.label } }) }); lastUse.set(inst.id, Date.now()); save();
        const up = await ctx.waitReady(inst.id, ms); if (up) owed.set(inst.id, Date.now()); return up;
      }); else ok = await ctx.waitReady(inst.id, ms);
      const now = ctx.runner.get(inst.id);
      if (!ok) {
        if (now && now.status === 'starting' && mine.has(inst.id)) { await ctx.stopModel(inst.id, { by: 'roundhouse', why: 'not-ready-in-time' }).catch(() => {}); mine.delete(inst.id); save(); }
        const byPerson = !now || (now.stopWhy && now.stopWhy.why !== 'not-ready-in-time');
        if (byPerson) throw Object.assign(new Error(`${model.name} was stopped while it was loading.`), { status: 503, stopped: true });
        setAside(startKey(plan), 'start', 'it did not start', `${model.name} on ${m.name}`);
        const why = now && now.reason ? ` ${now.reason}` : now && now.status === 'starting' ? ` It was still loading after ${Math.round(ms / 60000)} minutes, so it was stopped.` : '';
        throw Object.assign(new Error(`${model.name} did not become ready on ${m.name}.${why}`), { status: 503 });
      }
      restore(startKey(plan));
      return now;
    })();
    pending.set(model.id, job);
    job.finally(() => pending.delete(model.id)).catch(() => {});
    return whileMoving(leaving, job);
  }

  // Try each way to start the model in priority order, those set aside last; the first engine that gets it ready wins. Only a
  // start that fails moves on to the next engine: a model that is merely slow is waited for, and one a person stops is not
  // started somewhere else. tried: the keys of what one request has used up, added to here.
  async function ensureAny(plans, model, { tried = null, leaving = null } = {}) {
    const why = [];
    for (const plan of [...plans.filter(p => !planAside(p)), ...plans.filter(planAside)]) {
      try { return await ensure(plan, model, leaving); }
      catch (e) { if (e.stopped) throw e; if (tried) tried.add(startKey(plan)); why.push(e.message); if (plans.length > 1) log(`${e.message} Trying the next engine.`); }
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
    if (req.sbAlias) fake.sbAlias = req.sbAlias;
    return ctx.gateway(fake, res, url);
  }

  // ---- aliases: a name that stands for a list of presets and models, tried in order ----
  // The ready instance that can answer for one entry: the model on the entry's own engine, else on any engine.
  const runningFor = (t, ready) => (t.model ? ready.find(i => i.model === t.model.id && t.plans && i.engine === t.plans[0].engine) || ready.find(i => i.model === t.model.id) : null) || null;
  // The first entry that is running answers. If none is, the entries are started in order until one gets ready. What is set
  // aside comes after all of that: first what runs, then what can be started.
  async function pickForAlias(r) {
    const T = r.targets; const why = [];
    for (const last of [false, true]) {
      const ready = ctx.runner.list().filter(i => i.status === 'ready' && isAside(pair(i)) === last);
      for (let k = 0; k < T.length; k++) { const inst = runningFor(T[k], ready); if (inst) return { inst, k }; }
      if (!cfg().enabled) continue;
      for (let k = 0; k < T.length; k++) {
        const t = T[k];
        if (t.error) { if (!last) why.push(`${t.label}: ${t.error}`); continue; }
        const plans = t.plans.filter(p => planAside(p) === last); if (!plans.length) continue;
        try { return { inst: await ensureAny(plans, t.model), k }; }
        catch (e) { if (e.stopped) throw e; why.push(e.message); if (k < T.length - 1) log(`"${r.alias.name}": ${e.message} Trying its next entry.`); }
      }
    }
    if (!cfg().enabled) throw Object.assign(new Error(`None of the models for "${r.alias.name}" is running, and load on demand is off. Start one of them in RoundHouse, or turn on load on demand.`), { status: 503 });
    throw Object.assign(new Error(T.length ? `None of the entries of "${r.alias.name}" could be started. ${why.join(' ')}` : `The alias "${r.alias.name}" has no models in it. Add one in RoundHouse's Settings.`), { status: 503 });
  }
  // Plan B for one request (req.sbFallback). Each call gives the next model that can take it, until everything was tried
  // once: for an alias the entries after the one that failed, then those before it; for a model on its own, its other
  // engines. What is set aside comes last. Each is started if need be.
  function planB(targets, failed, alias = null) {
    const tried = new Set([pair(failed)]); let last = failed; const used = p => tried.has(pair(p)) || tried.has(startKey(p));
    return async why => {
      for (const late of [false, true]) for (const t of targets) {
        if (t.error) continue;
        let inst = runningFor(t, ctx.runner.list().filter(i => i.status === 'ready' && !tried.has(pair(i)) && isAside(pair(i)) === late));
        const plans = t.plans.filter(p => !used(p) && planAside(p) === late);
        if (!inst && cfg().enabled && plans.length) {
          try { inst = await ensureAny(plans, t.model, { tried, leaving: last.id }); }
          catch (e) { log(alias ? `"${alias}": ${e.message}` : e.message); if (e.stopped) return null; continue; }
        }
        if (!inst || tried.has(pair(inst))) continue;
        log(`${alias ? `"${alias}": ` : ''}${last.modelName} on ${last.engineName} ${why}, so the request went to ${t.label} on ${inst.engineName} instead`);
        tried.add(pair(inst)); last = inst; if (mine.has(inst.id)) lastUse.set(inst.id, Date.now());
        return inst.alias;
      }
      return null;
    };
  }
  const aliasPlanB = (r, k, failed) => planB([...r.targets.slice(k + 1), ...r.targets.slice(0, k + 1)], failed, r.alias.name);
  const enginePlanB = (plans, model, failed) => planB([{ label: model.name, model, plans }], failed);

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
  async function grow() {
    if (!cfg().enabled || growing.size || pending.size) return;
    for (const [id, m] of [...mine]) {
      const inst = ctx.runner.get(id), has = inst && inst.asked && inst.asked.context, model = S.model(m.model); if (!m.plan || !model || !has || has >= GOAL || inst.status !== 'ready' || inst.kind === 'service') continue;
      if (now() - (grownAt.get(pair(m)) || 0) < 600000) continue;                                    // not again and again when something else keeps taking the room
      const r = await ctx.roomFor({ engine: m.engine, model: m.model, values: m.plan.values, extra: m.plan.extra, pinned: false, idle: [inst] }).catch(() => null);
      const could = r && r.holds[0] && r.alone.ctx ? Math.min(r.alone.ctx, GOAL) : 0;
      if (could < has * 1.5) { m.small = 0; continue; }
      m.small = (m.small || 0) + 1; if (m.small < 2) continue;                                       // seen twice, so not a moment's gap
      if ((busy(id) || Date.now() - (lastUse.get(id) || 0) < 5000) && m.small < 6) continue;
      grownAt.set(pair(m), now()); const k = n => `${Math.round(n / 1024)}K`;
      const job = (async () => {
        const until = Date.now() + 90000; while (busy(id) && Date.now() < until) await new Promise(r => setTimeout(r, 200));
        if (busy(id)) { log(`${inst.modelName} has only ${k(has)} of context and could have ${k(could)}, but its answers take too long to start it again now.`); return null; }
        await new Promise(r => setTimeout(r, 300)); if (busy(id) || ctx.runner.get(id) !== inst || inst.status !== 'ready') return null;
        log(`${inst.modelName} started with ${k(has)} of context while the card was full. There is room for ${k(could)} now, so it starts again.`);
        await ctx.stopModel(id, { by: 'roundhouse', why: 'grow' }); mine.delete(id); save();
        return ensure(m.plan, model);
      })().catch(e => { log(e.message); return null; });
      growing.set(id, { model: m.model, job }); await job; growing.delete(id); return;
    }
  }
  // the new instance, for a request to a model that is being started again
  async function grown(wanted) {
    for (const g of growing.values()) {
      const at = ctx.runner.list().find(i => i.model === g.model && (i.alias === wanted || i.modelName === wanted)); const r = at ? null : S.resolve(wanted);
      if (at || (r && r.plan && r.plan.model === g.model)) return g.job;
    }
    return null;
  }
  let timer = null;

  return {
    grow,
    withProjector,                                                             // for a start from a coding tool (lib/features/codingtools.js)
    ready: async () => {
      try { for (const [id, m] of Object.entries(JSON.parse(fs.readFileSync(FILE, 'utf8')))) if (live(ctx.runner.get(id))) mine.set(id, m); } catch { /* none yet */ }
      save();
      timer = setInterval(() => { sweep(); grow().catch(e => console.error(`Load on demand: ${e.message}`)); }, +process.env.ROUNDHOUSE_SWEEP_MS || 10000); timer.unref();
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
      if (growing.size) { const n = await grown(wanted); if (res.destroyed || res.writableEnded) return true; if (n) { lastUse.set(n.id, Date.now()); await forward(req, res, url, parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}, n.alias); return true; } }
      const ready = ctx.runner.list().filter(i => i.status === 'ready');
      const now = answering(wanted, ready);
      if (now) {                                                               // running under this name already
        if (!enabled || req.sbFallback || !mine.has(now.id)) return;
        const r = S.resolve(wanted), model = r && r.plans && S.model(now.model); if (!model || !r.plans.some(p => p.engine !== now.engine)) return;
        // it failed a moment ago, and the same model runs on another engine too: that one answers for now
        const other = isAside(pair(now)) ? ready.find(i => i.model === now.model && i.engine !== now.engine && !isAside(pair(i))) : null;
        req.sbFallback = enginePlanB(r.plans, model, other || now);
        if (other) { await forward(req, res, url, parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}, other.alias); return true; }
        return;
      }
      const r = S.resolve(wanted);
      if (r && r.alias) {
        let got;
        try { got = await pickForAlias(r); }
        catch (e) { if (!res.headersSent && !res.destroyed) oops(res, e.status || 503, e.message, 'roundhouse_start_failed', { code: 'model_not_ready' }); return true; }
        if (res.destroyed || res.writableEnded) return true;
        if (mine.has(got.inst.id)) lastUse.set(got.inst.id, Date.now());
        if (!req.sbFallback) req.sbFallback = aliasPlanB(r, got.k, got.inst);
        req.sbAlias = r.alias.name;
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
      if (!req.sbFallback && mine.has(inst.id) && r.plans && r.plans.some(p => p.engine !== inst.engine)) req.sbFallback = enginePlanB(r.plans, model, inst);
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

    requestStarted: r => { owed.delete(r.instance); lastUse.set(r.instance, Date.now()); active.set(r.instance, (active.get(r.instance) || 0) + 1); if (mine.has(r.instance)) mine.get(r.instance).lastUse = Date.now(); },
    afterRequest: r => {
      lastUse.set(r.instance, Date.now()); active.set(r.instance, Math.max(0, (active.get(r.instance) || 1) - 1)); if (mine.has(r.instance)) mine.get(r.instance).lastUse = Date.now();
      if (!r.modelId) return;                                                 // a video, or a request RoundHouse made up itself
      const name = `${r.model} on ${(ctx.manifestOf(r.engine) || {}).name || r.engine}`; const inst = ctx.runner.get(r.instance);
      if (r.fault && !(inst && inst.stopWhy)) setAside(pair(r), 'answer', r.fault === 'cut' ? 'its answer broke off' : 'it could not be reached', name);
      if (!(r.status >= 200 && r.status < 400)) return;
      // An engine that answered an error is to blame only when another one then answered the same request: else the request
      // may be. "Not implemented" says what an engine cannot do, not that it is broken.
      for (const t of r.tried || []) if (t.status >= 500 && t.status !== 501) setAside(pair(t), 'answer', `it answered ${t.status}`, t.name);
      const e = r.whole && aside.get(pair(r)); if (e && r.startedAt >= e.at) restore(pair(r), name);
    },
    // a person who starts it themselves wants it used
    started: (inst, { by }) => { if (by === 'user') for (const k of [...aside.keys()]) if (k === pair(inst) || k.startsWith(`${pair(inst)}|`)) aside.delete(k); },

    status: () => {
      const c = cfg();
      return { enabled: c.enabled, idleMinutes: c.idleMinutes,
        started: Object.fromEntries([...mine].map(([id, m]) => [id, { lastUse: Math.max(lastUse.get(id) || 0, m.lastUse || 0), via: m.via, busy: active.get(id) || 0 }])),
        loading: [...pending.keys()],
        aside: [...aside].filter(([k]) => isAside(k)).map(([k, e]) => { const [engine, model] = k.split('|'); return { engine, model, kind: e.kind, why: e.why, until: e.until }; }) };
    },
  };
};
