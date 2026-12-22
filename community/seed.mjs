// Fills a collector on this computer with invented results, through the same addresses the app uses:
//   node seed.mjs http://127.0.0.1:18787 [few|some|many]       (start one first: node test/local.mjs 18787)
//     few   5 speeds and nothing else, as in the first days
//     some  60 setups with 80 speeds (this is what you get without a word)
//     many  1500 setups with some thousand speeds
// Always the same rows for the same week. Nothing here is a real measurement and no model here exists, so it refuses to
// send to any address but 127.0.0.1.
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isoWeek } from './src/rules.js';

// [repo names, quantisation, size in GB, how much of it is read for each word (in GB), how popular]. The first word of a
// described model is null, then its architecture and size.
const MODELS = [
  [['bartowski/Aurora-8B-Instruct-GGUF', 'unsloth/Aurora-8B-Instruct-GGUF'], 'Q4_K_M', 4.9, 4.9, 15], [['bartowski/Aurora-8B-Instruct-GGUF'], 'Q8_0', 8.5, 8.5, 5], [['nvidia/Aurora-8B-Instruct-AWQ'], 'AWQ', 4.9, 4.9, 12], [['bartowski/Cedar-Coder-14B-GGUF', 'lmstudio-community/Cedar-Coder-14B-GGUF'], 'Q5_K_M', 10.3, 10.3, 6],
  [['unsloth/Harbor-32B-GGUF'], 'Q4_K_M', 19.5, 19.5, 6], [['nvidia/Harbor-32B-AWQ'], 'AWQ', 19, 19, 5], [['unsloth/Juniper-3B-it-GGUF'], 'Q4_K_M', 2.1, 2.1, 5], [['bartowski/Meridian-24B-GGUF'], 'Q4_K_M', 14.4, 14.4, 6], [['mradermacher/Tidewater-70B-i1-GGUF'], 'IQ3_XS', 29, 29, 2],
  [['unsloth/Lantern-MoE-30B-A3B-GGUF'], 'UD-Q4_K_XL', 18, 2.6, 8], [['lmstudio-community/Willow-1.7B-GGUF'], 'Q8_0', 1.9, 1.9, 2], [['ggml-org/Saffron-27B-it-GGUF'], 'Q4_K_M', 16.5, 16.5, 4],
  [[null, 'llama', '8B'], 'Q4_K_M', 4.9, 4.9, 3],
];
// [id, versions from old to new, writing and reading against the card's limit, how much many requests add up to, extra memory in
// GB, loading in seconds, how often it fails, how popular, runs AWQ models (and only those)]
const ENGINES = [['llama-cpp', ['b8870', 'b9123'], .66, .62, .48, .6, 2, .04, 10], ['koboldcpp', ['1.119', '1.121'], .62, .58, .3, .7, 3, .06, 4], ['ollama', ['0.20.2', '0.21.4'], .59, .56, .42, .6, 3, .05, 8], ['lm-studio', ['0.4.9'], .63, .6, .44, .6, 3, .05, 7], ['llamafile', ['0.10.3'], .57, .54, .4, .6, 2, .1, 3],
  ['ik-llama-cpp', ['b4411'], .7, .68, .4, .6, 2, .14, 3], ['vllm-wsl', ['0.18.0', '0.19.1'], .76, 1, .9, 1.9, 34, .28, 6, 1], ['tabbyapi', ['1.4.0'], .82, .9, .7, .8, 7, .2, 4, 1]];
// [name, memory, GB, GB a second, watts, reading against the fastest, how many people have it]
const CARDS = [['RTX 4090', '24GB', 24, 1008, 450, .78, 18], ['RTX 5090', '32GB', 32, 1792, 575, 1, 9], ['RTX 3060', '12GB', 12, 360, 170, .13, 13], ['RTX 4070 Ti SUPER', '16GB', 16, 672, 285, .42, 7], ['RTX 3090', '24GB', 24, 936, 350, .35, 10], ['Radeon RX 7900 XTX', '24GB', 24, 960, 355, .5, 6],
  ['RTX 5070 Ti', '16GB', 16, 896, 300, .5, 5], ['RTX 5090 Laptop GPU', '24GB', 24, 896, 175, .55, 2], ['Apple M4 Max', '64GB', 48, 546, 90, .16, 6], ['Arc B580', '12GB', 12, 456, 190, .14, 2]];
const REASONS = ['bad-option', 'missing-runtime', 'model-not-readable', 'port-in-use', 'timeout', 'incomplete-install'];
// what people set, as [value, how many]; the first is the usual one
const USED = { context: [[8192, 40], [4096, 14], [16384, 18], [32768, 16], [65536, 7], [131072, 4]], parallel: [[1, 74], [2, 6], [4, 10], [8, 6], [16, 3], [32, 1]], layers: [['all', 90], ['most', 5], ['half', 3], ['none', 1]], cache: [['16', 78], ['8', 17], ['4', 5]], flash: [['on', 86], ['off', 14]],
  batch: [[2048, 74], [512, 18], [4096, 6], [128, 2]], draft: [['off', 88], ['draft', 7], ['mtp', 3], ['ngram', 2]], cards: [[1, 93], [2, 7]] };
const FEW_STATE = ['layers', 'flash', 'batch'], STATES = new Set(['llama-cpp', 'ik-llama-cpp', 'koboldcpp']);     // the app can read these settings from a few engines only

// A rough picture of how such a computer behaves, so that the charts move in a believable way.
function speedOf([, , gb, act, ], [id, , eff, readEff, gain, over, load], [, , vram, bw, power, reads], s, luck) {
  const kv = s.context * Math.min(s.parallel, 4) * (.011 + gb * .0025) / 1000 * (+s.cache / 16), need = gb + kv + over * s.cards + (s.draft === 'draft' ? 1.2 : 0), all = vram * s.cards;
  const share = id === 'vllm-wsl' || id === 'tabbyapi' ? 1 : Math.min({ all: 1, most: .8, half: .5, some: .25, none: 0 }[s.layers], Math.max(0, (all - kv - over) / gb));
  if (need > all && share === 1) return null;
  const lanes = s.cards > 1 ? 1 + (s.cards - 1) * (gain > .6 ? .7 : .12) : 1, boost = { off: 1, draft: 1.4, mtp: 1.55, ngram: 1.12 }[s.draft];
  const alone = luck / (act * share / (bw * lanes * eff) + act * (1 - share) / 40 + .0021 / eff) * (s.flash === 'off' ? .91 : 1) * (s.cache === '16' ? 1 : .97) / (1 + Math.log2(s.context / 4096) * .02) * (s.parallel === 1 ? boost : 1 + (boost - 1) / Math.sqrt(s.parallel));
  const total = alone * s.parallel ** (share < 1 ? gain / 2 : gain), read = 52000 / act ** .82 * reads * readEff * (.2 + .8 * share) * ({ 128: .55, 512: .88 }[s.batch] || 1) * (s.flash === 'off' ? .8 : 1) * luck;
  const fix = (x, n = 1) => +x.toFixed(n);
  return { write: Math.max(.2, fix(total / s.parallel)), read: Math.round(read), firstMs: Math.round(512 / read * s.parallel ** .6 * 1000 + 25 + over * 12), total: Math.max(.2, fix(total)), loadMs: Math.round((gb / 2.4 / luck + load) * 1000), peakMb: Math.round(Math.min(all * .98, gb * share + kv + over * s.cards) * 1024), watts: Math.round(power * s.cards * (.42 + .38 * Math.max(.1, share) + .03 * Math.log2(s.parallel)) * luck) };
}

export function rowsOf(size = 'some', now = Date.now()) {
  const setups = { few: 5, some: 60, many: 1500 }[size], most = { few: 5, some: 80, many: 1e9 }[size], few = size === 'few';
  let s = 20261222; const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = (list, weight = () => 1) => { let at = rnd() * list.reduce((t, x) => t + weight(x), 0); return list.find(x => (at -= weight(x)) < 0) || list[0]; };
  const hex = (x, n) => createHash('sha256').update(`invented:${x}`).digest('hex').slice(0, n);
  const out = []; let speeds = 0;
  for (let i = 0; i < setups; i++) {
    // the first setups see to it that every card and every model is there once; the rest are drawn
    const must = MODELS[i - CARDS.length], card = few ? CARDS[i % 2] : CARDS[i] || (must && CARDS[1]) || pick(CARDS, c => c[6]), os = card[0].startsWith('Apple') ? 'darwin' : rnd() < .7 ? 'win32' : 'linux', compat = [], bench = [];
    const old = rnd() < .08, luck = .93 + rnd() * .14, noPower = rnd() < .15;       // old: from before the app sent settings
    const mine = new Set(few ? [MODELS[[0, 0, 9, 2, 0][i]]] : [...(must ? [must] : []), ...Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => pick(MODELS, m => m[4] ** 1.5))]);
    for (const m of mine) for (const e of new Set(few ? [m[1] === 'AWQ' ? ENGINES[6] : ENGINES[[0, 2, 0, 0, 0][i]]] : Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(ENGINES.filter(x => (m[1] === 'AWQ') === !!x[9]), x => x[8] ** 1.3)))) {
      const [names, quant, gb] = m, fits = gb + 1 < card[2] * .95, shape = names[0] === null, week = back => isoWeek(now - Math.floor(rnd() * back) * 6048e5);
      const base = { engine: { id: e[0], version: pick(e[1], v => 1 + e[1].indexOf(v) * 2) }, model: shape ? { repo: null, arch: names[1], params: names[2], quant, format: 'gguf' } : { repo: pick(names), quant, format: quant === 'AWQ' ? 'safetensors' : 'gguf' }, gpu: { name: card[0], mem: card[1] }, os };
      if (!few) for (let r = 0; r < 1 + Math.floor(rnd() * 3); r++) {
        const fails = rnd() < (fits ? e[7] : .75), id = hex(`${i}:${out.length}:${compat.length}`, 24);
        compat.push({ v: 'compat/1', id, week: week(20), ...base, outcome: fails ? 'fails' : 'works', failure: fails ? { kind: fits ? pick(REASONS) : 'out-of-memory', phase: 'loading' } : null, onGpu: !fails && fits });
      }
      if (!fits || speeds >= most || !(few || size === 'many' ? rnd() < .8 || few : ((i < CARDS.length || m === must) && !bench.length) || rnd() < m[4] * e[8] * card[6] / 1500)) continue;
      // most speeds are with the usual settings; now and then one of them differs, and some people try a setting's values one by one
      const usual = Object.fromEntries(Object.entries(USED).map(([k, l]) => [k, !few && (k !== 'parallel' || size === 'many') && rnd() < .12 ? pick(l, x => x[1])[0] : l[0][0]])), sweep = size === 'many' && rnd() < .25 ? pick(Object.keys(USED)) : null;
      for (const set of sweep ? USED[sweep].map(([v]) => ({ ...usual, [sweep]: v })) : [usual]) {
        const lost = !few && i >= CARDS.length && rnd() < .04;       // the app could not tell which card it was
        const v = speedOf(m, e, card, set, luck * (.98 + rnd() * .04)); if (!v || speeds >= most) continue; speeds++;
        const settings = { ...Object.fromEntries(Object.entries(set).filter(([k]) => STATES.has(e[0]) || !FEW_STATE.includes(k))), place: e[0] === 'vllm-wsl' ? 'wsl' : os === 'linux' && rnd() < .3 ? 'docker' : 'direct' };
        if (noPower) delete v.watts; if (old) for (const k of ['total', 'loadMs', 'peakMb', 'watts']) delete v[k];
        bench.push({ v: 'bench/1', id: hex(`speed:${i}:${speeds}`, 24), week: week(8), ...base, ...(lost ? { gpu: { name: null, mem: null } } : {}), onGpu: lost ? null : true, test: { name: 'pp512-tg128', reads: 5, writes: 5 }, ...v, ...(old ? {} : { settings }) });
      }
    }
    out.push({ install: hex(`setup:${i}`, 32), secret: hex(`secret:${i}`, 64), compat, bench });
  }
  return out;
}

export async function seed(address, size) {
  const url = new URL(address);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Invented results may only be sent to http://127.0.0.1.');
  const sent = { setups: 0, compat: 0, bench: 0 };
  for (const [i, s] of rowsOf(size).entries()) {
    for (const kind of ['compat', 'bench']) for (let at = 0; at < s[kind].length; at += 50) {
      const rows = s[kind].slice(at, at + 50);
      const res = await fetch(`${url.origin}/v1/${kind}`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', 'x-test-address': `192.0.2.${1 + (i >> 3)}` }, body: JSON.stringify({ install: s.install, secret: s.secret, rows }) });
      const j = await res.json(); if (!res.ok || j.refused.length) throw new Error(`${kind}: ${j.error || JSON.stringify(j.refused[0])}`);
      sent[kind] += j.accepted;
    }
    sent.setups++;
  }
  return sent;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await seed(process.argv[2] || 'http://127.0.0.1:18787', process.argv[3]));
