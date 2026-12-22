'use strict';
// "Best for this computer" (spec section 40.3): how a model should load here, now. Pure: numbers in, a plan out. The sum
// is the window's own (public/features/estimate-sum.js). In this order:
//   1. it starts   2. the whole model is on the graphics card   3. context: first 8K, then as much as fits, up to the
//   model's limit   4. full-precision cache; 8-bit only when that is what reaches 32K (or the 8K); never 4-bit by itself.
// A twentieth of the free graphics memory is kept free (MARGIN), a tenth of the computer's own memory.
const F = require('../public/features/estimate-sum.js');
const { GB, MB, OVERHEAD, MARGIN } = F;
const FIRST = 8192, GOAL = 32768, LEAST = 2048, RAM_MARGIN = 0.9;
const SHARE_MOST = 0.9;                                    // the share vLLM itself takes when nobody says
const AFTER_CRASH = 0.75;                                  // a context that ran out of memory is tried again at three quarters

// weights: bytes; layers, trained: numbers or null; per: { f16, q8 } bytes per token, or null when the shape is unknown
// (q8 null: the engine has no 8-bit cache); card: { totalMb, freeMb, cards } or null; more: the same for more cards, when
// the engine is told how many to use; ram: { totalMb, freeMb } or null; reserve: null, 'all' (the share is for everything)
// or 'static' (weights and cache only); offload: auto | layers | experts | none; canLayers, canExperts: 'some' | 'all' |
// null, whether the engine has that setting; expertShare: 0-1 or null; overhead: bytes; crashes: cache sizes in bytes that
// ran out of memory; crashCtx: context lengths that did, when the shape is unknown; service: it decides itself.
// Gives { place: 'card' | 'auto' | 'layers' | 'experts' | 'cpu' | 'no' | 'unknown', ctx, kv, layers?, experts?, share?,
// cards, limit: what stopped the context ('model' | 'memory' | 'crash' | 'slow' | null), needBytes, availBytes, crash }.
function plan({ weights = 0, layers = null, trained = null, per = null, card = null, more = [], ram = null, reserve = null, offload = 'none', canLayers = false, canExperts = null, expertShare = null, overhead = OVERHEAD, crashes = [], exact = 0, advised = false, crashCtx = [] }) {
  // advised: the 8-bit cache is what the makers advise for this model, so it is used when the model does not fit on the card:
  // every GB of cache there pushes a GB of the model off it
  // exact: the context is fixed elsewhere (the engine's own settings file), so only where the model goes is decided
  const target = exact > 0 ? exact : trained > 0 ? trained : FIRST;            // a limit nobody knows is not passed on trust
  const first = exact > 0 ? exact : Math.min(FIRST, target), goal = exact > 0 ? exact : Math.min(GOAL, target), least = exact > 0 ? exact : Math.min(LEAST, target);
  const down = n => (n >= target ? target : n >= 1024 ? Math.floor(n / 1024) * 1024 : Math.max(0, Math.floor(n)));
  const cacheMost = crashes.length ? Math.min(...crashes) * AFTER_CRASH : Infinity;
  const ramFree = ram ? ram.freeMb * MB * RAM_MARGIN : Infinity;

  // the context that room bytes hold, with full precision or 8-bit
  function context(room, most = target) {
    const of = b => { const fits = Math.floor(room / b), safe = Math.floor(cacheMost / b); const n = down(Math.min(most, fits, safe)); return { ctx: n, limit: n >= most ? (most < target ? 'slow' : 'model') : safe < fits ? 'crash' : 'memory' }; };
    const full = { ...of(per.f16), kv: 'f16' }; if (full.ctx >= Math.min(goal, most) || !per.q8) return full;
    const small = { ...of(per.q8), kv: 'q8' };
    return small.ctx >= Math.min(goal, most) || (full.ctx < first && small.ctx >= first) ? small : full;
  }
  const shareOf = c => Math.min(SHARE_MOST, Math.floor(Math.max(0, (c.freeMb * MB * MARGIN - (reserve === 'static' ? overhead : 0)) / (c.totalMb * MB)) * 100) / 100);
  const roomOn = c => (reserve ? shareOf(c) * c.totalMb * MB - (reserve === 'static' ? 0 : overhead) : c.freeMb * MB * MARGIN - overhead) - weights;

  if (!per) {                                              // the shape is unknown: only what needs no shape is said
    const cap = crashCtx.length ? Math.min(...crashCtx) * AFTER_CRASH : Infinity;
    const ctx = trained ? down(Math.min(first, cap)) : null; const enough = card && roomOn(card) > 0;
    return { place: !card ? 'cpu' : enough ? 'unknown' : offload === 'none' ? 'no' : offload, unknown: true, ctx, kv: null, limit: null, cards: card ? card.cards || 1 : 0, ...(card && reserve ? { share: shareOf(card) } : {}), needBytes: weights + overhead, availBytes: card ? card.freeMb * MB : ram ? ram.freeMb * MB : 0, crash: cap < first };
  }
  if (!card) {                                             // no graphics card: the processor and the computer's memory
    const c = context(ramFree - weights - overhead / 2, Math.min(target, GOAL));
    const ok = c.ctx >= least;
    return { place: ok ? 'cpu' : 'no', ...(ok ? c : { ctx: least, kv: 'f16', limit: null }), cards: 0, needBytes: weights + per.f16 * least + overhead / 2, availBytes: ram ? ram.freeMb * MB : 0, crash: c.limit === 'crash' };
  }
  // the whole model on the card, or on more of them when that is what it takes
  let best = null;
  for (const c of [card, ...more]) {
    const x = context(roomOn(c)); if (x.ctx < least) continue;
    if (!best || (best.ctx < first && x.ctx > best.ctx)) best = { ...x, card: c };
    if (best.ctx >= first) break;
  }
  if (best) return { place: 'card', ctx: best.ctx, kv: best.kv, limit: best.limit, cards: best.card.cards || 1, ...(reserve ? { share: shareOf(best.card) } : {}), needBytes: weights + per[best.kv] * best.ctx + overhead, availBytes: best.card.freeMb * MB, crash: best.limit === 'crash' };

  // larger than the card
  // an engine that fits it itself has room for more than 8K where the cache is small beside the card: up to 32K, as long as
  // that takes no more than a tenth of what is free
  const kv = advised && per.q8 ? 'q8' : 'f16', b = per[kv];
  const small = offload === 'auto' ? Math.min(goal, card.freeMb * MB * 0.1 / b) : 0;
  const ctx = down(Math.min(Math.max(first, small), cacheMost / b)) || least; const cache = b * ctx;
  const all = weights + cache + overhead, gpu = card.freeMb * MB * MARGIN;
  const base = { ctx, kv, limit: 'memory', cards: card.cards || 1, needBytes: all, availBytes: card.freeMb * MB, crash: cacheMost / b < first };
  const inRam = all - Math.max(0, gpu) <= ramFree;           // what the card does not take must fit in the computer's memory
  const no = { ...base, place: 'no', ...(reserve ? { share: shareOf(card) } : {}) };
  if (offload === 'auto') return { ...base, place: 'auto', ...(inRam ? {} : { disk: true }) };   // it reads the rest from the disk, or says so itself
  if (offload === 'none' || !inRam) return no;
  if ((offload === 'experts' || offload === 'layers') && canExperts && expertShare > 0) {
    const out = weights * expertShare, over = all - gpu;      // the experts first: they are large and used little at a time
    if (over <= out) { if (canExperts === 'all' || !layers) return { ...base, place: 'experts', experts: 'all', ramBytes: out }; const n = Math.min(layers, Math.ceil(over / (out / layers))); return { ...base, place: 'experts', experts: n, ramBytes: out * n / layers }; }
  }
  if (offload === 'experts' && canExperts && expertShare == null) return { ...base, place: 'experts', experts: 'all', unsure: true };
  if (canLayers && layers) { const n = Math.max(0, Math.min(layers - 1, Math.floor((gpu - overhead) / ((weights + cache) / layers)))); return { ...base, place: 'layers', layers: n, ramBytes: (weights + cache) * (1 - n / layers) }; }
  return no;
}

// What past runs of this model on this engine say about the sum: runs, newest first, each { ok (it became ready), oom,
// measured (bytes it took on the card, or null), sum (F.compute for its settings) }. extra: how much more than the sum it
// took; crashes: the cache sizes that ran out of memory, but not one that worked later, or that had much less free then.
function learn(runs, freeMb = null) {
  const seen = runs.filter(r => r.sum);
  const over = seen.filter(r => r.ok && r.measured > 0 && r.sum.kind === 'gpu' && !(r.sum.cpuPart > 0.05 * GB)).slice(0, 3).map(r => r.measured - r.sum.need);
  const crashes = [], crashCtx = [];
  seen.forEach((r, i) => {
    if (!r.oom || !(r.sum.ctx > 0)) return; const cache = r.sum.kvAll || r.sum.kv;
    if (seen.slice(0, i).some(x => x.ok && !x.oom && (x.sum.kvAll || x.sum.kv) >= cache)) return;
    if (r.freeMb != null && freeMb != null && r.freeMb + Math.max(1024, freeMb * 0.1) < freeMb) return;
    crashes.push(cache); crashCtx.push(r.sum.ctx);
  });
  return { extra: Math.max(0, ...over.filter(x => x > 0.05 * GB)), crashes, crashCtx };
}

module.exports = { plan, learn, FIRST, GOAL, LEAST, RAM_MARGIN };
