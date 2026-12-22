// Fills a collector on this computer with invented results, through the same addresses the app uses:
//   node seed.mjs http://127.0.0.1:18787       (start one first: node test/local.mjs 18787)
// Always the same rows for the same week. Nothing here is a real measurement and no model here exists, so it refuses to
// send to any address but 127.0.0.1.
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isoWeek } from './src/rules.js';

// [repo names, quantisation, size in GB, typical speed on the fastest card, how popular]. The first word of a described
// model is null, then its architecture and size.
const MODELS = [
  [['bartowski/Aurora-8B-Instruct-GGUF', 'unsloth/Aurora-8B-Instruct-GGUF'], 'Q4_K_M', 5, 170, 14], [['bartowski/Aurora-8B-Instruct-GGUF'], 'Q8_0', 9, 110, 3], [['bartowski/Cedar-Coder-14B-GGUF', 'lmstudio-community/Cedar-Coder-14B-GGUF'], 'Q5_K_M', 11, 85, 6],
  [['unsloth/Harbor-32B-GGUF'], 'Q4_K_M', 20, 48, 4], [['unsloth/Juniper-3B-it-GGUF'], 'Q8_0', 3.5, 260, 2], [['bartowski/Meridian-24B-GGUF'], 'Q4_K_M', 15, 62, 3], [['mradermacher/Tidewater-70B-i1-GGUF'], 'IQ3_XS', 28, 27, 1],
  [['unsloth/Lantern-MoE-30B-A3B-GGUF'], 'UD-Q4_K_XL', 18, 150, 3], [['nvidia/Quarry-12B-AWQ'], 'AWQ', 8, 120, 9], [['lmstudio-community/Willow-1.7B-GGUF'], 'Q8_0', 2, 340, 2], [['ggml-org/Saffron-27B-it-GGUF'], 'Q4_K_M', 17, 55, 2],
  [[null, 'llama', '8B'], 'Q4_K_M', 5, 165, 3],
];
// [id, version, speed against the others, how often it fails, how popular]. The last two run the AWQ model and nothing else does.
const ENGINES = [['llama-cpp', 'b9123', 1, .04, 10], ['koboldcpp', '1.121', .95, .06, 3], ['ollama', '0.21.4', .88, .05, 7], ['lm-studio', '0.4.9', .97, .05, 6], ['llamafile', '0.10.3', .82, .1, 3], ['ik-llama-cpp', 'b4411', 1.12, .14, 3], ['vllm-wsl', '0.19.1', 1.22, .28, 5], ['tabbyapi', '1.4.0', 1.08, .3, 4]];
// [name, memory, GB, speed against the fastest, how many people have it]
const CARDS = [['RTX 4090', '24GB', 24, .8, 16], ['RTX 5090', '32GB', 32, 1, 9], ['RTX 3060', '12GB', 12, .33, 12], ['RTX 4070 Ti SUPER', '16GB', 16, .55, 6], ['RTX 3090', '24GB', 24, .66, 7], ['Radeon RX 7900 XTX', '24GB', 24, .6, 5], ['RTX 5070 Ti', '16GB', 16, .65, 4], ['RTX 5090 Laptop GPU', '24GB', 24, .7, 2], ['Apple M4 Max', '64GB', 48, .42, 4], ['Arc B580', '12GB', 12, .34, 2]];
const REASONS = ['bad-option', 'missing-runtime', 'model-not-readable', 'port-in-use', 'timeout', 'incomplete-install'];

export function rowsOf(setups = 60, now = Date.now()) {
  let s = 20261222; const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = (list, weight = () => 1) => { let at = rnd() * list.reduce((t, x) => t + weight(x), 0); return list.find(x => (at -= weight(x)) < 0) || list[0]; };
  const hex = (x, n) => createHash('sha256').update(`invented:${x}`).digest('hex').slice(0, n);
  const out = []; let speeds = 0;
  for (let i = 0; i < setups; i++) {
    // the first setups see to it that every card and every model is there once; the rest are drawn
    const must = MODELS[i - CARDS.length], card = CARDS[i] || (must && CARDS[1]) || pick(CARDS, c => c[4] ** 2), os = card[0].startsWith('Apple') ? 'darwin' : rnd() < .7 ? 'win32' : 'linux', compat = [], bench = [];
    const mine = new Set([...(must ? [must] : []), ...Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => pick(MODELS, m => m[4] ** 1.5))]);
    for (const m of mine) for (const e of new Set(Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(ENGINES.filter(x => (m[1] === 'AWQ') === ['vllm-wsl', 'tabbyapi'].includes(x[0])), x => x[4] ** 1.5)))) {
      const [names, quant, gb, top] = m, fits = gb < card[2] * .92, shape = names[0] === null;
      const base = { engine: { id: e[0], version: e[1] }, model: shape ? { repo: null, arch: names[1], params: names[2], quant, format: 'gguf' } : { repo: pick(names), quant, format: quant === 'AWQ' ? 'safetensors' : 'gguf' }, gpu: { name: card[0], mem: card[1] }, os };
      for (let r = 0; r < 1 + Math.floor(rnd() * 3); r++) {
        const fails = rnd() < (fits ? e[3] : .75), id = hex(`${i}:${out.length}:${compat.length}`, 24);
        compat.push({ v: 'compat/1', id, week: isoWeek(now - Math.floor(rnd() * 20) * 6048e5), ...base, outcome: fails ? 'fails' : 'works', failure: fails ? { kind: fits ? pick(REASONS) : 'out-of-memory', phase: 'loading' } : null, onGpu: !fails && fits });
      }
      if (fits && speeds < 80 && ((i < CARDS.length || m === must) && !bench.length || rnd() < Math.max(.15, m[4] * e[4] * card[4] / 1200))) {
        const write = Math.max(1, top * card[3] * e[2] * (.9 + rnd() * .2)), read = write * (18 + rnd() * 10); speeds++;
        bench.push({ v: 'bench/1', id: hex(`speed:${i}:${speeds}`, 24), week: isoWeek(now - Math.floor(rnd() * 8) * 6048e5), ...base, onGpu: true, test: { name: 'pp512-tg128', reads: 5, writes: 5 }, write: +write.toFixed(1), read: Math.round(read), firstMs: Math.round(512 / read * 1000 + 15) });
      }
    }
    out.push({ install: hex(`setup:${i}`, 32), secret: hex(`secret:${i}`, 64), compat, bench });
  }
  return out;
}

export async function seed(address) {
  const url = new URL(address);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Invented results may only be sent to http://127.0.0.1.');
  const sent = { setups: 0, compat: 0, bench: 0 };
  for (const [i, s] of rowsOf().entries()) {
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

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await seed(process.argv[2] || 'http://127.0.0.1:18787'));
