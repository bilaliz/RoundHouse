// Change settings: a running model's "How it loads" rows changed while it runs (engine spec section 29, "live"), or by
// a restart with the new values through the normal start path.
//
//   GET  /api/instances/<id>/live           what each row is now: { states: { role: 'now'|'restart'|… }, live: { key: row },
//                                           busy, loadMs, values, extra, changes } (a row: label, takes, saved, kept, the
//                                           limits, and the value now: as the engine reports it, else as asked)
//   POST /api/instances/<id>/live           { role, value } -> the change sent to the engine and read back:
//                                           { ok: true, row, change } or { ok: false, error, row } (the old value kept)
//   POST /api/instances/<id>/live/restart   { values: { "--flag": value }, confirm } -> stopped and started again with the
//                                           new values (any start setting the engine offers):
//                                           { instance: { id, alias }, roles, flags, dropped }; 409 { busy } when it
//                                           is answering a request and confirm is not true
//
// A change goes only to the instance's own port on this computer, with a short time limit, the body built from the
// plug-in's template and a value checked here first (lib/live.js). It is written into the instance's record
// (changes: [{ at, role, from, to, reported }]), which the run history shows, and the instance's asked and reported
// values follow it, so the Running card's line stays true. A role kept per model (spec section 28) is kept for the
// model's next start too.
'use strict';
const L = require('../live');
const roles = require('../roles');
const startsettings = require('../startsettings');
const { maskValues, maskText } = require('../secrets');
const services = require('../services');
const ranges = require('../ranges');
const usual = require('../usual');

const LIVE_MS = +process.env.ROUNDHOUSE_LIVE_MS || 10000;          // a change request; the engine answers at once or says it is on it
const READ_MS = +process.env.ROUNDHOUSE_READBACK_MS || 4000;       // reading a value, a range or how a change went
const STEP_MS = +process.env.ROUNDHOUSE_LIVE_STEP_MS || 1000;      // how often an engine that changes in the background is asked
const WAIT_SEC = 900;

const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);
const valueOf = (e, v) => ((e && e.type === 'enum') ? (v == null ? null : String(v)) : num(v));
const fmt = v => (typeof v === 'number' ? v.toLocaleString('en-US') : String(v));

module.exports = ctx => {
  const inflight = new Map();                // instance id -> requests it is answering through RoundHouse now
  const busy = new Set();                    // instances with a change on its way
  const say = (inst, line) => { try { require('fs').appendFileSync(inst.log, `\n[roundhouse] ${line}\n`); } catch { /* log gone */ } };
  const ask = (inst, http, opts = {}) => { const [method, p] = String(http).split(/\s+/); return ctx.runner.askOwnPort(inst.port, p, { method, ms: READ_MS, ...opts }); };

  // the instance, its engine and model, and what each row is while it runs
  async function about(id) {
    const inst = ctx.runner.get(id);
    if (!inst) throw err(404, 'That model is no longer in the list.');
    const m = ctx.manifestOf(inst.engine); if (!m) throw err(409, 'That engine is no longer in RoundHouse.');
    const model = ctx.lib().models.find(x => x.id === inst.model) || null;
    const exe = ctx.engines.resolveExe(m, ctx.config.engines[m.id]);
    const reading = (exe && await ctx.engines.options(m, exe)) || { options: [] }; const options = reading.options;
    const resolved = ctx.rolesOf(m, options);
    const live = m.kind === 'service' ? {} : (m.live || {});
    return { inst, m, model, exe, reading, options, resolved, live, st: L.states(resolved, live, m.kind === 'service') };
  }
  // a model another app had loaded in a service (spec section 28.1): RoundHouse did not set its settings, Stop leaves it
  // loaded, so a change here would do nothing, or unload what that app is using
  const theirs = (inst, m) => { if (inst.attached) throw err(409, `${m.name} had this model loaded for another app, so RoundHouse did not set these and cannot change them here.`); };
  const ready = inst => { if (inst.status !== 'ready') throw err(409, inst.status === 'starting' ? `${inst.modelName} is still loading. Change its settings once it is ready.` : `${inst.modelName} is not running.`); };

  // the engine's own limits now ("range"), and the value it uses now ("current", else the plug-in's "readback" for a role)
  async function rangeOf(inst, e) {
    if (!e.range) return null;
    const r = await ask(inst, e.range.http); if (r.error || r.status !== 200 || r.json === undefined) return null;
    const lo = e.range.min ? num(services.get(r.json, e.range.min)) : null, hi = e.range.max ? num(services.get(r.json, e.range.max)) : null;
    return lo == null && hi == null ? null : { min: lo, max: hi };
  }
  async function currentOf(inst, m, key, e) {
    const where = e.current ? { http: e.current.http, path: e.current.value } : m.readback && typeof m.readback[key] === 'string' ? { http: m.readback.http, path: m.readback[key] } : null;
    if (!where) return { value: null };
    const r = await ask(inst, where.http);
    if (r.error) return { value: null, error: r.error };
    if (r.status !== 200 || r.json === undefined) return { value: null, error: r.status !== 200 ? `it answered ${r.status}` : 'it did not answer in JSON' };
    return { value: valueOf(e, services.get(r.json, where.path)) };
  }
  // the values its box offers (spec section 41): what the plug-in or the engine itself says it takes, else what the start
  // setting of that name would offer for this model on this computer
  const NAMES = { context: '--ctx-size', parallel: '--parallel', idleUnload: '--idle-unload', threads: '--threads', gpuLayers: '--gpu-layers', batch: '--batch-size' };
  function stepsOf(inst, m, key, row) {
    if (!ctx.rangesFor) return {};
    const flag = NAMES[key] || `--${key.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`; const said = {};
    if (Number.isFinite(row.min)) said.min = row.min; if (Number.isFinite(row.max)) said.max = row.max;
    const also = (row.also || []).filter(Number.isFinite); if (also.length) said.special = Object.fromEntries(also.map(x => [String(x), '']));
    const at = ctx.rangesFor(m, ctx.lib().models.find(x => x.id === inst.model) || null);
    // what it is when nobody sets it (section 42), for a box whose value the engine does not report
    const own = { usual: usual.usualOf({ flag, aliases: [], type: row.type, desc: '', ...(row.choices ? { choices: row.choices } : {}) }, at.usual) };
    if (row.type !== 'number') return own;
    try { const [o] = ranges.annotate([{ flag, aliases: [], type: 'number', desc: '' }], { ...at, featured: [], ranges: Object.keys(said).length ? { [flag]: said } : null }); return { ...own, typical: o.typical, range: o.range }; }
    catch { return own; }
  }
  // one row as the page shows it
  function rowOf(inst, m, key, e, now, range) {
    const reported = inst.reported && inst.reported[key] != null ? inst.reported[key] : null;
    const asked = inst.asked && inst.asked[key] != null ? inst.asked[key] : null;
    const row = { key, label: L.labelOf(key, e), role: roles.IDS.includes(key), type: e.type || 'number', choices: e.choices || null,
      min: range && range.min != null ? Math.max(range.min, e.min ?? range.min) : e.min ?? null, max: range && range.max != null ? Math.min(range.max, e.max ?? range.max) : e.max ?? null, also: e.also || [],
      takes: e.takes, saved: !!e.saved, kept: roles.SHARED.includes(key),
      value: now && now.value != null ? now.value : reported ?? asked, from: now && now.value != null ? 'engine' : reported != null ? 'engine' : asked != null ? 'asked' : null,
      asked, reported, readError: now && now.error ? now.error : null };
    return { ...row, ...stepsOf(inst, m, key, row) };
  }

  async function view(id) {
    const a = await about(id); const { inst, m, live } = a;
    const keys = inst.status === 'ready' ? L.keysOf(live) : [];
    const rows = await Promise.all(keys.map(async k => {
      const [now, range] = await Promise.all([currentOf(inst, m, k, live[k]).catch(e => ({ value: null, error: e.message })), rangeOf(inst, live[k]).catch(() => null)]);
      return [k, rowOf(inst, m, k, live[k], now, range)];
    }));
    return { id: inst.id, engine: m.id, engineName: m.name, model: inst.model, modelName: inst.modelName, status: inst.status, kind: inst.kind || 'process',
      attached: !!inst.attached, serviceModel: inst.serviceModel || null, reported: inst.reported || null,
      busy: inflight.get(inst.id) || 0, loadMs: inst.readyAt && inst.startedAt ? inst.readyAt - inst.startedAt : null, why: typeof live.why === 'string' ? live.why : null,
      states: a.st, live: Object.fromEntries(rows), values: maskValues(inst.values || {}), extra: maskText(inst.extra || ''), changes: inst.changes || [], preset: inst.preset ? { id: inst.preset.id, level: 'model', values: inst.preset.shown || {} } : null };
  }

  // how a change the engine makes in the background went: asked every STEP_MS until it says done or failed
  async function waitFor(inst, w) {
    const until = Date.now() + (w.timeoutSec || WAIT_SEC) * 1000; let last = null;
    for (;;) {
      const r = await ask(inst, w.http);
      if (!r.error && r.status === 200 && r.json !== undefined) {
        const state = services.get(r.json, w.state); last = state;
        if (w.done.includes(state)) return { ok: true };
        if (w.failed.includes(state)) return { ok: false, message: w.error ? L.engineMessage({ message: services.get(r.json, w.error) }, 0) : `it says the change ${state}` };
      }
      if (inst.status !== 'ready') return { ok: false, message: 'it stopped while it was making the change' };
      if (Date.now() > until) return { ok: false, message: `it was still on it after ${w.timeoutSec || WAIT_SEC} seconds${last ? ` ("${last}")` : ''}` };
      await new Promise(r => setTimeout(r, STEP_MS));
    }
  }

  async function apply(id, key, raw) {
    const a = await about(id); const { inst, m, model, live } = a; ready(inst); theirs(inst, m);
    const e = live[key]; if (!e || key === 'why') throw err(400, `${m.name} cannot change that while it runs.`);
    if (busy.has(inst.id)) throw err(409, `A change to ${inst.modelName} is still on its way. Wait for it to finish.`);
    busy.add(inst.id);
    try {
      const range = await rangeOf(inst, e).catch(() => null);
      const chk = L.checkValue(e, raw, range);
      const before = await currentOf(inst, m, key, e).catch(() => ({ value: null }));
      const from = before.value != null ? before.value : (inst.reported && inst.reported[key]) ?? (inst.asked && inst.asked[key]) ?? null;
      const rowNow = () => rowOf(inst, m, key, e, null, range);
      if (chk.error) return { ok: false, error: chk.error, row: rowOf(inst, m, key, e, before, range) };
      const value = chk.value; const label = L.labelOf(key, e);
      const r = await ask(inst, e.http, { body: L.buildBody(e.body, value), ms: LIVE_MS });
      const refused = why => { say(inst, `${m.name} did not change ${label} to ${fmt(value)}: ${why}`); return { ok: false, error: `${m.name} did not change it: ${why}. It still uses ${from != null ? fmt(from) : 'what it had'}.`, row: rowOf(inst, m, key, e, before, range) }; };
      if (r.error) return refused(`it did not answer (${r.error})`);
      if (r.status < 200 || r.status >= 300) return refused(L.engineMessage(r.json, r.status));
      if (e.wait) { const w = await waitFor(inst, e.wait); if (!w.ok) return refused(w.message); }
      // the engine's own word for the new value: its answer ("confirm"), else asked again ("current" or "readback")
      let reported = e.confirm && !e.wait && r.json !== undefined ? valueOf(e, services.get(r.json, e.confirm)) : null;
      let readError = null;
      if (reported == null) { const now = await currentOf(inst, m, key, e).catch(x => ({ value: null, error: x.message })); reported = now.value; readError = now.error || null; }
      if (inst.status !== 'ready') return { ok: false, error: `${inst.modelName} stopped while the change was made.`, row: rowNow() };
      const change = { at: Date.now(), role: key, from, to: value, reported };
      inst.changes = [...(inst.changes || []), change].slice(-50);
      if (roles.IDS.includes(key)) {
        inst.asked = { ...(inst.asked || {}), [key]: value };
        if (reported != null) inst.reported = { ...(inst.reported || {}), [key]: reported };
      }
      say(inst, `Changed ${label} while it runs: ${from != null ? fmt(from) : '(unknown)'} to ${fmt(value)}; ${reported != null ? `${m.name} reports ${fmt(reported)}` : `${m.name} did not say what it uses now${readError ? ` (${readError})` : ''}`}.`);
      ctx.runner.persist(); try { ctx.runner.events.emit('changed', inst); } catch (x) { console.error(`Change settings: ${x.message}`); }
      // a role kept per model (spec section 28): the model's next start uses it too
      let kept = false;
      if (model && L.keptFor(key, value)) {
        try { const ld = await ctx.loadsOf(model); if (!ctx.config.loads || typeof ctx.config.loads !== 'object') ctx.config.loads = {}; ctx.config.loads[model.id] = { ...ld.loads, [key]: value }; ctx.saveConfig(); kept = true; }
        catch (x) { console.error(`Could not keep ${label} for ${model.name}: ${x.message}`); }
      }
      return { ok: true, change, kept, row: rowOf(inst, m, key, e, reported != null ? { value: reported } : null, range) };
    } finally { busy.delete(inst.id); }
  }

  async function restart(id, changes, confirm, sent) {
    const a = await about(id); const { inst, m, model, options, resolved, st } = a; ready(inst); theirs(inst, m);
    if (!model) throw err(409, `${inst.modelName} is no longer in the library, so it cannot be started again.`);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw err(400, 'Send the changed settings as { "values": { "--flag": value } }.');
    for (const v of Object.values(changes)) if (!(v == null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) throw err(400, 'A setting\'s value must be text, a number, or on/off.');
    // what it runs with now: its start values, with the changes made while it ran to options it takes at a start, so a
    // restart does not put an older value back
    let base = { ...(inst.values || {}) };
    for (const c of inst.changes || []) if (!c.restart && resolved[c.role] && resolved[c.role].state === 'option') base = roles.expand(resolved, { ...base, [`@${c.role}`]: c.to });
    const offered = ctx.engines.withFeatured(m, options);
    // a ready-made preset chosen here (spec section 40): its settings as they are once this one is stopped, with what was
    // set by hand over them
    const rd = { ...a.reading, options: offered }; let choice = null;
    if (sent && typeof sent === 'object' && sent.id) {
      const pc = await ctx.startPresets.asked(sent, m, model, rd, { running: inst }); if (!pc.id) throw err(400, 'That preset is not one of the ready-made ones.');
      pc.now = startsettings.beside(pc.now, pc.unless, { values: { ...Object.fromEntries(Object.entries(base).filter(([k]) => !pc.rules.includes(k))), ...changes }, extra: inst.extra });
      const out = {}; for (const k of pc.rules) if (base[k] !== undefined && !(k in pc.now)) out[k] = '';
      changes = { ...out, ...pc.now, ...changes }; choice = { id: pc.id, shown: pc.now, rules: pc.rules, inherited: false };
    } else if (!sent && inst.preset) {
      const shown = { ...inst.preset.shown };
      for (const k of ctx.startPresets.outOf(m, inst.preset.id, offered, shown, { values: { ...base, ...changes }, extra: inst.extra })) { changes = { ...changes, [k]: '' }; delete shown[k]; }
      choice = { id: inst.preset.id, shown, rules: Object.keys(inst.preset.shown || {}), inherited: startsettings.choiceOf(ctx.config, m.id, model.id)?.level === 'engine' && startsettings.choiceOf(ctx.config, m.id, model.id).id === inst.preset.id };
    }
    const plan = L.restartPlan(resolved, st, base, inst.extra, changes, offered);
    // what was changed: rows of How it loads by their role, the engine's other start settings by their flag
    const changed = [...plan.roles, ...plan.flags];
    if (!changed.length) throw err(400, sent && sent.id ? 'It runs with these settings already, so nothing needs a restart.' : 'Nothing that needs a restart was changed.');
    // a value the engine would refuse is caught before the model is stopped
    const known = new Set(offered.map(o => o.flag));
    const chk = startsettings.check({ options: offered }, Object.fromEntries(Object.entries(changes).filter(([k]) => known.has(k))), base, m.name);
    if (chk.error) throw err(400, chk.error);
    const labelOf = r => { const x = roles.ROLES.find(y => y.id === r); if (x) return x.label; const f = (m.featured || []).find(y => y.flag === r); return (f && f.label) || r; };
    const n = inflight.get(inst.id) || 0;
    if (n && confirm !== true) throw err(409, `${inst.modelName} is answering ${n === 1 ? 'a request' : `${n} requests`} now. Restarting cuts ${n === 1 ? 'it' : 'them'} off.`, { busy: n });
    if (busy.has(inst.id)) throw err(409, `A change to ${inst.modelName} is still on its way. Wait for it to finish.`);
    busy.add(inst.id);
    try {
      const word = (id2, values) => { if (plan.flags.includes(id2)) { const v = values[id2]; return v === undefined || v === '' ? null : v === true ? 'on' : v; } const e = resolved[id2]; const n2 = roles.numberIn(e, values); if (n2 != null) return n2; const k = e.flags.find(f => values[f] !== undefined && values[f] !== ''); return k ? values[k] : null; };
      const before = Object.fromEntries(changed.map(r => [r, word(r, base)]));
      say(inst, `${inst.kind === 'service' ? `Unloading it from ${m.name} and loading it again` : 'Restarting'} with changed settings: ${changed.map(r => `${labelOf(r)} ${before[r] != null ? fmt(before[r]) : '(default)'} to ${word(r, plan.values) != null ? fmt(word(r, plan.values)) : '(default)'}`).join(', ')}.${plan.dropped.length ? ` Taken out of the extra arguments: ${plan.dropped.join(', ')}.` : ''}`);
      // what it ran with, for "Start again with the settings it had" when the new settings do not come up
      const previous = { id: inst.id, values: base, extra: inst.extra || '' };
      const what = changed.map(r => { const w = word(r, plan.values); return `${labelOf(r)} ${w != null ? fmt(w) : 'default'}`; }).join(', ');
      await ctx.stopModel(inst.id, { by: 'roundhouse', why: 'live-restart' });
      let next;
      try { next = await ctx.startModel({ engine: m.id, model: model.id, values: plan.values, extra: plan.extra, by: 'live', pinned: true }); }
      catch (e) {
        // nothing runs now: the stopped card says so and offers the way back (lib/features/live.js "back")
        inst.restartFailed = { previous, what, reason: String(e.message || '').split('\n')[0] };
        inst.liveNote = `${inst.modelName} did not start with the changed settings (${what}). ${inst.restartFailed.reason.replace(/\.?$/, '.')}`;
        say(inst, `It did not start again with the changed settings: ${e.message}`);
        throw err(e.status || 500, inst.liveNote, { back: inst.id, ...(e.setup ? { setup: e.setup } : {}) });
      }
      // the new run says what was changed, and from which run; it keeps what the old one ran with
      next.changes = changed.map(r => ({ at: Date.now(), role: r, ...(plan.flags.includes(r) ? { label: labelOf(r) } : {}), from: before[r], to: word(r, plan.values), restart: true, was: inst.id }));
      if (choice) next.preset = { id: choice.id, shown: Object.fromEntries(Object.entries(choice.shown).filter(([k, v]) => startsettings.same(plan.values[k], v))) };
      next.previous = previous; next.liveWhat = what;
      ctx.runner.persist(); try { ctx.runner.events.emit('changed', next); } catch (x) { console.error(`Change settings: ${x.message}`); }
      // as a start from the start sheet, the last values for this engine and model and the model's load settings, but
      // only once the new settings have come up: a restart that never gets ready leaves them as they were
      const limit = Math.min(((m.ready && +m.ready.timeoutSec) || (m.kind === 'service' ? 600 : 900)) * 1000, 3600000);
      ctx.waitReady(next.id, limit).then(async ok => {
        if (!ok) return;
        const cleared = plan.roles.filter(r => word(r, plan.values) == null);
        try { await ctx.keepLoads(m, model, options, choice ? startsettings.apart(plan.values, choice.shown).own : plan.values, choice ? [] : cleared, plan.extra); } catch (e) { console.error(`Could not keep the load settings of ${model.name}: ${e.message}`); }
        ctx.remember(m, model, a.reading, plan.values, plan.extra, { choice });
        ctx.saveConfig(); next.wrote = true;
      }).catch(e => console.error(`Change settings: ${e.message}`));
      return { instance: { id: next.id, alias: next.alias }, roles: plan.roles, flags: plan.flags, dropped: plan.dropped, was: inst.id };
    } finally { busy.delete(inst.id); }
  }

  // "Start again with the settings it had": a restart whose new settings did not come up (the new instance failed before
  // it was ready, or the start itself was refused) is started again with what the run before it had, through the
  // normal start path. Nothing is written as the model's load settings or last values: those were left as they were.
  async function back(id) {
    const inst = ctx.runner.get(id);
    if (!inst) throw err(404, 'That model is no longer in the list.');
    const prev = inst.restartFailed ? inst.restartFailed.previous : inst.previous && inst.status === 'failed' && !inst.readyAt ? inst.previous : null;
    if (!prev) throw err(409, `${inst.modelName} did not fail after a change of settings, so there is nothing to go back to.`);
    if (busy.has(inst.id)) throw err(409, `${inst.modelName} is already being started again.`);
    busy.add(inst.id);
    try {
      let next;
      try { next = await ctx.startModel({ engine: inst.engine, model: inst.model, values: prev.values || {}, extra: prev.extra || '', by: 'live-back', pinned: true }); }
      catch (e) { throw err(e.status || 500, `${inst.engineName} could not start ${inst.modelName} with the settings it had either: ${e.message}`, e.setup ? { setup: e.setup } : {}); }
      say(inst, `Started again with the settings it had before the change (as ${next.alias}); the model's load settings and last values were left as they were.`);
      ctx.runner.dismiss(inst.id);
      return { instance: { id: next.id, alias: next.alias } };
    } finally { busy.delete(inst.id); }
  }
  // a new run that ended before it was ready after a change of settings: its card says so in plain words
  try {
    ctx.runner.events.on('end', i => { if (i && i.previous && !i.readyAt && i.status === 'failed') {
      const why = String(i.reason || '').split('\n')[0];
      i.liveNote = `${i.modelName} did not start with the changed settings (${i.liveWhat || 'the new values'}).${why ? ` ${why.replace(/\.?$/, '.')}` : ''}`;
    } });
  } catch { /* no events: the card shows the engine's own reason only */ }

  return {
    requestStarted: r => { if (r && r.instance) inflight.set(r.instance, (inflight.get(r.instance) || 0) + 1); },
    afterRequest: r => { if (!r || !r.instance) return; const n = (inflight.get(r.instance) || 0) - 1; if (n > 0) inflight.set(r.instance, n); else inflight.delete(r.instance); },
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'instances' || !p[1] || p[2] !== 'live') return false;
      try {
        if (!p[3] && M === 'GET') return ctx.send(res, 200, await view(p[1])), true;
        if (!p[3] && M === 'POST') {
          const key = String((body && (body.role ?? body.key)) || '');
          return ctx.send(res, 200, await apply(p[1], key, body && body.value)), true;
        }
        if (p[3] === 'back' && !p[4] && M === 'POST') return ctx.send(res, 200, await back(p[1])), true;
        if (p[3] === 'restart' && !p[4] && M === 'POST') return ctx.send(res, 200, await restart(p[1], body && body.values, body && body.confirm, body && body.preset)), true;
        return ctx.fail(res, 404, 'Not found.'), true;
      } catch (e) {
        if (!e.status) console.error(`Change settings: ${e.stack || e.message}`);
        return ctx.send(res, e.status || 500, { error: e.message, ...(e.busy ? { busy: e.busy } : {}), ...(e.back ? { back: e.back } : {}), ...(e.setup ? { setup: e.setup } : {}) }), true;
      }
    },
  };
};
