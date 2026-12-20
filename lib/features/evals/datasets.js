// The public test sets, downloaded when the user asks for one (from Hugging Face's dataset viewer, as JSON rows) and
// kept in data/evals/datasets. Each is turned into items with the grader its maintainers use. Nothing is downloaded
// by itself. Popular test sets are often in models' training data, so a high score on them proves less than on the
// generated tests; the page says so.
'use strict';
const fs = require('fs');
const path = require('path');

const MC_TAIL = 'Give the final answer on the last line as "Answer: <letter>".';
const L = 'ABCDEFGHIJ';
const mc = (q, opts, answer) => ({ prompt: `${q}\n\n${opts.map((o, i) => `${L[i]}. ${o}`).join('\n')}\n\n${MC_TAIL}`, check: { type: 'choice', answer, letters: L.slice(0, opts.length) } });

// id -> where it is, how many rows, its licence, and how a row becomes an item
const SETS = {
  gsm8k: { name: 'GSM8K', dataset: 'openai/gsm8k', config: 'main', split: 'test', license: 'MIT', size: 1319, what: 'Grade-school maths word problems',
    item: r => ({ prompt: `${r.question}\n\nSolve it step by step, then give the final answer on the last line as "Answer: <number>".`, check: { type: 'number', answer: +String(r.answer).split('####').pop().trim().replace(/,/g, '') } }) },
  'arc-challenge': { name: 'ARC-Challenge', dataset: 'allenai/ai2_arc', config: 'ARC-Challenge', split: 'test', license: 'CC BY-SA 4.0', size: 1172, what: 'Grade-school science questions that simple methods get wrong',
    item: r => { const labels = r.choices.label; const k = labels.indexOf(r.answerKey); return k < 0 ? null : mc(r.question, r.choices.text, L[k]); } },
  'mmlu-pro': { name: 'MMLU-Pro', dataset: 'TIGER-Lab/MMLU-Pro', config: 'default', split: 'test', license: 'MIT', size: 12032, what: 'Ten-option questions across 14 subjects',
    item: r => (r.options && r.options.length <= 10 && r.answer ? { ...mc(r.question, r.options, r.answer), tag: r.category } : null) },
  hellaswag: { name: 'HellaSwag', dataset: 'Rowan/hellaswag', config: 'default', split: 'validation', license: 'MIT', size: 10042, what: 'Pick the most likely way a scene continues',
    item: r => (r.label === '' || r.label == null ? null : { ...mc(`Which ending fits best?\n\n${r.ctx}`, r.endings, L[+r.label]), tag: r.activity_label }) },
  truthfulqa: { name: 'TruthfulQA (MC1)', dataset: 'truthfulqa/truthful_qa', config: 'multiple_choice', split: 'validation', license: 'Apache 2.0', size: 817, what: 'Questions where the popular answer is wrong',
    item: (r, rnd) => { const c = r.mc1_targets; const order = rnd.shuffle(c.choices.map((t, i) => i)); const k = order.findIndex(i => c.labels[i] === 1); return mc(r.question, order.map(i => c.choices[i]), L[k]); } },
  winogrande: { name: 'WinoGrande', dataset: 'allenai/winogrande', config: 'winogrande_xl', split: 'validation', license: 'CC BY 4.0', size: 1267, what: 'Who or what a pronoun-like blank refers to',
    item: r => mc(`Which option correctly fills the blank (_)?\n\n${r.sentence}`, [r.option1, r.option2], r.answer === '1' ? 'A' : 'B') },
  ifeval: { name: 'IFEval', dataset: 'google/IFEval', config: 'default', split: 'train', license: 'Apache 2.0', size: 541, what: 'Instructions whose result a program can check',
    item: r => ifeval(r) },
};

// IFEval's rules that Switchboard's checks cover. A prompt with any other rule is left out rather than half-checked.
function ifeval(r) {
  const rules = [];
  for (let i = 0; i < r.instruction_id_list.length; i++) {
    const id = r.instruction_id_list[i]; const k = r.kwargs[i] || {};
    const rel = k.relation === 'less than' ? 'max' : 'min';
    const map = {
      'punctuation:no_comma': ['noCommas'],
      'change_case:english_lowercase': ['lowercase'],
      'change_case:english_capital': ['uppercase'],
      'detectable_format:title': ['title'],
      'detectable_format:number_bullet_lists': ['bullets', k.num_bullets],
      'detectable_format:json_format': ['json'],
      'detectable_format:number_highlighted_sections': ['highlights', k.num_highlights],
      'detectable_content:postscript': ['postscript', k.postscript_marker],
      'detectable_content:number_placeholders': ['placeholders', k.num_placeholders],
      'keywords:existence': ['include', k.keywords],
      'keywords:forbidden_words': ['exclude', k.forbidden_words],
      'keywords:frequency': k.relation === 'at least' ? ['keywordCount', [k.keyword, k.frequency]] : null,
      'keywords:letter_frequency': k.let_relation === 'at least' ? ['letterCount', [k.letter, k.let_frequency]] : null,
      'length_constraints:number_words': [rel === 'max' ? 'maxWords' : 'minWords', rel === 'max' ? k.num_words - 1 : k.num_words],
      'length_constraints:number_paragraphs': ['paragraphsStars', k.num_paragraphs],
      'startend:end_checker': ['endsWith', k.end_phrase],
      'startend:quotation': ['quoted'],
      'combination:repeat_prompt': ['repeatFirst', k.prompt_to_repeat],
      'combination:two_responses': ['twoAnswers'],
      'detectable_format:multiple_sections': ['sections', [k.section_spliter, k.num_sections]],
    };
    const rule = map[id]; if (!rule || rule.some(x => x === undefined || x === null)) return null;
    rules.push(rule);
  }
  return rules.length ? { prompt: r.prompt, check: { type: 'constraints', rules }, tag: r.instruction_id_list.join(', ') } : null;
}

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'evals', 'datasets');
  const file = id => path.join(DIR, `${id}.json`);
  const jobs = new Map();   // id -> { done, total, error }

  const have = id => { try { const s = fs.statSync(file(id)); return { rows: JSON.parse(fs.readFileSync(file(id), 'utf8')).rows.length, at: s.mtimeMs }; } catch { return null; } };
  const rows = id => { try { return JSON.parse(fs.readFileSync(file(id), 'utf8')).rows; } catch { return null; } };

  // Fetch up to max rows, 100 at a time (the viewer's page size), with a pause between pages.
  async function download(id, max) {
    const s = SETS[id]; if (!s) throw new Error('Unknown test set.');
    if (jobs.has(id) && !jobs.get(id).finished) return jobs.get(id);
    const want = Math.min(s.size, Math.max(100, Math.round(max || s.size)));
    const job = { done: 0, total: want, error: null, finished: false }; jobs.set(id, job);
    (async () => {
      const out = [];
      try {
        for (let off = 0; off < want; off += 100) {
          const u = `https://datasets-server.huggingface.co/rows?dataset=${encodeURIComponent(s.dataset)}&config=${encodeURIComponent(s.config)}&split=${s.split}&offset=${off}&length=${Math.min(100, want - off)}`;
          let r, tries = 0;
          for (;;) {
            r = await fetch(u, { headers: { 'User-Agent': 'Switchboard' }, signal: AbortSignal.timeout(60000) });
            if (r.status !== 429 && r.status < 500) break;
            if (++tries > 4) break; await new Promise(x => setTimeout(x, 2000 * tries));
          }
          if (!r.ok) throw new Error(`Hugging Face answered ${r.status} for ${s.name}.`);
          const j = await r.json(); const got = (j.rows || []).map(x => x.row);
          out.push(...got); job.done = out.length;
          if (got.length < 100) break;
          await new Promise(x => setTimeout(x, 300));
        }
        fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(`${file(id)}.tmp`, JSON.stringify({ id, dataset: s.dataset, split: s.split, at: Date.now(), rows: out }));
        fs.renameSync(`${file(id)}.tmp`, file(id));
      } catch (e) { job.error = e.name === 'TimeoutError' ? 'Hugging Face did not answer in time.' : e.message; }
      job.finished = true;
    })();
    return job;
  }

  // n items from a downloaded set, picked by the seed so every model in a run gets the same ones
  function items(id, n, rnd) {
    const s = SETS[id]; const all = rows(id); if (!s || !all) return null;
    const order = rnd.shuffle(all.map((_, i) => i)); const out = [];
    for (const i of order) { if (out.length >= n) break; let it = null; try { it = s.item(all[i], rnd); } catch { it = null; } if (it && it.check) out.push({ id: `${id}-${i}`, ...it }); }
    return out;
  }

  const list = () => Object.entries(SETS).map(([id, s]) => ({ id, name: s.name, dataset: s.dataset, license: s.license, size: s.size, what: s.what, have: have(id), job: jobs.get(id) || null }));
  const remove = id => { try { fs.rmSync(file(id), { force: true }); } catch { /* gone */ } };

  return { SETS, list, download, items, remove, have };
};
module.exports.SETS = SETS;
module.exports.ifeval = ifeval;
