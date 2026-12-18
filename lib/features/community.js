// Community compatibility: an opt-in way to share whether an engine works with a model on a graphics card, so everyone
// can see "this engine runs this model on this card" from real computers. Speed is never shared from everyday runs:
// published speed figures come only from bench runs, which are published one by one on the person's click.
//
// Off until the person says yes. They are asked once, in the app, after their first finished run, with the real row
// on screen and "No" as the default. Saying no is as easy as saying yes, and nothing else changes either way.
//
// One finished run becomes one compat/1 row, and nothing else:
//   engine id and version (only a plain version number, build number or commit); the model's source repo and quant
//   when it came from a known publisher, else only its architecture, size and quant; the graphics card's name (an
//   unknown or unreleased card is "unlisted GPU") and its memory as a tier; the kind of system; whether it worked or
//   failed, and for a failure its kind and phase; whether the model ran on the graphics card; the ISO week.
// Never: speed, timings, prompts or any words, file or folder names, the computer's or person's name, the processor,
// memory size, how busy the computer was, settings, addresses, keys, or the day or time.
// A row's id is a one-way hash of the run with a secret kept here. Rows are held for 10 minutes after the run ends,
// so a model can still be left out, then sent. Runs from before the person said yes are never sent.
// "Delete what I have sent" removes every row this computer sent from the collection.
//
//   GET  /api/community             state
//   GET  /api/community/preview     { rows: [exactly what would be sent], models: [{ id, name, excluded, runs }] }
//   POST /api/community             { on: true|false }  say yes or no (or change it later)
//   POST /api/community/exclude     { model, excluded }
//   POST /api/community/send        send what is ready now
//   POST /api/community/forget      delete every row sent from here, then start again as a new, unlinked setup
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// where rows go; set at publication (an empty value means the collection is not open yet)
const ENDPOINT = process.env.SWITCHBOARD_COMMUNITY_URL || '';
const SITE = process.env.SWITCHBOARD_COMMUNITY_SITE || ENDPOINT;
const BATCH = 50;
const RETRY = 10 * 60e3;        // when sending failed, the next try
const HOLD = 10 * 60e3;         // a row waits this long after its run ends, so a model can still be left out

const sha = x => crypto.createHash('sha256').update(x).digest('hex');

// ISO week, such as 2026-W51 (the week, not the day, so a row cannot be matched to a moment)
function isoWeek(t) {
  const d = new Date(t); const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const year = d.getUTCFullYear(); const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d - jan4) / 864e5 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

// a plain version: semver, a build number (b5123) or a commit. A custom build's string can hold user@host or a path.
function versionOf(v) {
  const build = String(v || '').match(/^version:\s*(\d{3,6})\b/i);   // llama.cpp: "version: 5123 (abc1234)"
  if (build) return `b${build[1]}`;
  const m = String(v || '').match(/(?:^|[\s(:=v])(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]{1,20})?|b\d{3,6}|[0-9a-f]{7,40})(?=$|[\s),;])/i);
  const s = m ? m[1] : null;
  return s && /^[\w.+-]{1,40}$/.test(s) ? s : null;
}

// Publishers whose repos are public and do not name a private person's own work. A repo from anyone else is described
// by architecture, size and quant only: "jdoe/my-finetune-GGUF" is public, but it names its owner and their work.
const KNOWN_PUBLISHERS = new Set(['bartowski', 'unsloth', 'lmstudio-community', 'thebloke', 'mradermacher', 'quantfactory', 'ggml-org', 'qwen', 'meta-llama',
  'mistralai', 'google', 'microsoft', 'deepseek-ai', 'nvidia', 'openai', 'ibm-granite', 'allenai', 'huggingfacetb', 'nousresearch', 'tiiuae', '01-ai', 'thudm',
  'zai-org', 'moonshotai', 'baidu', 'tencent', 'stabilityai', 'black-forest-labs', 'second-state', 'nomic-ai', 'baai', 'intfloat', 'sentence-transformers',
  'alibaba-nlp', 'jinaai', 'liquidai', 'coherelabs', 'cohereforai', 'amd', 'apple', 'facebook', 'openbmb', 'internlm', 'mlx-community', 'ollama', 'xai-org',
  'minimaxai', 'stepfun-ai', 'swiss-ai', 'servicenow-ai', 'arcee-ai', 'gpustack', 'ggerganov']);
// The model, by its public source when there is one, else by its shape only (the private-model rule). The repo comes
// only from where the file was downloaded (the Hugging Face cache or Switchboard's own downloads), never from a name
// written inside the file, and Hugging Face is never asked whether a name exists.
function modelOf(run, m) {
  const meta = (m && m.meta) || {};
  const repo = m && typeof m.repo === 'string' && /^[\w.-]{1,64}\/[\w.-]{1,96}$/.test(m.repo) && KNOWN_PUBLISHERS.has(m.repo.split('/')[0].toLowerCase()) ? m.repo : null;
  const quant = String(run.quant || (m && m.quant) || '').match(/^[\w.+-]{1,24}$/) ? String(run.quant || m.quant) : null;
  const format = String(run.format || (m && m.format) || '').match(/^[a-z0-9_-]{1,20}$/) ? String(run.format || m.format) : null;
  if (repo) return { repo, quant, format };
  return { repo: null, arch: meta.arch && /^[\w.-]{1,40}$/.test(meta.arch) ? String(meta.arch) : null,
    params: meta.params && /^[\d.]+\s?[KMBT]?$/i.test(meta.params) ? String(meta.params).replace(/\s/g, '') : null, quant, format };
}

// A graphics card's public name. Anything not recognisably a released card (an engineering sample says "NVIDIA
// Graphics Device", which tells who the person works for) becomes "unlisted GPU".
const FAMILY = /\b(RTX|GTX|TITAN|Quadro|Tesla|Radeon|Instinct|Arc|Iris|UHD Graphics|Apple M\d|GH200|GB\d{2,3}|DGX|[ABHL]\d{2,3}[A-Z]?|V100|P100|T4)\b/i;
const NOT_RELEASED = /graphics device|engineering|sample|unknown|generic|basic (display|render)|microsoft|virtual|llvmpipe|swiftshader/i;
function gpuName(name) {
  if (!name) return null;
  return String(name).split(/\s*\+\s*/).map(g => {
    const s = g.replace(/\((R|TM)\)/gi, '').replace(/^(NVIDIA|AMD|Intel)\s+/i, '').replace(/^GeForce\s+/i, '').replace(/\s+/g, ' ').trim();
    return s && s.length <= 60 && FAMILY.test(s) && /\d/.test(s) && !NOT_RELEASED.test(s) && /^[\w .+()-]+$/.test(s) ? s : 'unlisted GPU';
  }).join(' + ').slice(0, 120);
}
// the card's memory as a tier, not an exact figure
const TIERS = [2, 4, 6, 8, 10, 11, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 192];
function memTier(mb) {
  if (!Number.isFinite(+mb) || +mb <= 0) return null;
  const gb = +mb / 1024; let t = null;
  for (const x of TIERS) if (gb >= x * 0.9) t = x;
  return t ? `${t}GB` : '<2GB';
}
// whether the model ran on the graphics card: its memory went up by more than a little, or the card was busy
function ranOnGpu(run) {
  if (!run.gpu) return false;
  if (run.peakVramMb != null) return run.peakVramMb > 256;
  if (run.gpuUtil != null) return run.gpuUtil > 10;
  return null;
}
const outcomeOf = run => (run.ended === 'failed' ? 'fails' : (run.requests || []).some(q => q.status >= 200 && q.status < 300) ? 'works' : null);

// one finished run, as it would be sent: the whole compat/1 row
function compatOf(run, m, salt) {
  const outcome = outcomeOf(run);
  if (!outcome) return null;
  const f = run.failure;
  return {
    v: 'compat/1',
    id: sha(`${salt}:${run.id}`).slice(0, 24),
    week: isoWeek(run.startedAt),
    engine: { id: /^[a-z0-9][a-z0-9._-]{0,47}$/.test(run.engine || '') ? run.engine : null, version: versionOf(run.engineVersion) },
    model: modelOf(run, m),
    gpu: { name: gpuName(run.gpu), mem: memTier(run.vramTotalMb) },
    os: ['win32', 'linux', 'darwin'].includes((run.host || {}).os) ? run.host.os : null,
    outcome,
    failure: outcome === 'fails' && f ? { kind: /^[a-z-]{1,24}$/.test(f.kind || '') ? f.kind : 'other', phase: f.phase === 'running' ? 'running' : 'loading' } : null,
    onGpu: ranOnGpu(run),
  };
}

module.exports = ctx => {
  const RUNS = path.join(ctx.DATA, 'metrics', 'runs');
  const cfg = () => {
    const c = ctx.config.community = ctx.config.community && typeof ctx.config.community === 'object' ? ctx.config.community : {};
    if (!c.sent || typeof c.sent !== 'object') c.sent = {};
    if (!Array.isArray(c.excluded)) c.excluded = [];
    delete c.history;                                       // runs from before saying yes are never sent (an older choice is dropped)
    return c;
  };
  const endpoint = () => String(cfg().endpoint || ENDPOINT).replace(/\/+$/, '');
  const newIdentity = c => { c.install = crypto.randomBytes(16).toString('hex'); c.secret = crypto.randomBytes(32).toString('hex'); c.salt = crypto.randomBytes(16).toString('hex'); c.sent = {}; c.sentCount = 0; };
  const libModel = id => ((ctx.lib && ctx.lib()) || { models: [] }).models.find(m => m.id === id) || null;
  let timer = null, sending = null, soon = null;

  function runs() {
    let files = []; try { files = fs.readdirSync(RUNS).filter(f => /^[\w.-]+\.json$/.test(f)); } catch { return []; }
    const out = [];
    for (const f of files) { try { const r = JSON.parse(fs.readFileSync(path.join(RUNS, f), 'utf8')); if (r && r.endedAt && outcomeOf(r)) out.push(r); } catch { /* being written */ } }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }
  // runs ready to send: finished after saying yes, held 10 minutes, not sent, model not left out
  function waiting(now = Date.now()) {
    const c = cfg(); if (!c.on || !c.joinedAt) return [];
    return runs().filter(r => !c.sent[r.id] && !c.excluded.includes(r.model) && r.startedAt >= c.joinedAt && r.endedAt <= now - HOLD);
  }
  const held = () => { const c = cfg(); if (!c.on || !c.joinedAt) return 0; const now = Date.now(); return runs().filter(r => !c.sent[r.id] && !c.excluded.includes(r.model) && r.startedAt >= c.joinedAt && r.endedAt > now - HOLD).length; };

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
          const rows = batch.map(r => compatOf(r, libModel(r.model), c.salt)).filter(Boolean);
          const res = await fetch(`${endpoint()}/v1/compat`, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ install: c.install, secret: c.secret, rows }), signal: AbortSignal.timeout(30000) });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(j.error || `The collection answered ${res.status}.`);
          const now = Date.now(); for (const r of batch) c.sent[r.id] = now;
          const n = j.accepted != null ? j.accepted : rows.length;
          total += n; c.sentCount = (c.sentCount || 0) + n;
          c.lastSent = now; c.lastError = null; ctx.saveConfig();
          if (!force) break;                                 // one batch at a time unless asked
        }
      } catch (e) { c.lastError = e.message; ctx.saveConfig(); if (force) throw e; }
      finally { sending = null; }
      return { sent: total };
    })();
    return sending;
  }
  // after a run ends, once its hold is over
  const sendLater = () => { clearTimeout(soon); soon = setTimeout(() => send(true).catch(() => {}), HOLD + 5000); soon.unref && soon.unref(); };
  const tick = () => { if (cfg().on && waiting().length) send(true).catch(() => {}); };

  function state() {
    const c = cfg();
    return { on: !!c.on, asked: !!c.asked, available: !!endpoint(), site: String(c.site || SITE || endpoint()).replace(/\/+$/, '') || null,
      finishedRuns: runs().length, joinedAt: c.joinedAt || null, sentCount: c.sentCount || 0, lastSent: c.lastSent || null, lastError: c.lastError || null,
      waiting: c.on ? waiting().length : 0, held: held(), excluded: c.excluded.length, holdMinutes: HOLD / 60e3 };
  }

  return {
    ready: async () => {
      ctx.bus = ctx.bus || new (require('events'))();
      ctx.bus.on('run-finished', () => { if (cfg().on) sendLater(); });
      timer = setInterval(tick, RETRY); timer.unref && timer.unref(); setTimeout(tick, 15000).unref();
    },
    status: () => ({ on: !!cfg().on, asked: !!cfg().asked, available: !!endpoint() }),
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'community') return false;
      const c = cfg();
      if (!p[1] && M === 'GET') return ctx.send(res, 200, state()), true;
      if (!p[1] && M === 'POST') {
        if (body && body.on === true) {
          if (!endpoint()) return ctx.fail(res, 400, 'The community collection is not open yet.'), true;
          if (!c.install) newIdentity(c);
          c.on = true; c.asked = Date.now(); c.joinedAt = Date.now(); c.lastError = null;   // only runs from now on
        } else if (body && body.on === false) { c.on = false; c.asked = c.asked || Date.now(); }
        ctx.saveConfig(); return ctx.send(res, 200, state()), true;
      }
      if (p[1] === 'preview' && M === 'GET') {
        const all = runs(); const salt = c.salt || 'preview';
        const pend = c.on ? all.filter(r => !c.sent[r.id] && !c.excluded.includes(r.model) && r.startedAt >= (c.joinedAt || Infinity)) : all.filter(r => !c.excluded.includes(r.model));
        const byModel = new Map();
        for (const r of all) { const m = libModel(r.model); const o = byModel.get(r.model) || { id: r.model, name: (m && m.name) || r.modelName || 'Model', excluded: c.excluded.includes(r.model), runs: 0 }; o.runs++; byModel.set(r.model, o); }
        return ctx.send(res, 200, { rows: pend.slice(-20).reverse().map(r => compatOf(r, libModel(r.model), salt)).filter(Boolean), count: pend.length, models: [...byModel.values()].sort((a, b) => b.runs - a.runs) }), true;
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
          if (!r.ok) { const j = r.json ? await r.json().catch(() => ({})) : {}; return ctx.fail(res, 502, `The collection could not be reached to delete your rows${j.error ? `: ${j.error}` : ''}. Nothing was changed here. Try again later.`), true; }
        }
        newIdentity(c); c.on = false; c.joinedAt = null; c.lastSent = null; c.lastError = null;
        ctx.saveConfig(); return ctx.send(res, 200, state()), true;
      }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
  };
};
module.exports.compatOf = compatOf;
module.exports._test = { versionOf, gpuName, memTier, isoWeek, modelOf, HOLD };
