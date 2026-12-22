// What a video request may carry and how an engine takes it (spec section 34, a plug-in's "videos"), shared by the
// window (public/features/videos.js), the shared address (lib/videos.js), the plug-in check (lib/engines.js) and tests.
//
// Limits, as every provider gives them (lib/videos.js): { image: 'no'|'optional'|'required', sizes?: ['WxH'],
// seconds?, fps?, steps?, guidance?: [lowest, highest], seed?: bool, negative?: bool, usual?, words?, ours?, offers? }. A setting that is
// missing is one the engine does not take. Sizes missing: any size may be asked for. The last four say what a setting is
// when nobody sets it (public/features/media-ask.js).
(() => {
  const A = typeof module === 'object' && module.exports ? require('./media-ask.js') : window.SBAsk;
  const LABELS = { image: 'Start picture', size: 'Size', seconds: 'Length', fps: 'Frames per second', seed: 'Seed', steps: 'Steps', guidance: 'Prompt strength', negative: 'Leave out' };
  const RANGED = ['seconds', 'fps', 'steps', 'guidance'];
  // RoundHouse's own bounds, for an engine that takes a setting and states no limits for it
  const WIDE = { seconds: [1, 600], fps: [1, 120], steps: [1, 1000], guidance: [0, 100] };
  const SIDE = [16, 8192];
  const SIZE = /^\s*(\d{2,5})\s*[x×]\s*(\d{2,5})\s*$/i;
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const pair = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) && v[0] <= v[1];
  const empty = v => v == null || v === '';

  // ---- a request's settings, checked against the limits ----
  const takes = (setting, limits) => { const l = limits || {}; return setting === 'image' ? l.image !== 'no' : setting === 'size' ? !(Array.isArray(l.sizes) && !l.sizes.length) : !!l[setting]; };
  // values: { size, seconds, fps, seed, steps, guidance, negative, image } (empty ones left out). Gives the job's part of
  // them, or throws one plain sentence. who: the engine's name.
  function clean(values, limits, who = 'This engine') {
    const l = limits || {}; const out = {}; const no = m => { throw Object.assign(new Error(m), { status: 400 }); };
    const has = values || {};
    if (has.image && l.image === 'no') no(`${who} makes this model's videos from words only. Take the start picture out.`);
    if (!has.image && l.image === 'required') no('This model starts from a picture. Add a start picture.');
    if (has.image) out.image = has.image;
    if (!empty(has.size)) {
      const m = String(has.size).match(SIZE); if (!m) no('Give the size as width x height, such as 832x480.');
      const size = `${+m[1]}x${+m[2]}`;
      if ([+m[1], +m[2]].some(n => n < SIDE[0] || n > SIDE[1])) no(`Each side must be from ${SIDE[0]} to ${SIDE[1]} pixels; it was ${size}.`);
      if (!takes('size', l)) no(`${who} does not take a size for this model.`);
      if (Array.isArray(l.sizes) && !l.sizes.includes(size)) no(`${who} makes these sizes: ${l.sizes.join(', ')}. It was ${size}.`);
      out.size = size;
    }
    for (const k of RANGED) {
      if (empty(has[k])) continue;
      if (!pair(l[k])) no(`${who} does not take ${LABELS[k].toLowerCase()} for this model. Leave it out.`);
      const n = typeof has[k] === 'number' ? has[k] : /^\s*-?\d+(\.\d+)?\s*$/.test(String(has[k])) ? Number(has[k]) : NaN;
      if (!Number.isFinite(n)) no(`${LABELS[k]} must be a number.`);
      if (k !== 'guidance' && !Number.isInteger(n)) no(`${LABELS[k]} must be a whole number${k === 'seconds' ? ' of seconds' : ''}.`);
      if (n < l[k][0] || n > l[k][1]) no(`${LABELS[k]} must be from ${l[k][0]} to ${l[k][1]}${k === 'seconds' ? ' seconds' : ''} for ${who}; it was ${n}.`);
      out[k] = n;
    }
    if (!empty(has.seed)) {
      if (!l.seed) no(`${who} does not take a seed for this model. Leave it out.`);
      const n = Number(has.seed); if (!Number.isSafeInteger(n) || n < 0) no('Seed must be a whole number, 0 or more.');
      out.seed = n;
    }
    if (!empty(has.negative) && String(has.negative).trim()) {
      if (!l.negative) no(`${who} takes no list of things to leave out for this model.`);
      out.negative = String(has.negative);
    }
    return out;
  }

  // ---- a plug-in's "videos" ----
  const KEYS = ['create', 'withPicture', 'status', 'content', 'answer', 'cancel', 'forget', 'names', 'limits', 'defaults', 'picture', 'ask', 'usual', 'seed', 'checked'];
  const NAMES = ['prompt', 'model', 'image', 'size', 'width', 'height', 'seconds', 'frames', 'fps', 'seed', 'steps', 'guidance', 'negative'];
  const STATES = ['queued', 'in_progress', 'completed', 'failed', 'cancelled'];
  const FIELD = /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*$/, DOTTED = /^[\w-]+(\.[\w-]+)*$/;
  const known = (o, keys) => Object.keys(o).filter(k => !keys.includes(k));
  // "POST /v1/videos/{id}/cancel": a method and a path on the running model's own address
  const http = (v, methods, holes) => typeof v === 'string' && new RegExp(`^(${methods.join('|')}) /`).test(v) && !v.includes('..') && !v.includes('//')
    && /^[A-Z]+ [\w./-]*$/.test(v.replace(/\{(\w+)\}/g, (m, k) => (holes.includes(k) ? 'x' : '!')));
  function checkCreate(c, what) {
    if (!isObj(c) || !http(c.http, ['POST'], [])) return `"${what}" needs "http": the engine's address for a new video, such as "POST /v1/videos".`;
    if (known(c, ['http', 'as', 'id', 'add', 'pack', 'without']).length) return `"${what}" has ${known(c, ['http', 'as', 'id', 'add', 'pack', 'without']).map(k => `"${k}"`).join(', ')}, which RoundHouse does not know.`;
    if (!['json', 'form'].includes(c.as)) return `"${what}.as" must be "json" or "form" (multipart/form-data).`;
    if (c.id != null && !DOTTED.test(c.id)) return `"${what}.id" must be the dotted path of the job's id in the answer.`;
    if (c.add != null && (!isObj(c.add) || !Object.entries(c.add).every(([k, v]) => FIELD.test(k) && ['string', 'number', 'boolean'].includes(typeof v)))) return `"${what}.add" must give plain values the engine always wants, by field name.`;
    if (c.pack != null && (!Array.isArray(c.pack) || !c.pack.every(k => typeof k === 'string' && /^[A-Za-z_]\w*$/.test(k)))) return `"${what}.pack" must list top fields sent as JSON text inside a string.`;
    if (c.without != null && (!Array.isArray(c.without) || !c.without.every(k => ['size', ...RANGED, 'seed', 'negative'].includes(k)))) return `"${what}.without" must list settings this address does not take.`;
    return null;
  }
  // "ask.usual": where the engine's own answer says what it uses for a setting nobody set.
  const ANSWER = ['size', 'width', 'height', ...RANGED];
  const checkAnswer = u => (isObj(u) && Object.keys(u).length && !known(u, ANSWER).length && !!u.width === !!u.height && Object.values(u).every(v => typeof v === 'string' && DOTTED.test(v)) ? null : `"ask.usual" must give dotted paths in the engine's answer for ${ANSWER.join(', ')} (width and height together).`);
  // The reason a plug-in's "videos" is wrong, or null.
  function check(b) {
    if (!isObj(b)) return 'must be an object.';
    const extra = known(b, KEYS); if (extra.length) return `has ${extra.map(k => `"${k}"`).join(', ')}, which RoundHouse does not know. It knows ${KEYS.join(', ')}.`;
    const why = checkCreate(b.create, 'create') || (b.withPicture != null ? checkCreate(b.withPicture, 'withPicture') : null); if (why) return why;
    if (b.answer != null) {                                   // one long call: the create request's own answer is the video
      if (!isObj(b.answer) || known(b.answer, ['base64', 'body']).length || (b.answer.body === true) === (typeof b.answer.base64 === 'string')) return '"answer" must be { "body": true } (the answer is the video itself) or { "base64": "data.0.b64_json" } (where it is inside a JSON answer).';
      if (b.answer.base64 != null && !DOTTED.test(b.answer.base64)) return '"answer.base64" must be a dotted path.';
      if (['status', 'content', 'cancel', 'forget'].some(k => b[k] != null)) return '"answer" is for an engine that answers in one long call, so "status", "content", "cancel" and "forget" cannot be there.';
    } else {
      const s = b.status;
      if (!isObj(s) || !http(s.http, ['GET'], ['id']) || !s.http.includes('{id}')) return '"status" needs "http" with the job\'s {id}, such as "GET /v1/videos/{id}" (or give "answer" for an engine that answers in one long call).';
      if (known(s, ['http', 'status', 'states', 'progress', 'error']).length) return '"status" knows http, status, states, progress and error.';
      if (typeof s.status !== 'string' || !DOTTED.test(s.status)) return '"status.status" must be the dotted path of the state in the answer.';
      if (!isObj(s.states) || known(s.states, STATES).length || !Object.values(s.states).every(l => Array.isArray(l) && l.length && l.every(x => typeof x === 'string' && x)) || !s.states.completed || !s.states.failed) return `"status.states" must list the engine's words for ${STATES.join(', ')}; completed and failed are needed.`;
      if (s.progress != null && !(typeof s.progress === 'string' && DOTTED.test(s.progress)) && !(isObj(s.progress) && !known(s.progress, ['done', 'of']).length && DOTTED.test(s.progress.done || '') && DOTTED.test(s.progress.of || ''))) return '"status.progress" must be the dotted path of a number from 0 to 100, or { "done", "of" }.';
      if (s.error != null && !(Array.isArray(s.error) && s.error.length && s.error.every(x => typeof x === 'string' && DOTTED.test(x)))) return '"status.error" must list the dotted paths where a failure\'s reason may be.';
      if (!isObj(b.content) || known(b.content, ['http', 'base64']).length || (b.content.base64 != null && !DOTTED.test(b.content.base64)) || !http(b.content.http, ['GET'], ['id'])) return '"content" needs "http": where the finished video is, such as "GET /v1/videos/{id}/content"; "base64" says where it is inside a JSON answer.';
      for (const k of ['cancel', 'forget']) if (b[k] != null && (!isObj(b[k]) || known(b[k], ['http']).length || !http(b[k].http, ['POST', 'DELETE'], ['id']) || !b[k].http.includes('{id}'))) return `"${k}" must be { "http" } with the job's {id}, such as "DELETE /v1/videos/{id}".`;
    }
    const n = b.names;
    if (!isObj(n) || known(n, NAMES).length || !Object.values(n).every(v => typeof v === 'string' && FIELD.test(v)) || !n.prompt) return `"names" must give the engine's field for each setting it takes, "prompt" among them. The settings are ${NAMES.join(', ')}.`;
    if (!!n.width !== !!n.height || (n.size && n.width)) return '"names" takes "size", or "width" and "height" together.';
    if (n.seconds && n.frames) return '"names" takes "seconds" or "frames", not both.';
    if (n.frames && !(isObj(b.defaults) && b.defaults.fps && b.defaults.seconds)) return '"names.frames" needs "defaults" with "seconds" and "fps", so the number of frames can be worked out.';
    if (b.limits != null && (!isObj(b.limits) || !Object.entries(b.limits).every(([k, v]) => (k === 'sizes' ? Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && SIZE.test(x)) : RANGED.includes(k) && pair(v))))) return `"limits" must give [lowest, highest] for ${RANGED.join(', ')}, or "sizes" as a list such as ["832x480"].`;
    if (b.defaults != null && (!isObj(b.defaults) || known(b.defaults, ['seconds', 'fps']).length || !Object.values(b.defaults).every(v => Number.isInteger(v) && v > 0))) return '"defaults" may give whole numbers for "seconds" and "fps".';
    if (b.picture != null) {
      const p = b.picture;
      if (!isObj(p) || known(p, ['take', 'as', 'maxMb']).length || !['optional', 'required', 'no'].includes(p.take) || (p.as != null && !['file', 'base64', 'dataUrl'].includes(p.as)) || (p.maxMb != null && !(p.maxMb > 0))) return '"picture" must give "take" (no, optional or required), "as" (file, base64 or dataUrl) and may give "maxMb".';
      if (p.take !== 'no' && (!n.image || !p.as)) return '"picture" needs "as" and "names.image" when the engine takes a start picture.';
      if (p.as === 'file' && (b.withPicture || b.create).as !== 'form') return '"picture.as" can be "file" only when the request is a form.';
    }
    if (b.ask != null) {
      const a = b.ask;
      if (!isObj(a) || known(a, ['http', 'value', 'picture', 'usual']).length || !http(a.http, ['GET'], ['model']) || typeof a.value !== 'string' || !DOTTED.test(a.value) || !isObj(a.picture) || !Object.values(a.picture).length || !Object.values(a.picture).every(v => ['no', 'optional', 'required'].includes(v)))
        return '"ask" must give "http" (GET, may name {model}), "value" (the dotted path of the model\'s kinds) and "picture" ({ "a kind": "no", "optional" or "required" }).';
      if (a.usual != null && checkAnswer(a.usual)) return checkAnswer(a.usual);
    }
    if (b.usual != null && A.check(b.usual)) return A.check(b.usual);
    if (b.seed != null && (b.seed !== 'random' || !n.seed)) return '"seed" may only be "random": the engine uses one fixed seed when none is given, so RoundHouse picks one.';
    if (b.checked != null && (typeof b.checked !== 'string' || !b.checked.trim())) return '"checked" must name the engine version this was checked with.';
    return null;
  }
  // The limits a block states by itself (before the running model is asked).
  function limitsOf(b) {
    const n = b.names || {}, l = b.limits || {}; const out = { image: b.picture && n.image ? b.picture.take : 'no' };
    if (!n.size && !n.width) out.sizes = []; else if (l.sizes) out.sizes = l.sizes.slice();
    const has = { seconds: n.seconds || n.frames, fps: n.fps, steps: n.steps, guidance: n.guidance };
    for (const k of RANGED) if (has[k]) out[k] = (l[k] || WIDE[k]).slice();
    out.seed = !!n.seed; out.negative = !!n.negative;
    return out;
  }
  // Adds to limits what each setting is when nobody sets it: what RoundHouse itself fills in ("ours"), then the engine's
  // own answer or its plug-in's word. A value the limits would refuse is not shown.
  function withUsual(limits, { ours = {}, said = {}, usual = {}, words = {}, offers = {} } = {}) {
    const out = { ...limits }; const u = {}, w = {}, mine = [];
    const fits = (k, v) => (k === 'size' ? !Array.isArray(limits.sizes) || limits.sizes.includes(v) : v >= limits[k][0] && v <= limits[k][1]);
    for (const k of ['size', ...RANGED]) {
      if (!takes(k, limits)) continue;
      if (ours[k] != null) { u[k] = ours[k]; mine.push(k); continue; }
      const v = said[k] != null ? said[k] : usual[k]; if (v != null && fits(k, v)) u[k] = v; else if (words[k]) w[k] = words[k];
    }
    if (Object.keys(u).length) out.usual = u; if (Object.keys(w).length) out.words = w; if (mine.length) out.ours = mine;
    if (offers.sizes && takes('size', limits) && !limits.sizes) out.offers = { sizes: offers.sizes };
    return out;
  }

  // ---- a video as the page shows it (OpenAI's record, from GET /v1/videos/{id}) ----
  const active = v => v.status === 'queued' || v.status === 'in_progress';
  const span = s => (s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`);
  const stateText = (v, now) => `${v.status === 'queued' ? 'Waiting for its turn' : v.progress > 0 ? `Being made, ${v.progress}%` : 'Being made'} · ${span(Math.max(0, Math.floor(now / 1000) - v.created_at))}`;
  const facts = v => [v.size && v.size.replace('x', ' × '), v.seconds && `${v.seconds} s long`, v.fps && `${v.fps} frames per second`, v.steps && `${v.steps} steps`, v.seed != null && `seed ${v.seed}`,
    v.completed_at && `made in ${span(Math.max(1, v.completed_at - v.created_at))}`].filter(Boolean).join(' · ');

  const api = { active, stateText, facts, LABELS, RANGED, WIDE, STATES, clean, takes, check, checkAnswer, limitsOf, withUsual, SIZE };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SBVideos = api;
})();
