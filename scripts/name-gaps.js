'use strict';
// Which words in the names of popular models the dictionary (lib/glossary/terms) does not know, most common first. In the
// window those are explained from the model's own page (lib/names.js); one that turns up often deserves an entry.
//   npm run names            reads the public lists of Hugging Face; sends nothing but the search
const glossary = require('../lib/glossary');
const G = glossary.reader({ engines: () => require('../lib/engines').load().filter(e => !e.broken) });
const TASKS = ['text-generation', 'image-text-to-text', 'text-to-image', 'automatic-speech-recognition', 'text-to-speech', 'feature-extraction', 'text-to-video'];

(async () => {
  const lists = await Promise.all(TASKS.flatMap(task => ['trendingScore', 'downloads'].map(async sort => {
    const r = await fetch(`https://huggingface.co/api/models?${new URLSearchParams({ pipeline_tag: task, sort, direction: '-1', limit: '100' })}`, { headers: { 'User-Agent': 'RoundHouse' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`Hugging Face answered ${r.status}`); return (await r.json()).map(m => m.id);
  })));
  const all = [...new Set(lists.flat())]; const words = new Map(); let parts = 0, known = 0;
  for (const id of all) for (const p of G.parts(id.split('/')[1] || id, { repo: false })) if (!p.sep) { parts++; if (p.entry) { known++; continue; } const w = p.text.toLowerCase(); (words.get(w) || words.set(w, []).get(w)).push(id); }
  console.log(`${all.length} models. The dictionary explains ${known} of ${parts} words (${Math.round(known / parts * 100)}%). The rest, most common first:`);
  for (const [w, ids] of [...words].sort((a, b) => b[1].length - a[1].length).slice(0, 60)) console.log(`${String(ids.length).padStart(4)}  ${w.padEnd(28)} ${ids[0]}`);
})().catch(e => { console.error(e.message); process.exit(1); });
