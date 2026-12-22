// How each engine takes the Try page's picture settings (spec section 31, a plug-in's "pictures"), shared by the window
// (public/features/media.js builds the request with it), the plug-in check (lib/engines.js) and the tests.
//
//   "pictures": {
//     "names":    { "steps": "num_inference_steps", "guidance": "guidance_scale", ... }   the engine's field for a setting
//     "limits":   { "steps": [1, 200], "guidance": [0, 20], "count": [1, 10] }            [lowest, highest] a value must be in
//     "ignores":  ["negative"], "why": { "negative": "..." }                             settings the engine does not take
//     "inPrompt": { "tag": "sd_cpp_extra_args", "settings": ["steps", "seed"] }          sent as JSON inside the prompt
//     "slots":    true                                    ComfyUI: each model's workflow says which settings it takes
//     "usual":    [{ "match": "z-image", "steps": 9, "source": "https://…" }]             what a setting is when nobody sets it
//     "ask":      { "http": "GET /…", "usual": { "steps": "defaults.steps" } }            where the running engine says so
//     "seed":     "random"                               the engine has one fixed seed, so a request without one gets a random one
//     "checked":  "0.34.0"                                the engine version these were checked against
//   }
(() => {
  const node = typeof module === 'object' && module.exports; const A = node ? require('./media-ask.js') : window.SBAsk;
  const SETTINGS = ['steps', 'guidance', 'negative', 'seed', 'size', 'count'];
  const LABELS = { steps: 'Steps', guidance: 'Prompt strength', negative: 'Leave out', seed: 'Seed', size: 'Size', count: 'Pictures' };
  const NUMBERS = ['steps', 'guidance', 'seed', 'count'];
  const USUAL = ['size', 'steps', 'guidance'];
  // What the page sent before any plug-in said otherwise: OpenAI's fields and the common extra ones.
  const PLAIN = { steps: 'steps', guidance: 'cfg_scale', negative: 'negative_prompt', seed: 'seed', size: 'size', count: 'n' };
  const FIELD = /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*$/;
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

  // The reason a plug-in's "pictures" is wrong, or null.
  function check(b) {
    if (!isObj(b)) return 'must be an object.';
    const known = k => SETTINGS.includes(k);
    const extra = Object.keys(b).filter(k => !['names', 'limits', 'ignores', 'why', 'inPrompt', 'slots', 'usual', 'ask', 'seed', 'checked'].includes(k));
    if (extra.length) return `has ${extra.map(k => `"${k}"`).join(', ')}, which RoundHouse does not know. It knows names, limits, ignores, why, inPrompt, slots, usual, ask, seed and checked.`;
    if (b.names != null) {
      if (!isObj(b.names)) return '"names" must map a setting to the engine\'s field for it, such as { "steps": "num_inference_steps" }.';
      for (const [k, v] of Object.entries(b.names)) if (!known(k) || typeof v !== 'string' || !FIELD.test(v)) return `"names" cannot name "${k}" ${JSON.stringify(v)}. The settings are ${SETTINGS.join(', ')}.`;
    }
    if (b.limits != null) {
      if (!isObj(b.limits)) return '"limits" must give [lowest, highest] for a number setting, such as { "steps": [1, 200] }.';
      for (const [k, v] of Object.entries(b.limits)) if (!NUMBERS.includes(k) || !Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite) || v[0] > v[1]) return `"limits" for "${k}" must be [lowest, highest] of ${NUMBERS.join(', ')}.`;
    }
    if (b.ignores != null && (!Array.isArray(b.ignores) || !b.ignores.every(known))) return `"ignores" must list settings: ${SETTINGS.join(', ')}.`;
    if ((b.ignores || []).some(k => k === 'size')) return '"ignores" cannot list size: every picture engine takes one.';
    if (b.why != null && (!isObj(b.why) || !Object.entries(b.why).every(([k, v]) => known(k) && typeof v === 'string' && v.trim()))) return '"why" must give one plain sentence for a setting it names.';
    if (b.inPrompt != null) {
      const p = b.inPrompt;
      if (!isObj(p) || typeof p.tag !== 'string' || !/^[A-Za-z_][\w-]*$/.test(p.tag) || !Array.isArray(p.settings) || !p.settings.length || !p.settings.every(known) || p.settings.includes('size') || p.settings.includes('count'))
        return '"inPrompt" needs "tag" (the name of the tag the engine reads from the prompt) and "settings" (which settings go in it; not size or count).';
    }
    if (b.seed != null && b.seed !== 'random') return '"seed" may only be "random": the engine uses one fixed seed when none is given, so RoundHouse picks one.';
    if (b.usual != null && A.check(b.usual, USUAL)) return A.check(b.usual, USUAL);
    if (b.ask != null) {
      const a = b.ask; const V = node ? require('./media-videos.js') : window.SBVideos;
      if (!isObj(a) || Object.keys(a).some(k => !['http', 'usual'].includes(k)) || typeof a.http !== 'string' || !/^GET \/[\w./-]*$/.test(a.http) || a.http.includes('..') || a.http.includes('//')) return '"ask" needs "http", such as "GET /v1/capabilities", and "usual", where its answer gives each setting.';
      if (V.checkAnswer(a.usual)) return V.checkAnswer(a.usual);
    }
    if (b.slots != null && b.slots !== true) return '"slots" must be true (each model\'s workflow says which settings it takes) or left out.';
    if (b.checked != null && (typeof b.checked !== 'string' || !b.checked.trim())) return '"checked" must name the engine version these were checked with.';
    return null;
  }

  // Whether a setting reaches this engine: { on: true } or { on: false, why }. perModel (ComfyUI): { has: [...], workflow }.
  function state(setting, engine, perModel) {
    const b = (engine && engine.pictures) || null; const name = (engine && engine.name) || 'This engine';
    if (b && (b.ignores || []).includes(setting)) return { on: false, why: (b.why && b.why[setting]) || `${name}'s plug-in says the engine does not take it${b.checked ? ` (checked with version ${b.checked})` : ''}, so RoundHouse does not send it.` };
    if (setting === 'size' && perModel && perModel.noSize) return { on: false, why: `${perModel.workflow} has its own size, so RoundHouse does not send one.` };
    if (b && b.slots && setting !== 'size' && setting !== 'count') {
      if (!perModel || !Array.isArray(perModel.has)) return { on: false, why: `RoundHouse does not know which settings this model's ${name} workflow takes.` };
      if (!perModel.has.includes(setting)) return { on: false, why: `${perModel.workflow || `RoundHouse's ${name} workflow`} has no place for it, so RoundHouse does not send it.` };
    }
    return { on: true };
  }
  // The limits a setting is kept within for this engine (and model): [lowest, highest] or null.
  function limits(setting, engine, perModel) {
    const own = perModel && perModel.limits && perModel.limits[setting];
    if (Array.isArray(own)) return own;
    const b = (engine && engine.pictures) || null;
    return (b && b.limits && b.limits[setting]) || null;
  }

  const put = (o, dotted, v) => { const ks = dotted.split('.'); let at = o; for (const k of ks.slice(0, -1)) { if (!isObj(at[k])) at[k] = {}; at = at[k]; } at[ks[ks.length - 1]] = v; };
  const fmt = n => (Math.abs(n) >= 10000 ? n.toLocaleString('en-US') : String(n));
  // The request body for one picture: { model, prompt, values: { steps, guidance, negative, seed, size, count } (empty
  // ones left out) }, the engine's plug-in view ({ name, pictures }) and the model's own (ComfyUI). Throws with a plain
  // sentence for a value outside its limits; gives { body, skipped: [setting…] } for settings the engine does not take.
  function request({ model, prompt, values = {} }, engine, perModel) {
    const b = (engine && engine.pictures) || {}; const names = { ...PLAIN, ...(b.names || {}) };
    const body = { model, prompt, response_format: 'b64_json', output_format: 'png' };
    const inPrompt = {}; const skipped = [];
    for (const k of SETTINGS) {
      let v = values[k]; if (k === 'seed' && b.seed === 'random' && (v == null || v === '')) v = Math.floor(Math.random() * 2 ** 31);
      if (v == null || v === '') continue;
      if (!state(k, engine, perModel).on) { skipped.push(k); continue; }
      if (NUMBERS.includes(k)) {
        v = Number(v); if (!Number.isFinite(v)) throw new Error(`${LABELS[k]} must be a number.`);
        if (k !== 'guidance' && !Number.isInteger(v)) throw new Error(`${LABELS[k]} must be a whole number.`);
        const lim = limits(k, engine, perModel);
        if (lim && (v < lim[0] || v > lim[1])) throw new Error(`${LABELS[k]} must be from ${fmt(lim[0])} to ${fmt(lim[1])} for ${(engine && engine.name) || 'this engine'}; it was ${fmt(v)}.`);
      }
      if (k === 'size') { const m = String(v).match(/^\s*(\d{2,5})\s*[x×]\s*(\d{2,5})\s*$/i); if (!m) throw new Error('Give the size as width x height, such as 1024x1024.'); v = `${+m[1]}x${+m[2]}`; }
      if (b.inPrompt && b.inPrompt.settings.includes(k)) put(inPrompt, names[k], v); else put(body, names[k], v);
    }
    if (Object.keys(inPrompt).length) body.prompt = `${prompt} <${b.inPrompt.tag}>${JSON.stringify(inPrompt)}</${b.inPrompt.tag}>`;
    return { body, skipped };
  }

  const api = { SETTINGS, LABELS, PLAIN, USUAL, check, state, limits, request };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SBPictures = api;
})();
