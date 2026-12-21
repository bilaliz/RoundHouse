// Chat helpers: what the Chat page needs beyond chat (speech to text, pictures, reading aloud, seeing pictures), found
// running or started by itself. The window asks for a capability; this finds a running model that can do it, or starts
// the one chosen in Settings (Chat helpers) and waits until it is ready. Models started here stop again when idle.
//   GET  /api/assist                    { settings, choices, engines }
//   POST /api/assist                    { ...settings to change }
//   GET  /api/assist/plan?capability=   what ensure would do: { state: 'running'|'starting'|'start', modelName, engineName }
//   POST /api/assist/ensure             { capability }  -> { id, alias, modelName, engineName, engine, started }
//   POST /api/assist/transcribe         { audio: base64 WAV, language? } -> { text, ms, model }   (starts speech to text)
//   POST /api/assist/vision-restart     { instance } -> the same model started again with its vision projector
//   GET  /api/assist/prompts            { prompts: [{ name, title, text, at }] }
//   POST /api/assist/prompts            { name, title, text, was? }   DELETE /api/assist/prompts/<name>
// Capabilities: speech (speech to text), image (make pictures), tts (read aloud with an engine), vision (see pictures).
// Settings live in config.assist; saved prompts in data/assist/prompts.json; which running models this started in
// data/assist/started.json, so a restart of RoundHouse still stops them when idle.
'use strict';
const fs = require('fs');
const path = require('path');
const media = require('./media');
const store = require('./presets/store');

const CAPS = ['speech', 'image', 'tts', 'vision'];
const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const RESERVED = new Set(['image', 'help', 'prompts']);
const VISIONY = /(^|[-_ .])(vl|vision|llava|pixtral|moondream|minicpm-?v|gemma-?3|gemma-?4|qwen\d?(\.\d)?-?vl|internvl|smolvlm|idefics|mllama)([-_ .]|$)/i;
const DEFAULTS = { speechModel: '', imageModel: '', imageSize: '', improvePrompt: false, ttsModel: '', ttsVoice: '', browserVoice: '', speechRate: 1,
  readAloud: false, sendOnStop: false, visionModel: '', idleMinutes: 15 };

const err = (message, status = 409, code = 'unavailable') => Object.assign(new Error(message), { status, code });

module.exports = ctx => {
  const S = store(ctx);
  const DIR = path.join(ctx.DATA, 'assist');
  const STARTED = path.join(DIR, 'started.json');
  const PROMPTS = path.join(DIR, 'prompts.json');
  const cfg = () => {
    const c = ctx.config.assist && typeof ctx.config.assist === 'object' ? ctx.config.assist : (ctx.config.assist = {});
    for (const [k, v] of Object.entries(DEFAULTS)) if (typeof c[k] !== typeof v) c[k] = v;
    return c;
  };
  const mine = new Map();       // instance id -> { cap, lastUse }   started here
  const pending = new Map();    // capability -> Promise while a model starts
  const loading = new Map();    // capability -> { modelName, engineName, since }
  const busy = new Map();       // instance id -> requests in flight
  const saveMine = () => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(STARTED, JSON.stringify(Object.fromEntries(mine), null, 1)); } catch (e) { console.error(`Chat helpers: ${e.message}`); } };
  const log = t => console.log(`Chat helpers: ${t}`);
  const ready = () => ctx.runner.list().filter(i => i.status === 'ready');
  const model = id => ctx.lib().models.find(m => m.id === id) || null;
  const manifests = () => ctx.engines.load().filter(m => !m.broken);
  const ttsEngines = () => manifests().filter(m => /text[- ]to[- ]speech|\btts\b/i.test(`${m.name} ${m.tagline || ''}`)).map(m => m.id);
  const engineName = id => { const m = ctx.manifestOf(id); return m ? m.name : id; };
  const visionFeature = () => ctx.features().find(f => f.name === 'vision');
  const projectorFor = m => { const v = visionFeature(); if (!v || !v.match || !m) return null; try { return v.match(m).pick; } catch { return null; } };

  // ---- what a running model can do ----
  const kinds = i => media.kindsOf(i, model(i.model), ctx.manifestOf(i.engine));
  const canSee = i => {
    const args = (i.args || []).join(' ');
    if (/--mmproj|--clip[-_]?model|--vision/.test(args)) return true;
    if (i.format === 'gguf' && i.kind !== 'service') return false;
    return VISIONY.test(`${i.modelName} ${i.serviceModel || ''}`);
  };
  const able = (cap, i) => (cap === 'speech' ? kinds(i).has('speech') : cap === 'image' ? kinds(i).has('images') : cap === 'tts' ? kinds(i).has('speak') : canSee(i));

  // ---- the models that could be chosen for each capability ----
  // which engines can run a model (the library itself does not say; the core works it out per request)
  const withRuns = models => { const ms = manifests(); return models.map(m => ({ ...m, runs: ms.filter(e => { try { return ctx.engines.runsOn(e, m); } catch { return false; } }).map(e => e.id) })); };
  function choices() {
    const lib = withRuns(ctx.lib().models.filter(m => m.category !== 'projector' && m.category !== 'embedding')); const tts = ttsEngines();
    const byName = (a, b) => (a.size || 0) - (b.size || 0) || a.name.localeCompare(b.name);
    const view = (m, engine, extra = {}) => ({ id: m.id, name: m.name, size: m.size || 0, engine, engineName: engineName(engine), ...extra });
    const speech = lib.filter(m => (m.runs || []).includes('whisper-cpp') || (m.category === 'speech' && (m.runs || []).length)).sort(byName).map(m => view(m, (m.runs || []).includes('whisper-cpp') ? 'whisper-cpp' : m.runs[0]));
    const image = lib.filter(m => (m.runs || []).includes('sd-cpp')).sort(byName).map(m => view(m, 'sd-cpp'));
    const speak = lib.filter(m => (m.runs || []).some(r => tts.includes(r))).sort(byName).map(m => view(m, m.runs.find(r => tts.includes(r))));
    const vision = [];
    for (const m of lib.filter(x => x.category === 'chat')) {
      if (m.format === 'gguf') {
        const pick = projectorFor(m); if (!pick || !pick.sure) continue;
        const plans = S.plansForModel(m.id).map(p => p.engine);
        const engine = ['llama-cpp', 'koboldcpp', ...plans].find(e => (m.runs || []).includes(e)) || (m.runs || [])[0];
        if (engine) vision.push(view(m, engine, { projector: pick.name }));
      } else if (VISIONY.test(`${m.name} ${m.repo || ''}`) && (m.runs || []).length) vision.push(view(m, (S.planForModel(m.id) || {}).engine || m.runs[0]));
    }
    return { speech, image, tts: speak, vision: vision.sort(byName) };
  }
  // The chosen model for a capability, or the best default: the small English Whisper, the sdxs picture model.
  function chosen(cap, list = choices()[cap]) {
    const c = cfg(); const want = { speech: c.speechModel, image: c.imageModel, tts: c.ttsModel, vision: c.visionModel }[cap];
    if (want) return list.find(x => x.id === want) || null;
    if (cap === 'speech') return list.find(x => /base\.en/i.test(x.name)) || list.find(x => /\.en$/i.test(x.name)) || list[0] || null;
    if (cap === 'image') return list.find(x => /sdxs/i.test(x.name)) || list.find(x => /turbo/i.test(x.name)) || list[0] || null;
    return null;                                               // reading aloud and seeing pictures: only what the user chose
  }

  // ---- plain-word reasons when nothing can do it ----
  async function installedAny(ids) { for (const id of ids) { const m = ctx.manifestOf(id); if (m && (await ctx.installed(m, 30000)).found) return m; } return null; }
  async function why(cap) {
    const c = cfg();
    if (cap === 'speech') {
      if (!await installedAny(['whisper-cpp'])) return err('No speech-to-text engine is installed. The Engines page has whisper.cpp.', 409, 'no_engine');
      if (c.speechModel && !model(c.speechModel)) return err('The speech-to-text model chosen in Settings is no longer in your library. Choose another under Chat helpers.', 409, 'no_model');
      return err('whisper.cpp is installed, but no Whisper model is in your model folders. Download ggml-base.en.bin from huggingface.co/ggerganov/whisper.cpp into a model folder.', 409, 'no_model');
    }
    if (cap === 'image') {
      if (!await installedAny(['sd-cpp'])) return err('No picture engine is installed. The Engines page has stable-diffusion.cpp.', 409, 'no_engine');
      if (c.imageModel && !model(c.imageModel)) return err('The picture model chosen in Settings is no longer in your library. Choose another under Chat helpers.', 409, 'no_model');
      return err('stable-diffusion.cpp is installed, but no picture model it can run is in your model folders (for example sdxs or SD Turbo in one GGUF file).', 409, 'no_model');
    }
    if (cap === 'tts') return err('No text-to-speech engine is set up, so answers are read with this computer\'s own voice.', 409, 'browser');
    return c.visionModel && !model(c.visionModel) ? err('The model for pictures chosen in Settings is no longer in your library. Choose another under Chat helpers.', 409, 'no_model')
      : err('No running model can see pictures, and none is chosen for pictures. Choose one in Settings under Chat helpers.', 409, 'no_model');
  }

  // ---- finding or starting ----
  const view = (i, started) => ({ id: i.id, alias: i.alias, modelName: i.modelName, engine: i.engine, engineName: i.engineName, started: !!started });
  const touch = id => { if (mine.has(id)) mine.get(id).lastUse = Date.now(); };
  function runningFor(cap, pick) {
    const r = ready().filter(i => able(cap, i));
    return (pick && r.find(i => i.model === pick.id && i.engine === pick.engine)) || (pick && r.find(i => i.model === pick.id)) || r[0] || null;
  }
  async function plan(cap) {
    if (!CAPS.includes(cap)) throw err('Unknown helper.', 400, 'bad');
    if (cap === 'tts' && !cfg().ttsModel) throw err('Answers are read with this computer\'s own voice.', 409, 'browser');
    const pick = chosen(cap);
    const i = runningFor(cap, pick);
    if (i) return { state: 'running', modelName: i.modelName, engineName: i.engineName, alias: i.alias, id: i.id };
    if (!pick) throw await why(cap);
    const m = ctx.manifestOf(pick.engine);
    if (!m || !(await ctx.installed(m, 30000)).found) throw await why(cap);
    const starting = ctx.runner.list().find(x => x.model === pick.id && x.status === 'starting');
    return { state: starting || pending.has(cap) ? 'starting' : 'start', modelName: pick.name, engineName: m.name, engine: m.id, model: pick.id };
  }
  async function valuesFor(cap, pick, m) {
    const s = S.lastSettings(m.id, pick.id); const values = { ...s.values };
    if (cap === 'image' && /sdxs|turbo|lightning|lcm|hyper/i.test(pick.name) && !('--steps' in values)) { values['--steps'] = '1'; values['--cfg-scale'] = '1'; }
    if (cap === 'vision' && pick.projector) {
      const lm = model(pick.id); const proj = projectorFor(lm);
      const exe = (await ctx.installed(m, 30000)).exe; let flag = '--mmproj';
      try { const o = await ctx.engines.options(m, exe); const f = o.options.find(x => /^--mmproj$/.test(x.flag) || (x.aliases || []).includes('--mmproj')) || o.options.find(x => /mmproj/.test(x.flag)); if (f) flag = f.flag; } catch { /* the usual name */ }
      if (proj && !Object.keys(values).some(k => /mmproj/.test(k))) values[flag] = proj.file;
    }
    return { values, extra: s.extra || '' };
  }
  function ensure(cap) {
    if (pending.has(cap)) return pending.get(cap);
    const job = (async () => {
      const p = await plan(cap);
      if (p.state === 'running') { touch(p.id); return view(ctx.runner.get(p.id) || p); }
      const pick = chosen(cap); const m = ctx.manifestOf(pick.engine);
      loading.set(cap, { modelName: pick.name, engineName: m.name, since: Date.now() });
      try {
        let inst = ctx.runner.list().find(x => x.model === pick.id && x.status === 'starting');
        let started = false;
        if (!inst) {
          const { values, extra } = await valuesFor(cap, pick, m);
          log(`starting ${pick.name} on ${m.name} for ${cap}`);
          try { inst = await ctx.startModel({ engine: m.id, model: pick.id, values, extra, by: 'assist', pinned: false }); }
          catch (e) { throw err(`${m.name} could not start ${pick.name}: ${e.message}`, 503, 'start_failed'); }
          mine.set(inst.id, { cap, lastUse: Date.now() }); saveMine(); started = true;
        }
        const ms = Math.min(((m.ready && +m.ready.timeoutSec) || 600) * 1000, 3600000);
        const ok = await ctx.waitReady(inst.id, ms);
        const now = ctx.runner.get(inst.id);
        if (!ok) {
          if (started && now && now.status === 'starting') { await ctx.stopModel(inst.id, { by: 'roundhouse', why: 'not-ready-in-time' }).catch(() => {}); mine.delete(inst.id); saveMine(); }
          const reason = now && now.reason ? ` ${now.reason}` : now && now.status === 'starting' ? ' It was still loading after a long wait, so it was stopped.' : '';
          throw err(`${pick.name} did not become ready on ${m.name}.${reason}`, 503, 'not_ready');
        }
        touch(inst.id);
        return view(now, started);
      } finally { loading.delete(cap); }
    })();
    pending.set(cap, job);
    job.finally(() => pending.delete(cap)).catch(() => {});
    return job;
  }

  // The same model started again with its vision projector, on the same engine and the settings it was started with.
  async function visionRestart(id) {
    const i = ctx.runner.get(id);
    if (!i || i.status !== 'ready') throw err('That model is no longer running.', 404, 'gone');
    if (i.kind === 'service' || i.format !== 'gguf') throw err(`${i.engineName} decides by itself whether ${i.modelName} can see pictures.`, 409, 'bad');
    const lm = model(i.model); const proj = projectorFor(lm);
    if (!proj) throw err(`No vision projector made for ${i.modelName} is in your model folders.`, 409, 'no_model');
    const m = ctx.manifestOf(i.engine); if (!m) throw err('That engine is no longer in RoundHouse.', 409, 'bad');
    const { values, extra } = await valuesFor('vision', { id: lm.id, name: lm.name, projector: proj.name }, m);
    const was = mine.get(i.id);
    loading.set('vision', { modelName: i.modelName, engineName: i.engineName, since: Date.now() });
    try {
      log(`restarting ${i.modelName} on ${i.engineName} with the projector ${proj.name}`);
      await ctx.stopModel(i.id, { by: 'roundhouse', why: 'vision-restart' }).catch(() => {}); mine.delete(i.id);
      for (let k = 0; k < 40 && ctx.runner.list().some(x => x.id === i.id && (x.status === 'ready' || x.status === 'starting')); k++) await new Promise(r => setTimeout(r, 250));
      let inst;
      try { inst = await ctx.startModel({ engine: m.id, model: lm.id, values, extra, by: 'assist', pinned: false }); }
      catch (e) { throw err(`${m.name} could not start ${lm.name} again: ${e.message}`, 503, 'start_failed'); }
      if (was) { mine.set(inst.id, { ...was, lastUse: Date.now() }); }
      saveMine();
      const ok = await ctx.waitReady(inst.id, Math.min(((m.ready && +m.ready.timeoutSec) || 600) * 1000, 3600000));
      const now = ctx.runner.get(inst.id);
      if (!ok) throw err(`${lm.name} did not become ready again on ${m.name}.${now && now.reason ? ` ${now.reason}` : ''}`, 503, 'not_ready');
      return view(now, true);
    } finally { loading.delete('vision'); }
  }

  // ---- stop idle models this started ----
  function sweep() {
    const mins = cfg().idleMinutes; let changed = false;
    for (const [id, m] of mine) {
      const inst = ctx.runner.get(id);
      if (!inst || (inst.status !== 'ready' && inst.status !== 'starting')) { mine.delete(id); changed = true; continue; }
      if (!mins || inst.status !== 'ready' || busy.get(id) > 0 || [...pending.keys()].length) continue;
      if (Date.now() - Math.max(m.lastUse || 0, inst.readyAt || 0) >= mins * 60000) {
        log(`stopping ${inst.modelName}: not used for ${mins} minute${mins === 1 ? '' : 's'}`);
        mine.delete(id); changed = true; ctx.stopModel(id, { by: 'roundhouse', why: 'idle' }).catch(e => console.error(`Chat helpers: ${e.message}`));
      }
    }
    if (changed) saveMine();
  }
  let timer = null;

  // ---- saved prompts ----
  const readPrompts = () => { try { const j = JSON.parse(fs.readFileSync(PROMPTS, 'utf8')); return Array.isArray(j) ? j.filter(p => p && NAME.test(p.name)) : []; } catch { return []; } };
  const writePrompts = list => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(`${PROMPTS}.tmp`, JSON.stringify(list, null, 1)); fs.renameSync(`${PROMPTS}.tmp`, PROMPTS); };

  // ---- settings ----
  function settingsView() { const c = cfg(); const ch = choices(); return { settings: { ...c }, choices: ch, defaults: Object.fromEntries(CAPS.map(k => [k, (chosen(k, ch[k]) || {}).id || ''])) }; }
  async function engineState() {
    const one = async id => { const m = ctx.manifestOf(id); return m ? { id, name: m.name, found: !!(await ctx.installed(m, 1500)).found } : { id, name: id, found: false }; };
    return { speech: await one('whisper-cpp'), image: await one('sd-cpp') };
  }
  function setSettings(b) {
    const c = cfg(); const ch = choices();
    const pickIn = (k, cap) => { if (!(k in b)) return; const v = String(b[k] || ''); if (v && !ch[cap].some(x => x.id === v)) throw err('That model cannot be used for this.', 400, 'bad'); c[k] = v; };
    pickIn('speechModel', 'speech'); pickIn('imageModel', 'image'); pickIn('ttsModel', 'tts'); pickIn('visionModel', 'vision');
    for (const k of ['improvePrompt', 'readAloud', 'sendOnStop']) if (k in b) c[k] = !!b[k];
    if ('imageSize' in b) { const v = String(b.imageSize || ''); if (v && !/^\d{3,4}x\d{3,4}$/.test(v)) throw err('Choose a size such as 512x512.', 400, 'bad'); c.imageSize = v; }
    for (const k of ['ttsVoice', 'browserVoice']) if (k in b) c[k] = String(b[k] || '').slice(0, 200);
    if ('speechRate' in b) { const n = +b.speechRate; if (!(n >= 0.5 && n <= 2)) throw err('Choose a speed from 0.5 to 2.', 400, 'bad'); c.speechRate = Math.round(n * 100) / 100; }
    if ('idleMinutes' in b) { const n = Number(b.idleMinutes); if (!Number.isFinite(n) || n < 0 || n > 10080) throw err('Choose a number of minutes from 0 to 10080. 0 means never.', 400, 'bad'); c.idleMinutes = Math.round(n); }
    ctx.saveConfig();
  }

  const answer = (res, e) => ctx.send(res, e.status || 500, { error: e.message, code: e.code || 'failed' });

  return {
    ready: async () => {
      try { for (const [id, m] of Object.entries(JSON.parse(fs.readFileSync(STARTED, 'utf8')))) { const i = ctx.runner.get(id); if (i && (i.status === 'ready' || i.status === 'starting')) mine.set(id, m); } } catch { /* none yet */ }
      saveMine(); cfg();
      timer = setInterval(sweep, 15000); timer.unref();
    },
    quit: async () => { clearInterval(timer); },
    requestStarted: r => { touch(r.instance); busy.set(r.instance, (busy.get(r.instance) || 0) + 1); },
    afterRequest: r => { touch(r.instance); busy.set(r.instance, Math.max(0, (busy.get(r.instance) || 1) - 1)); },
    status: () => ({ idleMinutes: cfg().idleMinutes, loading: Object.fromEntries(loading), started: Object.fromEntries([...mine].map(([id, m]) => [id, { cap: m.cap, lastUse: m.lastUse }])) }),

    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'assist') return false;
      try {
        if (!p[1]) {
          if (M === 'POST') setSettings(body || {});
          else if (M !== 'GET') throw err('Not allowed.', 405, 'bad');
          ctx.send(res, 200, { ...settingsView(), engines: await engineState() }); return true;
        }
        if (p[1] === 'plan' && M === 'GET') { ctx.send(res, 200, await plan(String(url.searchParams.get('capability') || ''))); return true; }
        if (p[1] === 'ensure' && M === 'POST') { ctx.send(res, 200, await ensure(String(body.capability || ''))); return true; }
        if (p[1] === 'transcribe' && M === 'POST') {
          const wav = Buffer.from(String(body.audio || ''), 'base64');
          if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF') throw err('Send the audio as a WAV file.', 400, 'bad');
          const got = await ensure('speech'); const i = ctx.runner.get(got.id);
          if (!i || i.status !== 'ready') throw err('The speech-to-text model stopped. Try again.', 503, 'gone');
          const t0 = Date.now(); busy.set(i.id, (busy.get(i.id) || 0) + 1);
          try {
            const text = await media.transcribe(ctx, i, wav, { language: body.language ? String(body.language).slice(0, 12) : '' });
            ctx.send(res, 200, { text, ms: Date.now() - t0, model: i.modelName, engineName: i.engineName, started: got.started });
          } catch (e) { throw err(`${i.engineName} could not transcribe this: ${e.message}`, 502, 'failed'); }
          finally { busy.set(i.id, Math.max(0, (busy.get(i.id) || 1) - 1)); touch(i.id); }
          return true;
        }
        if (p[1] === 'vision-restart' && M === 'POST') { ctx.send(res, 200, await visionRestart(String(body.instance || ''))); return true; }
        if (p[1] === 'prompts') {
          let list = readPrompts();
          if (M === 'POST') {
            const name = String(body.name || '').trim().toLowerCase().replace(/^\//, '');
            if (!NAME.test(name)) throw err('Use a short name of letters, numbers, - or _, such as summary.', 400, 'bad');
            if (RESERVED.has(name)) throw err(`/${name} is already a command. Choose another name.`, 400, 'bad');
            const text = String(body.text || '').slice(0, 20000); if (!text.trim()) throw err('Type the text of the prompt.', 400, 'bad');
            const was = String(body.was || '');
            if (list.some(x => x.name === name && x.name !== was)) throw err(`A prompt named /${name} already exists.`, 409, 'taken');
            list = list.filter(x => x.name !== was && x.name !== name);
            list.push({ name, title: String(body.title || '').trim().slice(0, 120), text, at: Date.now() });
            list.sort((a, b) => a.name.localeCompare(b.name)); writePrompts(list);
          } else if (M === 'DELETE' && p[2]) { list = list.filter(x => x.name !== p[2]); writePrompts(list); }
          else if (M !== 'GET') throw err('Not allowed.', 405, 'bad');
          ctx.send(res, 200, { prompts: list }); return true;
        }
        throw err('Not found.', 404, 'bad');
      } catch (e) { if (!res.headersSent) answer(res, e); return true; }
    },
  };
};
