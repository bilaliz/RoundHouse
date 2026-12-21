// Generated tests: every item is made from a seed, so the same seed gives the same items on every model, and a new
// seed gives items no model can have seen while training. Each generator follows a well-known test's task:
// GSM8K (multi-step word problems), BIG-Bench Hard (boolean expressions, multi-step arithmetic, word sorting, object
// counting, dates, Dyck languages, shuffled objects, ordering), RULER (needles in long text, variable tracking),
// IFEval (verifiable instructions), and llama-bench (prompt processing and generation speed).
'use strict';

// mulberry32: a small fast seeded random generator
function rng(seed) {
  let a = (typeof seed === 'number' ? seed : [...String(seed)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 2654435761) >>> 0, 1779033703)) >>> 0;
  const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  r.pick = list => list[Math.floor(r() * list.length)];
  r.shuffle = list => { const a2 = list.slice(); for (let i = a2.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a2[i], a2[j]] = [a2[j], a2[i]]; } return a2; };
  r.sample = (list, n) => r.shuffle(list).slice(0, n);
  return r;
}

const NAMES = ['Amara', 'Bilal', 'Chen', 'Dalia', 'Emeka', 'Farah', 'Goran', 'Hana', 'Ivan', 'Jules', 'Kofi', 'Lena', 'Mateo', 'Nia', 'Omar', 'Priya', 'Quinn', 'Rosa', 'Sami', 'Tariq', 'Uma', 'Viktor', 'Wen', 'Yusuf', 'Zara'];
const MATH_TAIL = 'Solve it step by step, then give the final answer on the last line as "Answer: <number>".';
const MC_TAIL = 'Think it through, then give the final answer on the last line as "Answer: <letter>".';

// ---- GSM8K-style word problems: each template works out its own answer ----
const WORD = [
  r => { const n = r.pick(NAMES), price = r.int(3, 19), qty = r.int(3, 12), off = r.pick([10, 20, 25, 50]), tax = r.pick([0, 5, 10]);
    const sub = price * qty, disc = sub * off / 100, total = (sub - disc) * (1 + tax / 100);
    return { q: `${n} buys ${qty} notebooks that cost $${price} each. The shop takes ${off}% off the whole order${tax ? `, and then adds ${tax}% sales tax to the discounted price` : ''}. How many dollars does ${n} pay?`, a: Math.round(total * 100) / 100 }; },
  r => { const n = r.pick(NAMES), s1 = r.int(40, 90), h1 = r.int(2, 5), s2 = r.int(30, 80), h2 = r.int(1, 4), back = r.int(10, 60);
    return { q: `${n} drives at ${s1} km per hour for ${h1} hours, then at ${s2} km per hour for ${h2} hours. ${n} then drives ${back} km back the way they came. How far, in km, is ${n} from the start?`, a: s1 * h1 + s2 * h2 - back }; },
  r => { const a = r.pick(NAMES), b = r.pick(NAMES.filter(x => x !== a)), ageB = r.int(4, 15), mult = r.int(2, 4), years = r.int(2, 10);
    return { q: `${a} is ${mult} times as old as ${b}. ${b} is ${ageB} years old. How old will ${a} be in ${years} years?`, a: ageB * mult + years }; },
  r => { const n = r.pick(NAMES), start = r.int(20, 200), weekly = r.int(5, 40), weeks = r.int(3, 12), spend = r.int(10, Math.min(80, start));
    return { q: `${n} has $${start} saved. Every week ${n} saves $${weekly} more. After ${weeks} weeks, ${n} spends $${spend} on a gift. How many dollars does ${n} have left?`, a: start + weekly * weeks - spend }; },
  r => { const serves = r.pick([4, 6, 8]), want = r.pick([2, 3, 10, 12, 18].filter(x => x !== serves)), per = r.int(20, 90), flour = per * serves;
    return { q: `A recipe that serves ${serves} people uses ${flour} grams of flour. How many grams of flour are needed to serve ${want} people?`, a: per * want }; },
  r => { const total = r.int(4, 9) * 12, part1 = r.pick([1, 2, 3]), part2 = r.pick([1, 2]); const share = ['', 'One quarter', 'Half', 'Three quarters'][part1];
    const a = total * part1 / 4, rest = total - a, b = rest * part2 / 3;
    return { q: `A farm has ${total} animals. ${share} of them are sheep. Of the animals that are not sheep, ${part2} third${part2 > 1 ? 's are' : ' is'} goats. The rest are chickens. How many chickens are there?`, a: rest - b }; },
  r => { const n = r.pick(NAMES), perDay = r.int(12, 40), days = r.int(3, 8), extra = r.int(10, 50), pages = perDay * days + extra + r.int(20, 300);
    return { q: `${n}'s book has ${pages} pages. ${n} reads ${perDay} pages a day for ${days} days, and then reads ${extra} pages on Sunday. How many pages are left to read?`, a: pages - perDay * days - extra }; },
  r => { const workers = r.int(2, 6), hours = r.int(3, 9), rate = r.int(12, 30), days = r.int(2, 6), tools = r.int(20, 150);
    return { q: `A team of ${workers} painters each work ${hours} hours a day for ${days} days and are paid $${rate} an hour. The paint and tools cost $${tools}. What is the total cost of the job in dollars?`, a: workers * hours * days * rate + tools }; },
  r => { const tank = r.int(40, 70), use = r.pick([5, 6, 7, 8]), km = r.int(2, 6) * 100, price = r.pick([1.5, 1.8, 2, 2.2]);
    const litres = km / 100 * use; return { q: `A car uses ${use} litres of fuel per 100 km. Fuel costs $${price} per litre. How many dollars does the fuel for a ${km} km trip cost?`, a: Math.round(litres * price * 100) / 100 }; },
  r => { const boxes = r.int(3, 9), per = r.int(6, 24), broken = r.int(1, 9), packs = r.pick([2, 3, 4, 6]);
    const good = boxes * per - broken; const whole = Math.floor(good / packs);
    return { q: `A shop gets ${boxes} boxes with ${per} cups in each. ${broken} cups arrive broken. The good cups are sold in packs of ${packs}. How many full packs can the shop make?`, a: whole }; },
];

// ---- BIG-Bench Hard-style tasks ----
function boolExpr(r, depth) {
  if (depth <= 0 || r() < 0.3) return r() < 0.5 ? 'True' : 'False';
  const k = r.int(0, 2);
  if (k === 0) return `not ${boolExpr(r, depth - 1)}`;
  return `( ${boolExpr(r, depth - 1)} ${k === 1 ? 'and' : 'or'} ${boolExpr(r, depth - 1)} )`;
}
const evalBool = s => { const t = s.replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\band\b/g, '&&').replace(/\bor\b/g, '||').replace(/\bnot\b/g, '!'); return Function(`"use strict"; return (${t});`)(); };
function arithExpr(r, depth) {
  if (depth <= 0) return String(r.int(-9, 9));
  const op = r.pick(['+', '-', '*']); return `(${arithExpr(r, depth - 1)} ${op} ${arithExpr(r, depth - 1)})`;
}
const WORDS = ['harbor', 'quartz', 'nebula', 'saddle', 'falcon', 'meadow', 'ember', 'violet', 'lantern', 'cobalt', 'thistle', 'orbit', 'garnet', 'willow', 'pepper', 'ribbon', 'summit', 'tundra', 'zephyr', 'kettle', 'anchor', 'bramble', 'cinder', 'dune', 'jasper', 'marble', 'oyster', 'pixel', 'rover', 'sable', 'timber', 'umber', 'velvet', 'walnut', 'yonder', 'acorn', 'basalt', 'canyon', 'delta', 'fjord'];
const THINGS = { fruit: ['apple', 'banana', 'peach', 'plum', 'grape', 'orange', 'strawberry'], instrument: ['violin', 'trumpet', 'piano', 'flute', 'drum', 'clarinet', 'accordion'],
  animal: ['cat', 'goat', 'rabbit', 'snake', 'duck', 'pig', 'fish'], vegetable: ['carrot', 'onion', 'potato', 'cabbage', 'yam', 'celery', 'lettuce head'] };
const NUMW = ['zero', 'one', 'two', 'three', 'four', 'five'];
const plural = t => (t === 'fish' ? 'fish' : /[^aeiou]y$/.test(t) ? `${t.slice(0, -1)}ies` : /(s|sh|ch|x|o)$/.test(t) && !/piano$/.test(t) ? `${t}es` : `${t}s`);
const pad = n => String(n).padStart(2, '0');
const fmtDate = d => `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${d.getUTCFullYear()}`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const BBH = {
  boolean: r => { let e; do { e = boolExpr(r, 3); } while (!e.includes('and') && !e.includes('or'));
    return { prompt: `Evaluate this Python-style boolean expression and say whether it is True or False.\n\n${e}\n\nGive the final answer on the last line as "Answer: True" or "Answer: False".`, check: { type: 'exact', answer: String(evalBool(e) ? 'True' : 'False') } }; },
  arithmetic: r => { const e = arithExpr(r, 3); const v = Function(`return ${e}`)();
    return { prompt: `Work out the value of this expression. Do the brackets first.\n\n${e} =\n\n${MATH_TAIL}`, check: { type: 'number', answer: v } }; },
  sorting: r => { const list = r.sample(WORDS, r.int(6, 11));
    return { prompt: `Sort these words alphabetically and list them separated by spaces.\n\n${list.join(' ')}\n\nGive only the sorted list on the last line as "Answer: <words>".`, check: { type: 'list', answer: list.slice().sort() } }; },
  counting: r => { const kind = r.pick(Object.keys(THINGS)); const parts = []; let n = 0;
    for (const k of r.shuffle(Object.keys(THINGS))) for (const t of r.sample(THINGS[k], r.int(1, 3))) { const c = r.int(1, 4); parts.push(c === 1 ? `${/^[aeiou]/.test(t) ? 'an' : 'a'} ${t}` : `${NUMW[c]} ${plural(t)}`); if (k === kind) n += c; }
    const label = { fruit: 'fruits', instrument: 'musical instruments', animal: 'animals', vegetable: 'vegetables' }[kind];
    return { prompt: `I have ${r.shuffle(parts).join(', ')}. How many ${label} do I have?\n\n${MATH_TAIL}`, check: { type: 'number', answer: n } }; },
  dates: r => { const base = new Date(Date.UTC(r.int(1995, 2030), r.int(0, 11), r.int(1, 28))); const k = r.int(0, 2); let q, d;
    if (k === 0) { const days = r.int(-40, 60) || 7; d = new Date(base.getTime() + days * 86400000); q = `Today is ${MONTHS[base.getUTCMonth()]} ${base.getUTCDate()}, ${base.getUTCFullYear()}. What is the date ${Math.abs(days)} days ${days > 0 ? 'from now' : 'ago'}?`; }
    else if (k === 1) { const w = r.int(1, 8); d = new Date(base.getTime() - w * 7 * 86400000); q = `Tomorrow is ${fmtDate(new Date(base.getTime() + 86400000))}. What was the date ${w} week${w > 1 ? 's' : ''} before today?`; }
    else { const y = r.int(1, 5); d = new Date(base); d.setUTCFullYear(base.getUTCFullYear() + y); if (d.getUTCDate() !== base.getUTCDate()) d.setUTCDate(0); q = `Yesterday was ${fmtDate(new Date(base.getTime() - 86400000))}. What will the date be exactly ${y} year${y > 1 ? 's' : ''} after today?`; }
    return { prompt: `${q}\n\nGive the final answer on the last line as "Answer: MM/DD/YYYY".`, check: { type: 'exact', answer: fmtDate(d) } }; },
  dyck: r => { const pairs = [['(', ')'], ['[', ']'], ['{', '}'], ['<', '>']]; const stack = []; const seq = [];
    const len = r.int(6, 14); for (let i = 0; i < len; i++) { if (stack.length && r() < 0.4) seq.push(stack.pop()[1]); else { const p = r.pick(pairs); stack.push(p); seq.push(p[0]); } }
    if (!stack.length) { const p = r.pick(pairs); stack.push(p); seq.push(p[0]); }
    const close = stack.slice().reverse().map(p => p[1]);
    return { prompt: `Complete the rest of the sequence so that every bracket is closed in the right order. Give only the missing closing brackets.\n\nInput: ${seq.join(' ')}\n\nGive the final answer on the last line as "Answer: <brackets separated by spaces>".`, check: { type: 'list', answer: close, sep: /\s+/ } }; },
  shuffled: r => { const people = r.sample(NAMES, r.int(3, 5)); const items = r.sample(['a red ball', 'a blue ball', 'a green ball', 'a yellow ball', 'a white ball'], people.length);
    const hold = Object.fromEntries(people.map((p, i) => [p, items[i]])); const steps = [];
    for (let i = 0; i < r.int(3, 6); i++) { const [a, b] = r.sample(people, 2); steps.push(`${a} and ${b} swap balls`); [hold[a], hold[b]] = [hold[b], hold[a]]; }
    const who = r.pick(people); const opts = r.shuffle(items); const letter = 'ABCDE'[opts.indexOf(hold[who])];
    return { prompt: `${people.map((p, i) => `${p} has ${items[i]}`).join(', ')}. Then, in order: ${steps.join('; then ')}. At the end, which ball does ${who} have?\n\n${opts.map((o, i) => `(${'ABCDE'[i]}) ${o}`).join('\n')}\n\n${MC_TAIL}`, check: { type: 'choice', answer: letter, letters: 'ABCDE'.slice(0, opts.length) } }; },
  ordering: r => { const people = r.sample(NAMES, r.int(4, 5)); const facts = [];
    for (let i = 0; i < people.length - 1; i++) facts.push(`${people[i]} is taller than ${people[i + 1]}`);
    const ask = r.pick(['tallest', 'shortest', 'second tallest']); const ans = ask === 'tallest' ? people[0] : ask === 'shortest' ? people[people.length - 1] : people[1];
    return { prompt: `${r.shuffle(facts).join('. ')}. Who is the ${ask}?\n\nGive only the name on the last line as "Answer: <name>".`, check: { type: 'exact', answer: ans } }; },
  letters: r => { const w = r.pick(['strawberry', 'bookkeeper', 'mississippi', 'committee', 'parallel', 'assessment', 'balloon', 'necessary', 'possession', 'occurrence', 'raspberry', 'embarrass']);
    const counts = {}; for (const c of w) counts[c] = (counts[c] || 0) + 1; const ch = r.pick(Object.keys(counts).filter(c => counts[c] > 1).concat(Object.keys(counts)));
    return { prompt: `How many times does the letter "${ch}" appear in the word "${w}"?\n\n${MATH_TAIL}`, check: { type: 'number', answer: counts[ch] } }; },
  reverse: r => { const w = r.pick(WORDS) + r.pick(WORDS);
    return { prompt: `Write the word "${w}" backwards, letter by letter, as one word.\n\nGive only the result on the last line as "Answer: <word>".`, check: { type: 'exact', answer: [...w].reverse().join('') } }; },
};

// ---- RULER-style long-context tasks ----
const FILLER = ['The weather that season stayed mild along the coast.', 'Farmers moved their herds to the upper fields in spring.', 'The old library kept its maps in long wooden drawers.',
  'Traders crossed the river at the shallow ford each morning.', 'A quiet market opened near the bridge on most days.', 'The council met in the stone hall to discuss the roads.',
  'Children learned to read from slates by the window.', 'Fishing boats returned before dusk with their catch.', 'The bell tower was repaired after a long winter.',
  'Merchants wrote their accounts in careful columns.', 'Rain filled the cisterns that fed the town gardens.', 'Travellers rested at the inn beside the crossroads.',
  'Musicians played in the square on festival nights.', 'The mill turned steadily whenever the wind was up.', 'Lamplighters walked the streets as evening fell.'];
const tokensOf = s => Math.ceil(s.length / 4);   // close enough for English across tokenizers
function haystack(r, tokens) { const out = []; let n = 0; while (n < tokens) { const s = r.pick(FILLER); out.push(s); n += tokensOf(s) + 1; } return out; }
const LONG = {
  needle: (r, tokens) => { const hay = haystack(r, tokens); const key = r.pick(WORDS); const code = String(r.int(1000000, 9999999)); const depth = r.pick([0.1, 0.3, 0.5, 0.7, 0.9]);
    hay.splice(Math.floor(hay.length * depth), 0, `The special number for ${key} is ${code}.`);
    return { prompt: `${hay.join(' ')}\n\nWhat is the special number for ${key} mentioned in the text above? Give only the number on the last line as "Answer: <number>".`, check: { type: 'number', answer: +code }, meta: { tokens, depth } }; },
  multikey: (r, tokens) => { const hay = haystack(r, tokens); const keys = r.sample(WORDS, 4); const codes = keys.map(() => String(r.int(1000000, 9999999)));
    keys.forEach((k, i) => hay.splice(r.int(0, hay.length), 0, `The special number for ${k} is ${codes[i]}.`)); const i = r.int(0, 3);
    return { prompt: `${hay.join(' ')}\n\nSeveral special numbers are hidden in the text above. What is the special number for ${keys[i]}? Give only the number on the last line as "Answer: <number>".`, check: { type: 'number', answer: +codes[i] }, meta: { tokens } }; },
  variables: (r, tokens) => { const hay = haystack(r, tokens); const v = String(r.int(10000, 99999)); const names = r.sample(['VAR_AX', 'VAR_BQ', 'VAR_CT', 'VAR_DM', 'VAR_EK', 'VAR_FZ', 'VAR_GH'], 5);
    const chain = [`${names[0]} = ${v}`]; for (let i = 1; i < names.length; i++) chain.push(`${names[i]} = ${names[i - 1]}`);
    let at = 0; for (const c of chain) { at = r.int(at, hay.length); hay.splice(at, 0, `Note: ${c}.`); at++; }
    return { prompt: `${hay.join(' ')}\n\nThe text above assigns values to variables. Which variables end up holding the value ${v}? List all of them separated by spaces, in any order.\n\nGive the final answer on the last line as "Answer: <names>".`, check: { type: 'contains', answer: names }, meta: { tokens } }; },
};

// ---- IFEval-style instructions: a topic, and one to three rules that can be checked ----
const TOPICS = ['the history of bicycles', 'why people keep houseplants', 'how a rainbow forms', 'tips for a first job interview', 'the life of a honeybee', 'how bread rises', 'a day at the seaside', 'why sleep matters', 'how to plan a small garden', 'the invention of the printing press'];
const RULES = [
  r => { const n = r.int(3, 6); return [`Write exactly ${n} bullet points, using "- " at the start of each`, ['bullets', n]]; },
  r => { const n = r.pick([40, 60, 80]); return [`Use no more than ${n} words`, ['maxWords', n]]; },
  r => { const n = r.pick([120, 150, 200]); return [`Use at least ${n} words`, ['minWords', n]]; },
  () => ['Write everything in lowercase letters only, with no capital letters at all', ['lowercase']],
  () => ['Write everything in CAPITAL LETTERS only', ['uppercase']],
  () => ['Do not use any commas', ['noCommas']],
  r => { const n = r.int(2, 4); return [`Write exactly ${n} paragraphs separated by a blank line`, ['paragraphs', n]]; },
  r => { const w = r.pick(['remarkable', 'gentle', 'curious', 'steady']); return [`Use the word "${w}" at least twice`, ['keywordCount', [w, 2]]]; },
  () => ['Give the answer a title wrapped in double angle brackets, like <<my title>>', ['title']],
  () => ['End your answer with the exact phrase "Is there anything else I can help with?"', ['endsWith', 'Is there anything else I can help with?']],
  () => ['Wrap your whole answer in double quotation marks', ['quoted']],
  () => ['At the end, add a postscript starting with P.S.', ['postscript', 'P.S.']],
  r => { const n = r.int(2, 3); return [`Include at least ${n} placeholders in square brackets, like [address]`, ['placeholders', n]]; },
  r => { const n = r.int(2, 3); return [`Highlight at least ${n} parts with markdown, like *highlighted part*`, ['highlights', n]]; },
  r => { const n = r.int(2, 4); return [`Split it into ${n} sections, each starting with "SECTION X" where X is its number`, ['sections', ['SECTION', n]]]; },
  r => { const w = r.pick(['very', 'really', 'thing', 'stuff']); return [`Do not use the word "${w}"`, ['exclude', [w]]]; },
];
function instruction(r) {
  const topic = r.pick(TOPICS); const n = r.int(1, 3); const used = new Set(); const picked = [];
  const clash = { lowercase: ['uppercase', 'title', 'sections', 'endsWith'], uppercase: ['lowercase', 'endsWith', 'postscript'], quoted: ['title', 'bullets', 'endsWith', 'postscript'], maxWords: ['minWords', 'sections', 'paragraphs'], minWords: ['maxWords'], bullets: ['paragraphs', 'sections'], paragraphs: ['bullets', 'sections'], sections: ['bullets', 'paragraphs'] };
  for (let tries = 0; picked.length < n && tries < 40; tries++) {
    const [text, rule] = r.pick(RULES)(r); if (used.has(rule[0]) || (clash[rule[0]] || []).some(x => used.has(x)) || picked.some(([, x]) => (clash[x[0]] || []).includes(rule[0]))) continue;
    used.add(rule[0]); picked.push([text, rule]);
  }
  return { prompt: `Write about ${topic}. ${picked.map(([t]) => `${t}.`).join(' ')}`, check: { type: 'constraints', rules: picked.map(([, x]) => x) }, meta: { rules: picked.map(([, x]) => x[0]) } };
}

// ---- structured output: facts in a paragraph, to be returned as JSON that matches a schema ----
const CITIES = ['Lisbon', 'Nairobi', 'Osaka', 'Quito', 'Tallinn', 'Hobart', 'Accra', 'Bergen', 'Cusco', 'Daegu'];
const SURNAMES = ['Okafor', 'Lindqvist', 'Haddad', 'Moreau', 'Tanaka', 'Novak', 'Reyes'];
const SKILLS = ['welding', 'chess', 'baking', 'python', 'sailing', 'pottery', 'spanish'];
function extraction(r) {
  const p = { name: `${r.pick(NAMES)} ${r.pick(SURNAMES)}`, age: r.int(19, 78), city: r.pick(CITIES), member: r() < 0.5, skills: r.sample(SKILLS, r.int(1, 3)) };
  const text = `${p.name} moved to ${p.city} a few years ago and turned ${p.age} last spring. ${p.member ? 'They joined the local club and are a paying member.' : 'They thought about joining the local club but are not a member.'} Friends know them for ${p.skills.length > 1 ? `${p.skills.slice(0, -1).join(', ')} and ${p.skills[p.skills.length - 1]}` : p.skills[0]}.`;
  const schema = { type: 'object', required: ['name', 'age', 'city', 'member', 'skills'], additionalProperties: false, properties: { name: { type: 'string' }, age: { type: 'integer' }, city: { type: 'string' }, member: { type: 'boolean' }, skills: { type: 'array', items: { type: 'string' } } } };
  return { prompt: `Read this and return the facts as JSON with exactly these keys: name (string), age (integer), city (string), member (true or false), skills (list of strings). Return only the JSON.\n\n${text}`,
    check: { type: 'json', schema, answer: p }, schema };
}

// ---- the generated suites ----
// about(): how much variety a generator has, counted from the lists it draws on, for the Tests page's details.
const longAbout = tokens => () => ({ count: Object.keys(LONG).length, unit: 'task kinds', kinds: Object.keys(LONG), more: `each hidden in about ${tokens.toLocaleString('en')} tokens of filler text built from ${FILLER.length} plain sentences, at a depth drawn from the seed; the kinds are taken in turn` });
const longMake = tokens => (r, i) => { const k = ['needle', 'multikey', 'variables'][i % 3]; return { ...LONG[k](r, tokens), tag: k }; };
const GEN = {
  'gen-math': { make: (r, i) => { const t = WORD[i % WORD.length](r); return { prompt: `${t.q}\n\n${MATH_TAIL}`, check: { type: 'number', answer: t.a, tolerance: 0.011 } }; },
    about: () => ({ count: WORD.length, unit: 'problem templates', more: `taken in turn; each fills in names (from ${NAMES.length}) and numbers drawn from the seed, and works out its own answer` }) },
  'gen-bbh': { make: (r, i) => { const keys = Object.keys(BBH); const k = keys[i % keys.length]; return { ...BBH[k](r), tag: k }; },
    about: () => ({ count: Object.keys(BBH).length, unit: 'task kinds', kinds: Object.keys(BBH), more: 'taken in turn; every item is new from the seed and its answer is worked out by program' }) },
  'gen-ifeval': { make: r => instruction(r),
    about: () => ({ count: RULES.length, unit: 'checkable rules', more: `one to three rules per item, never two that contradict each other, on one of ${TOPICS.length} topics` }) },
  'gen-json': { make: r => extraction(r),
    about: () => ({ count: 1, unit: 'template', more: `a short paragraph about a made-up person (${NAMES.length} first names, ${SURNAMES.length} surnames, ${CITIES.length} cities, 1 to 3 of ${SKILLS.length} skills, an age and a club membership), to be returned as JSON` }) },
  'gen-long-4k': { make: longMake(3500), maxTokens: 512, about: longAbout(3500) },
  'gen-long-16k': { make: longMake(15000), maxTokens: 512, about: longAbout(15000) },
  'gen-long-32k': { make: longMake(30000), maxTokens: 512, about: longAbout(30000) },
  'gen-repeat': { make: (r, i) => ({ prompt: `Write one sentence about ${TOPICS[i % TOPICS.length]}.`, check: { type: 'same' }, twice: true }),
    about: () => ({ count: TOPICS.length, unit: 'topics', more: 'taken in turn; each is asked twice' }) },
  // llama-bench's pp512 / tg128: about 512 tokens in, up to 128 out (or a long answer to measure generation)
  'gen-speed': { make: (r, i) => i % 2 === 0
    ? { prompt: `${haystack(r, 480).join(' ')}\n\nIn one word, what is the text above mostly about?`, check: { type: 'any' }, maxTokens: 16, tag: 'pp512' }
    : { prompt: 'Count from 1 to 300, separated by spaces. Write only the numbers.', check: { type: 'any' }, maxTokens: 128, tag: 'tg128' },
  about: () => ({ count: 2, unit: 'kinds', kinds: ['pp512', 'tg128'], more: 'taken in turn: reading about 512 tokens and answering in one word, and writing up to 128 tokens' }) },
};

function generate(id, n, seed) {
  const g = GEN[id]; if (!g) return null;
  return Array.from({ length: n }, (_, i) => { const r = rng(`${seed}:${id}:${i}`); const item = g.make(r, i); return { id: `${id}-${i + 1}`, maxTokens: g.maxTokens, ...item }; });
}

module.exports = { rng, generate, GEN, BBH, LONG, WORD, evalBool, tokensOf };
