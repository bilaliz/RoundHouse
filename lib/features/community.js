// Community benchmarks: an opt-in way to share how engines perform, so everyone can see "this engine runs this model at
// this speed on this graphics card, with these settings, from this many reports".
//
// Off until the person turns it on. When on, each finished run (see perf.js) becomes one report. A report holds
// figures and facts about the setup, never anything a person wrote or anything that points at them:
//   sent:      engine and its version; the model's published name, source repo, architecture, size, quantisation and
//              format; the settings it started with (option names and plain values only); graphics card, its memory,
//              processor model, thread count, memory size (rounded) and the kind of system; speed, first word, prompt
//              speed, load time, graphics memory, memory, power and temperature; how many answers, of which kinds
//              (chat, tools, pictures, embeddings…), and how long prompts and answers were, in size bands.
//   never:     prompts, answers or any words; file or folder names and paths; the computer's or person's name; the
//              address the engine served on, keys, aliases; the exact time (only the day); the app that asked.
// Also sent: how busy the computer already was just before the run (processor, memory and graphics card in use, other
// models loaded), and failures: a start that failed (as a category such as "out of memory", never the message) and
// answers that failed.
// The report's id is a one-way hash of the run with a secret kept here, so it cannot be matched to the run on this
// computer. A report goes out as soon as its run ends; when the collection cannot be reached it is tried again later.
// Switchboard asks once, on first start (or the Linux installer asks), whether to share.
// Everything that would be sent can be read first (Settings, "See what is sent"), any model can be left out, and
// "Delete what I have sent" removes every report this computer sent from the public collection.
//
//   GET  /api/community             state
//   GET  /api/community/preview     { reports: [exactly what would be sent], models: [{ id, name, excluded, runs }] }
//   POST /api/community             { on: true|false, history?: true }  join (optionally with runs recorded before) or leave
//   POST /api/community/exclude     { model, excluded }
//   POST /api/community/send        send what is waiting now
//   POST /api/community/forget      delete every report sent from here, then start again as a new, unlinked setup
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// where reports go; set at publication (an empty value means the collection is not open yet)
const ENDPOINT = process.env.SWITCHBOARD_COMMUNITY_URL || '';
const SITE = process.env.SWITCHBOARD_COMMUNITY_SITE || ENDPOINT;
const BATCH = 50;
const RETRY = 10 * 60e3;        // when sending failed, the next try

const sha = x => crypto.createHash('sha256').update(x).digest('hex');
const day = t => new Date(t).toISOString().slice(0, 10);
const r1 = x => (x == null || !Number.isFinite(+x) ? null : Math.round(+x * 10) / 10);
const int = x => (x == null || !Number.isFinite(+x) ? null : Math.round(+x));
const median = a => { const v = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const BANDS = [[512, '<512'], [2048, '512-2k'], [8192, '2k-8k'], [32768, '8k-32k'], [Infinity, '32k+']];
const OUT_BANDS = [[128, '<128'], [512, '128-512'], [2048, '512-2k'], [Infinity, '2k+']];
const TURN_BANDS = [[1, '1'], [3, '2-3'], [9, '4-9'], [Infinity, '10+']];
const band = (n, list) => (n == null ? null : list.find(([lim]) => n < lim || (lim === 1 && n <= 1))[1]);

// The settings, as option names and plain values only. Anything that could be a name, a path, an address or a secret
// goes: a value after an option that names something, any value with a slash, a dot-extension or an @, long values.
const NAMING = /^--?(m|model|model-path|model-dir|mmproj|lora|lora-scaled|control-vector|alias|served-model-name|model-alias|name|host|hostname|listen|bind|addr|address|port|api-key|api-key-file|key|token|ssl-key-file|ssl-cert-file|chat-template|chat-template-file|jinja-template|log-file|logdir|slot-save-path|path|dir|output|cache-dir|download-dir|tokenizer|tokenizer-path|hf-repo|hf-file|hf-token|draft-model|md|model-draft|grammar-file|json-schema-file|system-prompt-file|prompt-cache|config|config-file|env|e|v|volume|mount|name|gpus|device|uri|url|public-url|origin|p|prompt|system-prompt|sys|file|f|o|log-dir|ckpt|checkpoint|weights|adapter|adapters|draft|vae|clip|unet|lycoris)$/i;
const SECRETISH = /key|token|secret|pass|auth|cred/i;
// of the options that name something, these change how fast a model runs, so that they were used is kept (not what)
const MATTERS = /^--?(lora|lora-scaled|mmproj|draft-model|md|model-draft|control-vector|grammar-file|json-schema-file|tokenizer)$/i;
function cleanSettings(args) {
  const out = [];
  const a = (args || []).map(String);
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '{model}' || x === '{port}') continue;
    if (/^--?[A-Za-z][\w-]{0,40}$/.test(x)) {
      const named = NAMING.test(x) || SECRETISH.test(x);
      if (!named || MATTERS.test(x)) out.push(x);
      const v = a[i + 1];
      if (v == null || /^--?[A-Za-z]/.test(v)) continue;
      i++;
      if (!named && plain(v)) out.push(v);
      continue;
    }
    const eq = x.match(/^(--?[A-Za-z][\w-]{0,40})=(.*)$/);
    if (eq) { const named = NAMING.test(eq[1]) || SECRETISH.test(eq[1]); if (named) { if (MATTERS.test(eq[1])) out.push(eq[1]); } else out.push(plain(eq[2]) ? `${eq[1]}=${eq[2]}` : eq[1]); }
    // a word on its own (a subcommand such as "serve", or a program's own path) is left out
  }
  return out.slice(0, 60);
}
const plain = v => /^[\w.,:+-]{1,24}$/.test(v) && !/[\\/@]/.test(v) && !/\.(gguf|safetensors|bin|json|jinja|txt|py|exe|sh|yaml|yml|onnx|pt)$/i.test(v) && !/^\d{1,3}(\.\d{1,3}){3}/.test(v) && v !== '{model}' && v !== '{port}';

// a model's public name: the one written inside the file, else the repo it came from, else the library's name
function modelFacts(run, m) {
  const meta = (m && m.meta) || {};
  const repo = m && typeof m.repo === 'string' && /^[\w.-]{1,64}\/[\w.-]{1,96}$/.test(m.repo) ? m.repo : null;
  const name = String(meta.title || (repo ? repo.split('/')[1] : '') || run.modelName || '').replace(/[^\w .,:()+\-[\]@]/g, '').trim().slice(0, 100) || 'unnamed';
  return {
    name, repo, arch: meta.arch ? String(meta.arch).slice(0, 40) : null, params: meta.params ? String(meta.params).slice(0, 12) : null,
    quant: run.quant || (m && m.quant) || null, format: run.format || (m && m.format) || null,
    sizeMb: run.sizeBytes ? Math.round(run.sizeBytes / 1048576) : null, ctx: Number.isFinite(+meta.ctx) ? +meta.ctx : null,
  };
}

// one finished run, as it would be sent
function reportOf(run, m, salt) {
  const ok = (run.requests || []).filter(q => q.status >= 200 && q.status < 300);
  const kinds = {}, prompt = {}, output = {}, turns = {}, byKind = {}, byPrompt = {};
  for (const q of ok) {
    const k = q.kind || 'chat'; kinds[k] = (kinds[k] || 0) + 1;
    const pb = band(q.prompt, BANDS), ob = band(q.completion, OUT_BANDS), tb = band(q.turns, TURN_BANDS);
    if (pb) prompt[pb] = (prompt[pb] || 0) + 1; if (ob) output[ob] = (output[ob] || 0) + 1; if (tb) turns[tb] = (turns[tb] || 0) + 1;
    (byKind[k] = byKind[k] || []).push(q); if (pb) (byPrompt[pb] = byPrompt[pb] || []).push(q);
  }
  const stats = list => ({ n: list.length, tps: r1(median(list.map(q => q.tps))), firstMs: int(median(list.map(q => q.firstMs))), promptTps: r1(median(list.map(q => q.promptTps))) });
  const map = (o, f) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]));
  const host = run.host || {};
  return {
    v: 1,
    id: sha(`${salt}:${run.id}`).slice(0, 24),
    day: day(run.startedAt),
    engine: { id: run.engine, version: run.engineVersion ? String(run.engineVersion).replace(/[^\w .,:()+-]/g, '').slice(0, 60) : null },
    model: modelFacts(run, m),
    settings: cleanSettings(run.settings),
    hw: { gpu: run.gpu ? String(run.gpu).replace(/^NVIDIA\s+|GeForce\s+/gi, '').slice(0, 80) : null, vramMb: int(run.vramTotalMb),
      cpu: host.cpu ? String(host.cpu).replace(/\s+/g, ' ').trim().slice(0, 80) : null, threads: int(host.threads),
      ramGb: host.ramMb ? Math.round(host.ramMb / 1024) : null, os: host.os || null },
    run: { viaVm: !!run.viaVm, shared: !!run.shared, loadMs: int(run.loadMs), minutes: run.endedAt && run.startedAt ? Math.round((run.endedAt - run.startedAt) / 60000) : null,
      ended: run.ended === 'failed' ? 'failed' : 'stopped',
      failure: run.failure ? { phase: run.failure.phase === 'running' ? 'running' : 'loading', kind: String(run.failure.kind || 'other').slice(0, 24), exitCode: int(run.failure.exitCode), afterMs: int(run.failure.afterMs) } : null },
    // the computer just before the run began
    before: run.before ? { cpu: int(run.before.cpu), ramUsedMb: int(run.before.ramUsedMb), ramTotalMb: int(run.before.ramTotalMb), gpuUtil: int(run.before.gpuUtil),
      vramUsedMb: int(run.before.vramUsedMb != null ? run.before.vramUsedMb : run.vramBaseMb), models: int(run.before.models) } : (run.vramBaseMb != null ? { vramUsedMb: int(run.vramBaseMb) } : null),
    perf: { tps: r1(run.tps), bestTps: r1(run.bestTps), firstMs: int(run.firstMs), promptTps: r1(run.promptTps), vramMb: int(run.vramMb), peakVramMb: int(run.peakVramMb),
      ramMb: int(run.ramMb), gpuUtil: int(run.gpuUtil), watts: int(run.watts), peakTemp: int(run.peakTemp) },
    work: { answers: ok.length, failed: (run.requests || []).length - ok.length,
      errors: (run.requests || []).reduce((o, q) => { if (q.status >= 200 && q.status < 300) return o; const k = !q.status ? 'no-answer' : q.status >= 500 ? '5xx' : '4xx'; o[k] = (o[k] || 0) + 1; return o; }, {}), tokensIn: int(run.tokensIn), tokensOut: int(run.tokensOut),
      kinds, prompt, output, turns, byKind: map(byKind, stats), byPrompt: map(byPrompt, stats) },
  };
}
// a run worth reporting: it loaded, or it answered
const worth = r => r && r.endedAt;     // every finished run, failed ones included

module.exports = ctx => {
  const RUNS = path.join(ctx.DATA, 'metrics', 'runs');
  const cfg = () => {
    const c = ctx.config.community = ctx.config.community && typeof ctx.config.community === 'object' ? ctx.config.community : {};
    if (!c.sent || typeof c.sent !== 'object') c.sent = {};
    if (!Array.isArray(c.excluded)) c.excluded = [];
    return c;
  };
  const endpoint = () => String(cfg().endpoint || ENDPOINT).replace(/\/+$/, '');
  const newIdentity = c => { c.install = crypto.randomBytes(16).toString('hex'); c.secret = crypto.randomBytes(32).toString('hex'); c.salt = crypto.randomBytes(16).toString('hex'); c.sent = {}; c.sentCount = 0; };
  const modelOf = id => ((ctx.lib && ctx.lib()) || { models: [] }).models.find(m => m.id === id) || null;
  let timer = null, sending = null, soon = null;
  // the Linux installer leaves the person's answer in data/community-choice (yes or no)
  function installerChoice() {
    const f = path.join(ctx.DATA, 'community-choice'); let v; try { v = fs.readFileSync(f, 'utf8').trim().toLowerCase(); } catch { return; }
    const c = cfg(); if (!c.asked) { c.asked = Date.now(); if (v === 'yes') { if (!c.install) newIdentity(c); c.on = true; c.joinedAt = Date.now(); } /* sent once the collection is open */ ctx.saveConfig(); }
    try { fs.rmSync(f, { force: true }); } catch { /* fine */ }
  }

  function runs() {
    let files = []; try { files = fs.readdirSync(RUNS).filter(f => /^[\w.-]+\.json$/.test(f)); } catch { return []; }
    const out = [];
    for (const f of files) { try { const r = JSON.parse(fs.readFileSync(path.join(RUNS, f), 'utf8')); if (worth(r)) out.push(r); } catch { /* being written */ } }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }
  // runs not sent yet: finished since joining (or before, when the person chose to share those too), models not left out
  function waiting() {
    const c = cfg(); if (!c.on) return [];
    return runs().filter(r => !c.sent[r.id] && !c.excluded.includes(r.model) && (c.history || r.startedAt >= (c.joinedAt || 0)));
  }

  async function send(force) {
    const c = cfg();
    if (!c.on || !endpoint()) return { sent: 0 };
    if (sending) return sending;
    sending = (async () => {
      await null;                                          // so finally below never runs before sending is set
      let total = 0;
      try {
        for (;;) {
          const batch = waiting().slice(0, BATCH); if (!batch.length) break;
          const reports = batch.map(r => reportOf(r, modelOf(r.model), c.salt));
          const res = await fetch(`${endpoint()}/v1/reports`, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ install: c.install, secret: c.secret, reports }), signal: AbortSignal.timeout(30000) });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(j.error || `The collection answered ${res.status}.`);
          const now = Date.now(); for (const r of batch) c.sent[r.id] = now;
          total += j.accepted != null ? j.accepted : batch.length; c.sentCount = (c.sentCount || 0) + (j.accepted != null ? j.accepted : batch.length);
          c.lastSent = now; c.lastError = null; ctx.saveConfig();
          if (!force) break;                                 // one batch at a time unless asked
        }
      } catch (e) { c.lastError = e.message; ctx.saveConfig(); if (force) throw e; }
      finally { sending = null; }
      return { sent: total };
    })();
    return sending;
  }
  const sendSoon = () => { clearTimeout(soon); soon = setTimeout(() => send(true).catch(() => {}), 3000); soon.unref && soon.unref(); };
  const tick = () => { if (cfg().on && waiting().length) send(true).catch(() => {}); };

  function state() {
    const c = cfg();
    return { on: !!c.on, asked: !!c.asked, available: !!endpoint(), site: String(c.site || SITE || endpoint()).replace(/\/+$/, '') || null, history: !!c.history,
      joinedAt: c.joinedAt || null, sentCount: c.sentCount || 0, lastSent: c.lastSent || null, lastError: c.lastError || null,
      waiting: c.on ? waiting().length : 0, excluded: c.excluded.length };
  }

  return {
    ready: async () => {
      installerChoice();
      ctx.bus = ctx.bus || new (require('events'))();
      ctx.bus.on('run-finished', () => { if (cfg().on) sendSoon(); });
      timer = setInterval(tick, RETRY); timer.unref && timer.unref(); setTimeout(tick, 15000).unref();
    },
    status: () => ({ on: !!cfg().on, asked: !!cfg().asked, available: !!endpoint() }),
    // for tests: the building blocks, without a running hub
    _test: { cleanSettings, reportOf },
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'community') return false;
      const c = cfg();
      if (!p[1] && M === 'GET') return ctx.send(res, 200, state()), true;
      if (!p[1] && M === 'POST') {
        if (body && (body.on === true || body.on === false)) cfg().asked = Date.now();
        if (body && body.on === true) {
          if (!endpoint()) return ctx.fail(res, 400, 'The community collection is not open yet.'), true;
          if (!c.install) newIdentity(c);
          c.on = true; c.joinedAt = c.joinedAt || Date.now(); c.history = !!body.history; c.lastError = null;
        } else if (body && body.on === false) c.on = false;
        else if (body && typeof body.history === 'boolean') c.history = body.history;
        ctx.saveConfig(); return ctx.send(res, 200, state()), true;
      }
      if (p[1] === 'preview' && M === 'GET') {
        const all = runs(); const salt = c.salt || 'preview';
        const pend = c.on ? waiting() : all.filter(r => !c.excluded.includes(r.model)).slice(-20);
        const byModel = new Map();
        for (const r of all) { const m = modelOf(r.model); const o = byModel.get(r.model) || { id: r.model, name: modelFacts(r, m).name, file: r.modelName, excluded: c.excluded.includes(r.model), runs: 0 }; o.runs++; byModel.set(r.model, o); }
        return ctx.send(res, 200, { reports: pend.slice(-20).reverse().map(r => reportOf(r, modelOf(r.model), salt)), count: pend.length, models: [...byModel.values()].sort((a, b) => b.runs - a.runs) }), true;
      }
      // the site, with a 24-hour pass to every figure when this setup shares
      if (p[1] === 'open' && M === 'POST') {
        const site = String(c.site || SITE || endpoint()).replace(/\/+$/, ''); if (!site) return ctx.fail(res, 400, 'The community collection is not open yet.'), true;
        if (!c.on || !c.install) return ctx.send(res, 200, { url: site, pass: false }), true;
        if (waiting().length) await send(true).catch(() => {});
        const r = await fetch(`${endpoint()}/v1/access`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ install: c.install, secret: c.secret }), signal: AbortSignal.timeout(20000) }).catch(() => null);
        const j = r ? await r.json().catch(() => ({})) : {};
        return ctx.send(res, 200, r && r.ok && j.pass ? { url: `${site}/#t=${j.pass}`, pass: true } : { url: site, pass: false, why: j.error || 'The collection could not be reached.' }), true;
      }
      if (p[1] === 'exclude' && M === 'POST') {
        const id = String((body && body.model) || ''); if (!id) return ctx.fail(res, 400, 'Which model?'), true;
        c.excluded = c.excluded.filter(x => x !== id); if (body.excluded !== false) c.excluded.push(id);
        ctx.saveConfig(); return ctx.send(res, 200, state()), true;
      }
      if (p[1] === 'send' && M === 'POST') {
        if (!c.on) return ctx.fail(res, 400, 'Turn on sharing first.'), true;
        const r = await send(true); return ctx.send(res, 200, { ...state(), justSent: r.sent }), true;
      }
      if (p[1] === 'forget' && M === 'POST') {
        if (c.install && endpoint()) {
          const r = await fetch(`${endpoint()}/v1/forget`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ install: c.install, secret: c.secret }), signal: AbortSignal.timeout(30000) }).catch(e => ({ ok: false, error: e }));
          if (!r.ok) { const j = r.json ? await r.json().catch(() => ({})) : {}; return ctx.fail(res, 502, `The collection could not be reached to delete your reports${j.error ? `: ${j.error}` : ''}. Nothing was changed here. Try again later.`), true; }
        }
        const was = !!c.on; newIdentity(c); c.on = was && body && body.stay === true; c.joinedAt = c.on ? Date.now() : null; c.history = false; c.lastSent = null; c.lastError = null;
        ctx.saveConfig(); return ctx.send(res, 200, state()), true;
      }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
  };
};
module.exports.cleanSettings = cleanSettings;
module.exports.reportOf = reportOf;
