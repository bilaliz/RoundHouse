// A small API for the panels, plug-ins and the MCP server that show RoundHouse inside coding tools (docs/CODING-TOOLS.md):
// what is running, how much memory is left, which models are here, and starting and stopping one.
//   GET  /api/tools/summary   { app, memory, running, models }
//   POST /api/tools/start     { model: "<id or name>", engine?: "<id>", waitMs? } -> { running }
//   POST /api/tools/stop      { id } -> { ok: true }
// A model starts the way Run on the Home page starts it: the same engine, the settings it would have there. Nothing here
// installs, downloads, deletes or changes a setting; a refusal is one sentence that says what to do next.
'use strict';
const store = require('./presets/store');
const hardware = require('../hardware');
const proof = require('../proof');
const { maskText } = require('../secrets');
const { VERSION } = require('../version');
const { ctxSetting } = require('./perf');

const GB = 1024 ** 3, MB = 1048576;
const WAIT_MAX = 120000;                                    // the longest one request waits for a model to be ready
const ENDED_KEPT = 10 * 60000;                              // one that failed or stopped is listed this long
const FIT_RANK = { fits: 0, unknown: 1, partly: 2, no: 3 };
const REFERENCE = { gguf: 'llama-cpp' };
const inVm = exe => /^(wsl|docker)(\.exe)?$/i.test(String(exe || '').split(/[\\/]/).pop());
const lower = v => String(v == null ? '' : v).trim().toLowerCase();
const fault = (message, status = 409) => Object.assign(new Error(message), { status });

// How a model sits in this computer's memory: the sum of the Home page (fitOf in public/app.js), in the words of the API.
// fits: on the graphics card, or in memory when there is no card. gpu, ram: { totalMb }, or null.
function fitOf(model, gpu, ram) {
  if (!model.size) return 'unknown';
  const need = model.size + 0.8 * GB + ((model.meta && model.meta.layers) || 32) * 4096 * 8192;
  const ramTotal = ram ? ram.totalMb * MB : 0;
  if (!gpu) return !ram ? 'unknown' : need <= ramTotal * 0.8 ? 'fits' : 'no';
  const card = gpu.totalMb * MB;
  if (need <= card * 0.95) return 'fits';
  return need <= (gpu.unified ? ramTotal * 0.8 : card + ramTotal * 0.7) ? 'partly' : 'no';
}

// The engine Run on the Home page would use (pickEngine in public/app.js): the fastest measured here, else the one used
// last, else the reference engine for the file type, else one that runs directly on this computer.
// usable: [{ id, exe }], none held back; seen: this model's entry in the performance summary, or undefined.
function pickEngine(model, usable, seen) {
  if (!usable.length) return null;
  const per = (seen && seen.engines) || {}; const speed = e => (per[e.id] && per[e.id].tps != null ? per[e.id].tps : null);
  const measured = usable.filter(e => speed(e) != null).sort((a, b) => speed(b) - speed(a));
  if (measured.length > 1) return measured[0];
  return (seen && usable.find(e => e.id === seen.lastEngine)) || usable.find(e => e.id === REFERENCE[model.format]) || usable.find(e => !inVm(e.exe)) || usable[0];
}

module.exports = ctx => {
  const S = store(ctx);
  const feature = name => (ctx.features() || []).find(f => f.name === name) || null;
  const live = i => i.status === 'starting' || i.status === 'ready';
  const startable = m => !/^(projector|media)$/.test(m.category);
  const seenAll = () => { const p = feature('perf'); try { return (p && p.store && p.store.summary && p.store.summary()) || {}; } catch { return {}; } };

  // ---- which engine runs which model ----
  // Engines that are ready to use here, asked at most every 3 seconds: a status line asks for the summary all the time.
  let known = { at: 0, list: null };
  function ready(wait) {
    if (known.list && Date.now() - known.at < 3000) return known.list;
    const list = Promise.all(ctx.engines.load().filter(m => !m.broken).map(async m => {
      if (hardware.fit(m, undefined, proof.of(m.id)).ok === false) return null;        // needs hardware this computer lacks: never offered
      const ins = await ctx.installed(m, wait).catch(() => ({ found: false }));
      return ins.found ? { id: m.id, name: m.name, exe: ins.exe, m } : null;
    })).then(l => l.filter(Boolean));
    known = { at: Date.now(), list }; return list;
  }
  function choose(model, engines, seen) {
    const can = engines.filter(e => { try { return ctx.engines.runsOn(e.m, model); } catch { return false; } });
    const held = []; const usable = can.filter(e => { const why = ctx.autoHold(e.m, e.exe, model); if (why) held.push(why); return !why; });
    return { pick: pickEngine(model, usable, seen), held };
  }

  // ---- what the API shows ----
  function item(i) {
    const m = feature('metrics'); let speed = null;
    try { speed = (m && m.status().instances[i.id]) || null; } catch { /* not known */ }
    const since = i.status === 'ready' ? i.readyAt || i.startedAt : live(i) ? i.startedAt : i.endedAt || i.startedAt;
    const context = [i.reported && i.reported.context, i.asked && i.asked.context, ctxSetting(i.values)].find(n => Number.isFinite(n) && n > 0);
    const state = ['starting', 'ready', 'failed'].includes(i.status) ? i.status : 'stopped';
    return { id: i.id, model: i.modelName, modelId: i.model || null, engine: i.engineName || i.engine, engineId: i.engine, state, sinceMs: since ? Math.max(0, Date.now() - since) : null,
      tps: speed && speed.tps ? Math.round(speed.tps * 10) / 10 : null, context: context || null, name: i.alias, why: live(i) || !i.reason ? null : maskText(String(i.reason)) };
  }
  // running first; one that ended is there for a while, unless the same model has been started again since
  function running() {
    const all = ctx.runner.list(); const on = new Set(all.filter(live).map(i => i.model)); const told = new Set();
    return [...all.filter(live), ...all.filter(i => !live(i) && !on.has(i.model) && !told.has(i.model) && told.add(i.model) && Date.now() - (i.endedAt || i.startedAt || 0) < ENDED_KEPT)].map(item);
  }
  async function summary() {
    const [gpus, engines] = await Promise.all([ctx.gpus().catch(() => []), ready(400)]);
    const gpu = (gpus || [])[0] || null, ram = ctx.ram(), seen = seenAll(), on = new Set(ctx.runner.list().filter(live).map(i => i.model));
    const od = feature('ondemand'); const demand = !!(od && od.status && od.status().enabled);
    const models = await Promise.all(ctx.lib().models.filter(startable).map(async m => {
      const s = seen[m.id], { pick } = choose(m, engines, s);
      // what a start from here gives it, and what a request to /v1 that has to load it first does: that goes by its own
      // order of engines, and by presets made for the model
      const plan = demand ? S.planForModel(m.id) : null;
      const [context, onDemandContext] = await Promise.all([pick && ctx.contextFor({ engine: pick.id, model: m.id }), plan && ctx.contextFor({ ...plan, pinned: !!plan.preset })].map(x => Promise.resolve(x).catch(() => null)));
      return { at: (s && s.lastAt) || 0, id: m.id, name: m.name, engine: pick ? pick.name : null, engineId: pick ? pick.id : null, kind: m.category, sizeMb: m.size ? Math.round(m.size / MB) : null,
        fit: fitOf(m, gpu, ram), lastTps: s && s.tps != null ? s.tps : null, running: on.has(m.id),
        context: context || null, onDemandContext: onDemandContext || null, maxContext: (m.meta && m.meta.ctx) || null };
    }));
    // in the order of the Home page; what no engine here can start comes last
    models.sort((a, b) => !a.engineId - !b.engineId || (a.kind !== 'chat') - (b.kind !== 'chat') || b.at - a.at || FIT_RANK[a.fit] - FIT_RANK[b.fit] || a.name.localeCompare(b.name));
    return {
      app: { version: VERSION, url: `http://${ctx.HOST}:${ctx.PORT}` },
      memory: { gpu: gpu ? { name: gpu.name || null, usedMb: gpu.usedMb ?? null, totalMb: gpu.totalMb, busy: Number.isFinite(gpu.util) ? gpu.util : null } : null, ram: ram ? { usedMb: Math.max(0, ram.totalMb - ram.freeMb), totalMb: ram.totalMb } : null },
      running: running(), models: models.map(({ at, ...m }) => m),
    };
  }

  // ---- starting ----
  function find(wanted) {
    const w = String(wanted == null ? '' : wanted).trim();
    if (!w) throw fault('Say which model to start, by its name.', 400);
    const all = ctx.lib().models; const m = all.find(x => x.id === w) || S.findModel(w);
    if (!m) {
      const near = all.filter(x => startable(x) && lower(x.name).includes(lower(w))).slice(0, 3).map(x => `"${x.name}"`);
      throw fault(near.length ? `No model here is called "${w}". Did you mean ${near.join(' or ')}?` : `No model here is called "${w}". Open Models in RoundHouse to see the ones on this computer or to download it.`, 404);
    }
    if (m.category === 'projector') throw fault(`"${m.name}" is an add-on for another model, not a model of its own. Start the model it belongs to.`);
    if (m.category === 'media') throw fault(`"${m.name}" makes pictures, sound or video. Start it from the Models page in RoundHouse.`);
    return m;
  }
  const pending = new Map();                                // model and engine -> the start under way, so two askers share one
  async function start(model, engineId) {
    let on = ctx.runner.list().filter(i => i.model === model.id && live(i)); if (engineId) on = on.filter(i => i.engine === engineId);
    if (on.length) return (on.find(i => i.status === 'ready') || on[0]).id;
    let e;
    if (engineId) {
      const m = ctx.manifestOf(engineId); if (!m) throw fault(`No engine here has the id "${engineId}". Leave the engine out and RoundHouse picks one.`, 404);
      if (!ctx.engines.runsOn(m, model)) throw fault(`${m.name} cannot run "${model.name}". Leave the engine out and RoundHouse picks one that can.`);
      const ins = await ctx.installed(m, 30000);
      if (!ins.found) throw fault(`${m.name} is not ready to use on this computer. Open Engines in RoundHouse to install or repair it.`);
      e = { id: m.id, name: m.name, exe: ins.exe, m };           // the engine was asked for by name, so one held back is not refused
    } else {
      const { pick, held } = choose(model, await ready(15000), seenAll()[model.id]);
      if (!pick) throw fault(held.length ? `${held[0]}. Open Models in RoundHouse and start "${model.name}" there once.` : S.noEngine(model));
      e = pick;
    }
    if (fitOf(model, (await ctx.gpus().catch(() => []))[0] || null, ctx.ram()) === 'no') throw fault(`"${model.name}" is larger than this computer's memory. Choose a smaller model, or open Models in RoundHouse to start it with settings of your own.`);
    // the settings Home would use, and the vision add-on the start sheet fills in by itself
    const s = await ctx.settingsFor(e.id, model.id); const od = feature('ondemand');
    let plan = { engine: e.id, values: { ...s.values }, extra: s.extra || '', auto: true, label: '' };
    if (od && od.withProjector) plan = await od.withProjector(plan, model, e.m);
    try { return (await ctx.startModel({ engine: e.id, model: model.id, values: plan.values, extra: plan.extra, by: 'tools', pinned: false })).id; }
    catch (x) { throw fault(`${e.name} could not start "${model.name}": ${maskText(x.message)}`); }
  }
  function startOnce(model, engineId) {
    const k = `${model.id}|${engineId || ''}`; if (pending.has(k)) return pending.get(k);
    const job = start(model, engineId).finally(() => pending.delete(k)); pending.set(k, job); return job;
  }

  return {
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'tools' || p[2]) return false;
      try {
        if (p[1] === 'summary' && M === 'GET') { ctx.send(res, 200, await summary()); return true; }
        if (p[1] === 'start' && M === 'POST') {
          const b = body && typeof body === 'object' ? body : {};
          const id = await startOnce(find(b.model), b.engine ? String(b.engine) : null);
          const wait = Math.min(WAIT_MAX, Math.max(0, Number(b.waitMs) || 0));
          for (const until = Date.now() + wait; Date.now() < until && !res.destroyed;) { const i = ctx.runner.get(id); if (!i || i.status !== 'starting') break; await new Promise(r => setTimeout(r, 200)); }
          const now = ctx.runner.list().find(i => i.id === id); if (!now) throw fault('The model was stopped while it started. Start it again.');
          ctx.send(res, 200, { running: item(now) }); return true;
        }
        if (p[1] === 'stop' && M === 'POST') {
          const id = String((body && body.id) || ''); const i = id && ctx.runner.get(id);
          if (!i) throw fault(id ? 'That model is not running any more, so there is nothing to stop.' : 'Say which model to stop, by the id of its entry under "running".', id ? 404 : 400);
          await ctx.stopModel(id, { by: 'user' }); ctx.send(res, 200, { ok: true }); return true;
        }
      } catch (e) { if (!res.headersSent) ctx.fail(res, e.status || 500, e.message); return true; }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
  };
};
module.exports.fitOf = fitOf;                // for the tests
module.exports.pickEngine = pickEngine;
