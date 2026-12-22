'use strict';
// What "Maximum" and "Minimum" set beside the settings that have a role (spec section 43): every setting where more or
// less means the engine does more or does it better, at the cost of memory or time. Worked out from the engine's own list
// of settings, so it holds for an engine somebody just added too. A setting is taken only by what it means (KINDS), never
// because it is a number, and gets an end only where the end is really known.
const ranges = require('../ranges');
const { norm } = require('./field');

const HALF = 1 / 2;                                            // of the computer's memory, for all caches of conversations together
const G = 1024;                                                // MB in a GB
const KEEP = /(^|-)(log|logs|draft|spec|warm-?up|save|seed|queue|queued|timeout|interval|every|delay|ttl|min|floor|threshold|ratio|scale|token-id|port|test|corrupt|exp|debug|loop|guard|retry|rate-?limit|horde)(-|$)/;

// what: the kinds of setting, by name. make: it belongs to making pictures or video, so a chat model has no use for it.
// low: how small "Minimum" may go and still do the job. A name in KEEP is never one of them.
const KINDS = [
  { id: 'width', make: true, name: /^(?:(?:image|video|picture|output|default|max)-)*width$/, needs: /\b(?:images?|pictures?|videos?|pixels?|px|size)\b/i, not: /\bdraft/i, low: 256 },
  { id: 'height', make: true, name: /^(?:(?:image|video|picture|output|default|max)-)*height$/, needs: /\b(?:images?|pictures?|videos?|pixels?|px|size)\b/i, not: /\bdraft/i, low: 256 },
  { id: 'size', make: true, name: /^(?:(?:image|video|picture|output|default|max)-)*(?:resolution|size)$/, listed: true },
  { id: 'frames', make: true, name: /^(?:(?:image|video|output|default|max|num|n)-?)*frames$/, low: 16 },
  { id: 'fps', make: true, name: /^(?:(?:video|output|default|max|target)-)*(?:fps|frame-rate|frames-per-second)$/, low: 8, not: /\bplayback\b/i },
  { id: 'steps', make: true, name: /^(?:(?:image|video|default|max|num|n|sampling|inference|diffusion|denoising|infer)-?)*steps$/, half: true, not: /\b(?:training|scheduler)\b/i },
  { id: 'seconds', make: true, name: /^(?:(?:video|audio|music|song|output|default|max)-)*(?:duration|seconds|length-seconds)$/, needs: /\b(?:video|clip|music|song|audio)\b/i, low: 1 },
  { id: 'count', make: true, name: /^(?:(?:image|video|picture|max|num|n)-)*(?:batch-count|images?|videos?|pictures?|max-n|images?-per-(?:prompt|request)|condition-images)$/, needs: /\b(?:images?|pictures?|videos?)\b/i, low: 1 },
  { id: 'detail', name: /^(?:(?:image|images|video|vision|picture|mm|media|visual|condition)-?)+(?:max-?(?:condition-)?(?:tokens|pixels|mipx|res|resolution)|(?:tokens|pixels)-max)$|^max-(?:image|video|vision|picture)-(?:tokens|pixels|size)$/ },
  { id: 'clip', name: /^(?:speech|audio|transcription)-max-(?:clip-)?(?:seconds|length)$/, one: false },
  { id: 'answer', name: /^(?:predict|n-predict|(?:default-|model-default-)?max-(?:new-|output-|completion-)?tokens|max-gen(?:erated)?-tokens|default-max-new(?:-tokens)?)$/, one: false },
  { id: 'requests', name: /^(?:(?:image|images|video|speech|audio|tts|vlm|max|num|n)-)*(?:concurrency|sessions|concurrent-(?:requests|jobs)|parallel(?:-requests)?)$/, low: 1 },
  { id: 'cache', name: /^(?:(?:prompt|prefix|conversation|conv|session|host|ram)-)*cache(?:-(?:ram|size|mib|mb|gib|gb|bytes))*$/ },
  { id: 'batch', name: /^(?:n-)?(?:u|blas|logical-|physical-)?batch(?:-?size)?$/, low: 1 },
  { id: 'beams', name: /^(?:beam-?size|num-beams|n-beams)$/ },
  { id: 'precision', name: /^(?:precision|dtype|(?:vae|text-encoder|vision|dit|clip|weight|model)-(?:precision|dtype|quant))$/, listed: true },
];
// a setting of one of these kinds shows that the engine makes pictures or video, and does not only look at them
const PROOF = new Set(['width', 'height', 'frames', 'steps']);
const ABLE = /^(?:enable-)?(?:vision|audio|images?|video|multimodal)(?:-(?:enabled|input))?$|^mmproj-auto$/;
const UNABLE = /^(?:no|disable)-(?:vision|audio|mmproj|images?|video|multimodal)(?:-input)?$|^language-model-only$/;
const NOLIMIT = /\b(?:unlimited|no (?:upper )?limit|infinit[ey]|infinity|unrestricted|no maximum|without (?:a )?limit)\b/i;
const OFF = /^(?:off|disabled?|disables?\b.*|none|never|keeps? none|turns? .*off|read every\b.*)$/i;
const nums = s => (/^-?\d+(\.\d+)?$/.test(String(s).trim()) ? Number(s) : null);

// What the help says that makes a value of our own choosing a risk: it hangs on another setting, may not stand beside one,
// is meant to stay unset, or a wrong value stops the start. A request that is turned away is no such thing.
function tied(o) {
  for (const s of String(o.desc || '').replace(/\s+/g, ' ').split(/(?<=[.;])\s+(?=[A-Z(`'"-]|[a-z])/)) {
    if (/\b(?:requires?|needs (?:--|`--|vision|its|their|the|a )|need (?:--|`--|their|vision)|only (?:with|valid|supported|works?|when|if)|cannot be (?:combined|used|set)|can(?:'|no)t be combined|not (?:be )?(?:combined|compatible)|incompatible|mutually exclusive|unsupported|do not (?:set|use|combine)|not with --|leave (?:it|this) (?:unset|empty for))\b/i.test(s) || /\bneeds? `?--/i.test(s)) return true;
    if (/\b(?:refused?s?|rejected|rejects|fails? to start|will not start)\b/i.test(s) && (/\b(?:start(?:s|ed|up)?|load(?:s|ed)?)\b/i.test(s) || !/\b(?:requests?|one more|larger|longer|bigger|images?|clips?|next|\d{3})\b/i.test(s))) return true;
  }
  return false;
}
// which kind of setting this is, or null
function kindOf(o) {
  const names = [o.flag, ...(o.aliases || [])].filter(f => !/^-\w{1,3}$/.test(f)).map(norm); if (names.some(n => KEEP.test(n))) return null;
  const d = String(o.desc || '');
  if (o.type === 'bool' || words(o).length) { if (names.some(n => ABLE.test(n))) return { id: 'able' }; if (names.some(n => UNABLE.test(n))) return { id: 'unable' }; }   // (a switch with both forms goes by its own)
  if (o.type === 'bool' || o.type === 'path' || o.type === 'unknown') return null;
  const k = KINDS.find(x => names.some(n => x.name.test(n)) && !(x.not && x.not.test(d)) && !(x.needs && !x.needs.test(`${names.join(' ')} ${o.value || ''} ${d}`.replace(/-/g, ' ')))); if (!k) return null;
  // a cache on the disk, on the graphics card, or taken whole at the start is another matter than memory filled as it goes
  if (k.id === 'cache' && !(/\b(?:prompts?|prefix(?:es)?|conversations?|histor(?:y|ies)|slots?)\b/i.test(`${names.join(' ').replace(/-/g, ' ')} ${d}`) || /^cache-ram$/.test(names[0])) || k.id === 'cache' && (/\bon[- ]disk\b|\bon (?:the )?(?:disk|SSD)\b|\bVRAM\b|\bGPU (?:cache|memory)\b|\b(?:held|allocated|reserved?) (?:from|at) (?:the )?start\b/i.test(d))) return null;
  if (k.listed && !(o.choices || []).length || k.id === 'count' && o.type !== 'number') return null;
  return k;
}
const words = o => [...(o.choices || []), ...(o.suggest || [])].map(String);
const say = (o, list) => list.find(w => words(o).includes(w));

// the pixels of "1024x768", "720p", "2k"
const area = w => { const m = /^(\d{2,5})\s*[x*]\s*(\d{2,5})$/i.exec(w); if (m) return m[1] * m[2]; const p = /^(\d{3,4})p$/i.exec(w); if (p) return p[1] * p[1] * 16 / 9; const k = /^([1248])k$/i.exec(w); return k ? (k[1] * 1024) ** 2 : null; };
const FULL = ['float32', 'fp32', 'f32'], HALFP = ['bfloat16', 'bf16', 'float16', 'fp16', 'f16', 'half'];

// c: { options, usable(o), taken: the flags the rules for roles speak for, batch: the flags of the batch role, chat: false
// for a model that is no chat model, talks: the engine has a context length, trained, context: the length this preset chose,
// layers, ram, cards, cpu, ranges, featured }. end: 'max' or 'min'.
// Gives { values: [[option, value]], depends: [option], left: [option], cacheMb, made }: left are the settings for pictures
// and video that would matter and have no known end; made: whether a size, frames or steps were set.
function reach(end, c) {
  const out = { values: [], depends: [], left: [], cacheMb: 0, made: false }; const most = end === 'max';
  const machine = { threads: (c.cpu && c.cpu.threads) || null, cores: (c.cpu && c.cpu.real) || null, gpus: c.cards.length || null, vramMb: c.cards.reduce((a, x) => Math.max(a, x.totalMb || 0), 0) || null, ramMb: (c.ram && c.ram.totalMb) || null };
  const rangeOf = (o, trained, context) => { try { return ranges.rangeOf(o, { ranges: c.ranges, featured: c.featured, machine, model: { context: trained, layers: c.layers }, context }) || {}; } catch { return {}; } };
  const list = c.options.filter(o => c.usable(o)).map(o => ({ o, k: kindOf(o) })).filter(x => x.k && (x.k.id === 'batch' || !names(x.o).some(n => c.taken.has(n))) && !(x.k.id === 'batch' && c.parallel.has(x.o.flag)));
  // another setting that is on and says it cannot do without this one: this one is then never turned off
  const needed = o => c.options.some(x => x !== o && !names(x).some(n => names(o).includes(n)) && names(o).map(norm).some(n => n.length > 2 && new RegExp(`\\brequires?\\b[^.;]*(?<![\\w-])(?:--)?${n.replace(/[^\w-]/g, '')}(?![\\w-])`, 'i').test(x.desc || '')));
  const skip = o => { if (list.some(x => PROOF.has(x.k.id))) out.left.push(o); };   // worth naming only on an engine that makes pictures or video
  const caches = list.filter(x => x.k.id === 'cache' && !tied(x.o) && ['MB', 'GB', 'bytes'].includes(rangeOf(x.o, null, null).unit)).length || 1;
  for (const { o, k } of list) {
    if (k.make && c.chat === true) continue;                   // a chat model makes no pictures
    if ((k.id === 'answer' || k.id === 'cache') && c.chat === false) continue;
    if (tied(o)) { if (k.make) skip(o); continue; }
    if (k.id === 'able' || k.id === 'unable') {
      if (!most && c.chat !== false && c.chats) { const v = k.id === 'unable' ? (o.type === 'bool' ? true : say(o, ['on', 'true'])) : o.type === 'bool' ? (o.negate ? 'off' : undefined) : say(o, ['off', 'false', 'none']); if (v !== undefined) out.values.push([o, v]); }
      // turned on only where the makers say it is for the models that can: another model might not start with it
      if (most && k.id === 'able' && /\b(?:when|if|where) (?:the|a) model (?:can|has|supports)|\bmodels? that (?:can|has|have|supports?)|\bif available\b/i.test(o.desc || '')) { const v = o.type === 'bool' ? true : say(o, ['on', 'true']); if (v !== undefined) out.values.push([o, v]); }
      continue;
    }
    if (k.id === 'size') { const all = o.choices.map(w => ({ w: String(w), n: area(String(w)) })); if (all.length > 1 && all.every(x => x.n || x.w === 'auto')) { const by = all.filter(x => x.n).sort((a, b) => a.n - b.n); out.values.push([o, by[most ? by.length - 1 : 0].w]); out.made = true; } continue; }
    // a chat model is best in the precision it was saved in; a small one for vectors or pictures gains from all of it
    if (k.id === 'precision') { if (c.talks && norm(o.flag) !== 'vision-quant') continue; const v = say(o, most ? [...FULL, 'exact'] : HALFP); if (v) out.values.push([o, v]); continue; }

    const r = rangeOf(o, c.trained, c.context); const def = nums(o.default); const special = r.special || {}; const sp = re => Object.keys(special).find(x => nums(x) !== null && re.test(special[x]));
    const free = sp(NOLIMIT); const known = o.choices ? o.choices.map(nums).filter(n => n > 0) : [];
    if (k.id === 'cache') {
      const unit = r.unit; const per = { MB: 1, GB: 1 / G, bytes: 1048576 }[unit];
      if (most) {
        if (!per || !machine.ramMb || r.maxFrom == null || (free !== undefined && def === Number(free))) continue;   // no limit is its default
        const mb = Math.floor(machine.ramMb * HALF / caches / G) * G; const v = Math.min(mb * per, r.maxFrom === 'computer' ? Infinity : r.max);
        if (mb >= G && !(def > v)) { out.values.push([o, Math.floor(v)]); out.cacheMb += Math.floor(v) / per; }
      } else if (OFF.test(String(special['0'] || '')) && !(free === '0') && !needed(o)) out.values.push([o, 0]);
      continue;
    }
    if (most) {
      if (k.id === 'requests' && c.talks && !/^(?:image|video|speech|audio|tts)/.test(norm(o.flag))) continue;   // each request may take a whole context
      let v = known.length ? Math.max(...known) : free !== undefined ? Number(free) : r.maxFrom && !r.maxOpen ? r.max : null;
      if (v == null && !c.trained && rangeOf(o, 1048576, null).maxFrom === 'model') { out.depends.push(o); continue; }
      // an answer as long as the whole context leaves no room for the question
      if (k.id === 'answer' && v > 0 && c.trained && v >= c.trained) v = Math.floor(c.trained / 2);
      if (v == null || (def > v && v > 0)) { if (k.make) skip(o); continue; }
      out.values.push([o, v]); if (k.make && k.id !== 'count') out.made = true;
    } else {
      if (k.one === false || k.id === 'beams' || k.id === 'detail' && /\brefused?\b|\brejected\b/i.test(o.desc || '')) continue;   // less would turn work away, or cut an answer short
      let v = known.length ? Math.min(...known) : r.minFrom && !r.minOpen ? r.min : null; if (v == null) { if (k.make) skip(o); continue; }
      if (k.id === 'batch') { if (names(o).some(n => c.batch.has(n))) continue; if (def !== null && def <= 0) continue; v = Math.max(v, def > 0 ? def / 4 : 128); if (known.length) v = Math.min(...known.filter(n => n >= v), Infinity); }
      else if (k.half) { if (!(def > 0)) { skip(o); continue; } v = Math.max(v, Math.ceil(def / 2)); }
      else v = Math.max(v, k.low || 1);
      if (r.step) v = Math.ceil(v / r.step) * r.step;
      if (!Number.isFinite(v) || (r.maxFrom && v > r.max) || (def > 0 && def < v)) continue;
      out.values.push([o, Math.round(v)]); if (k.make && k.id !== 'count') out.made = true;
    }
  }
  // width and height go together: one without the other bends the picture
  const has = id => list.some(x => x.k.id === id); const did = id => out.values.some(([o]) => list.find(x => x.o === o).k.id === id);
  if (has('width') && has('height') && did('width') !== did('height')) { const gone = out.values.filter(([o]) => /^(?:width|height)$/.test(list.find(x => x.o === o).k.id)).map(([o]) => o); out.values = out.values.filter(([o]) => !gone.includes(o)); gone.forEach(skip); }
  return out;
}
const names = o => [o.flag, ...(o.aliases || [])];
// whether a setting is about making pictures or video (for what the makers advise per model)
const makes = o => { const k = kindOf(o); return !!(k && k.make); };

const maker = options => options.some(o => { const k = kindOf(o); return !!k && PROOF.has(k.id); });

module.exports = { reach, kindOf, tied, makes, maker };
