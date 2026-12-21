'use strict';
// "How it loads" (spec section 28): roles found in every shipped plug-in, the lint on context length, the precedence
// rule, role values turned into each engine's own flags, a service's load body, and load settings found in old starts.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const roles = require('../../lib/roles');
const engines = require('../../lib/engines');
const runner = require('../../lib/runner');
const { parseHelp } = require('../../lib/helpparse');

const DIR = path.join(__dirname, '..', '..', 'engines');
const HELP = path.join(__dirname, '..', 'fixtures', 'help');
// Each system's view of every shipped plug-in, with the options RoundHouse can know without running it: its own
// "options", the help recorded on the computer the recordings come from, and the featured floor.
const views = () => {
  const out = [];
  for (const f of fs.readdirSync(DIR).filter(x => x.endsWith('.json'))) {
    const raw = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8').replace(/^\uFEFF/, ''));
    for (const os of ['windows', 'linux']) {
      if (raw.platforms != null && ![].concat(raw.platforms).map(x => String(x).toLowerCase()).includes(os)) continue;
      const m = { ...raw, ...(raw[os] && typeof raw[os] === 'object' ? raw[os] : {}) };
      const help = path.join(HELP, `${m.id}.txt`);
      const parsed = fs.existsSync(help) ? parseHelp(fs.readFileSync(help, 'utf8')) : [];
      const own = (m.options || []).filter(o => o && o.flag).map(o => ({ aliases: [], desc: '', ...o }));
      const list = [...parsed.filter(o => !own.some(x => x.flag === o.flag)), ...own];
      out.push({ id: m.id, os, m, resolved: roles.resolve(m, engines.withFeatured(m, list)) });
    }
  }
  return out;
};
const short = e => (e.state === 'option' ? e.flags.join('+') : e.state === 'setting' ? `setting:${e.key}` : e.state === 'service' ? `service:${e.where}` : e.state === 'unsure' ? `unsure:${e.flags.join('|')}` : e.why ? `none:${e.why}` : undefined);
const table = r => Object.fromEntries(Object.entries(r).map(([k, e]) => [k, short(e)]).filter(([, v]) => v));

test('every shipped plug-in maps to roles without an error, and its "roles" and "readback" pass the checks', () => {
  for (const v of views()) {
    assert.doesNotThrow(() => roles.resolve(v.m, []), `${v.id} (${v.os})`);
    if (v.m.roles) assert.strictEqual(roles.checkPlugin(v.m.roles, v.m.kind === 'service'), null, `${v.id}: roles`);
    if (v.m.kind === 'service' && v.m.service.readback) assert.strictEqual(roles.checkReadback(v.m.service.readback, true), null, `${v.id}: service.readback`);
    if (v.m.readback) assert.strictEqual(roles.checkReadback(v.m.readback, false), null, `${v.id}: readback`);
  }
});

test('the well-known engines map each role to the flag that means it', () => {
  const of = id => table(views().find(v => v.id === id).resolved);
  assert.deepStrictEqual(of('llama-cpp'), { context: '--ctx-size', gpuLayers: '--n-gpu-layers', parallel: '--parallel', threads: '--threads', kvType: '--cache-type-k+--cache-type-v', projector: '--mmproj', thinkingBudget: '--reasoning-budget' });
  assert.deepStrictEqual(of('vllm-wsl'), { context: '--max-model-len', gpuMemory: '--gpu-memory-utilization', parallel: '--max-num-seqs', kvType: '--kv-cache-dtype' });
  assert.deepStrictEqual(of('lm-studio'), { context: '--context-length', gpuOffload: '--gpu', parallel: '--parallel', threads: 'none:lms load has no setting for it.', kvType: 'none:lms load has no setting for it.', draftModel: "none:lms load takes a draft model by LM Studio's own model key, with --speculative-draft-simple, which RoundHouse does not pass yet.", idleUnload: '--ttl' });
  assert.deepStrictEqual(of('basalt'), { context: '--max-context', gpuDevices: '--gpu', parallel: '--max-running', kvType: '--kv' });
  assert.deepStrictEqual(of('project-maya'), { context: 'setting:context', gpuDevices: '--gpu', kvType: 'setting:kv', thinkingBudget: 'setting:thinking-budget', idleUnload: '--idle-unload' });
  assert.strictEqual(of('ollama').context, 'service:OLLAMA_CONTEXT_LENGTH');   // the three service plug-ins in full: test/unit/service-roles.test.js
  assert.deepStrictEqual(of('sglang'), { context: '--context-length', gpuMemory: '--mem-fraction-static', parallel: '--max-running-requests', kvType: '--kv-cache-dtype' });
  assert.deepStrictEqual(of('koboldcpp'), { context: '--contextsize', gpuLayers: '--gpulayers', threads: '--threads', kvType: '--quantkv', projector: '--mmproj' });
  // the shared KV cache words, from llama.cpp's own suggested values
  const kv = views().find(v => v.id === 'llama-cpp').resolved.kvType;
  assert.deepStrictEqual(kv.values, { f16: 'f16', q8: 'q8_0', q4: 'q4_0' });
  // Project Maya's own graphics-card option also has its settings file's value beside it
  assert.deepStrictEqual(views().find(v => v.id === 'project-maya').resolved.gpuDevices.setting, { key: 'gpu', label: 'Graphics card numbers' });
});

// Text-generation plug-ins whose context length RoundHouse cannot place yet: their plug-ins list no setting for it
// and no help of theirs is recorded, so nothing proves which flag it is or that there is none. A plug-in leaves this
// list when its help is recorded or its plug-in says (a featured "Context length", "roles", or a settings item).
const NO_PROOF = 'Its plug-in lists no context setting and no help of it is recorded.';
const CONTEXT_UNKNOWN = {
  'candle-vllm': NO_PROOF, 'candle-vllm-wsl': NO_PROOF, 'kindi-docker': NO_PROOF, 'litgpt': NO_PROOF, 'litgpt-wsl': NO_PROOF,
  'mlc-llm': NO_PROOF, 'mlc-llm-wsl': NO_PROOF, 'moe-infinity': NO_PROOF, 'moe-infinity-wsl': NO_PROOF,
  'openvino-model-server': NO_PROOF, 'tensorsharp': NO_PROOF, 'pegainfer': NO_PROOF,
  'pegainfer-wsl': 'Its recorded help lists no context setting, and its plug-in gives no reason.',
  'speedy': 'Its context length is in the settings file its setup writes, and its plug-in lists no settings items to read it from.',
  'foundry-local': 'Its notes do not say where its load settings are set.',
};
test('every text-generation plug-in places its context length, or says why it has none', () => {
  const bad = [];
  for (const v of views()) {
    if (Array.isArray(v.m.tasks) && !v.m.tasks.includes('text-generation')) continue;
    const c = v.resolved.context;
    const ok = c.state === 'option' || c.state === 'setting' || c.state === 'service' || (c.state === 'none' && c.why);
    if (!ok && !CONTEXT_UNKNOWN[v.id]) bad.push(`${v.id} (${v.os}): ${c.state}`);
    if (ok && CONTEXT_UNKNOWN[v.id]) bad.push(`${v.id} places its context now: take it off the list`);
  }
  assert.deepStrictEqual([...new Set(bad)], []);
});

// ---- the rules ----
const A = { id: 'a', name: 'Engine A', featured: [{ flag: '--ctx-size', label: 'Context length' }] };
const optsA = [{ flag: '--ctx-size', aliases: ['-c'], type: 'number' }, { flag: '--parallel', aliases: ['-np'], type: 'number' },
  { flag: '--cache-type-k', aliases: ['-ctk'], type: 'enum', choices: ['f16', 'q8_0', 'q4_0'] }, { flag: '--cache-type-v', aliases: ['-ctv'], type: 'enum', choices: ['f16', 'q8_0', 'q4_0'] },
  { flag: '--n-gpu-layers', aliases: ['-ngl'], type: 'number' }];
const B = { id: 'b', name: 'Engine B', featured: [] };
const optsB = [{ flag: '--max-model-len', aliases: [], type: 'number' }, { flag: '--max-num-seqs', aliases: [], type: 'number' }, { flag: '--kv-cache-dtype', aliases: [], type: 'enum', choices: ['auto', 'fp8'] }];
const rA = roles.resolve(A, optsA), rB = roles.resolve(B, optsB);

test('the precedence: the start sheet > the model\'s load settings > the last values > the saved default > nothing', () => {
  const sheet = { values: { '--ctx-size': '1000' }, extra: 's' }, loads = { context: 2000 }, last = { values: { '--ctx-size': '3000', '--parallel': '2' }, extra: 'l' }, def = { values: { '--ctx-size': '4000', '--n-gpu-layers': '9' }, extra: 'd' };
  const cases = [];
  for (const s of [sheet, null]) for (const l of [loads, null]) for (const la of [last, null]) for (const d of [def, null]) cases.push([s, l, la, d]);
  for (const [s, l, la, d] of cases) {
    const r = roles.prepare({ resolved: rA, sheet: s, loads: l, last: la, engineDefault: d });
    const ctxWant = s ? '1000' : l ? '2000' : la ? '3000' : d ? '4000' : undefined;
    assert.strictEqual(r.values['--ctx-size'], ctxWant, JSON.stringify({ s: !!s, l: !!l, la: !!la, d: !!d }));
    assert.strictEqual(r.from, s ? 'sheet' : la ? 'last' : d ? 'default' : 'none');
    assert.strictEqual(r.extra, s ? 's' : la ? 'l' : d ? 'd' : '');
    // the last values and the saved default are whole records: the default's own flags do not come back under the last ones
    assert.strictEqual(r.values['--n-gpu-layers'], !s && !la && d ? '9' : undefined);
    assert.deepStrictEqual(r.fromLoads, !s && l ? ['context'] : []);
  }
  // a load setting replaces the same setting given under another of its names
  assert.deepStrictEqual(roles.prepare({ resolved: rA, loads: { context: 8192 }, last: { values: { '-c': '512' } } }).values, { '--ctx-size': '8192' });
  // a load setting the engine has no such setting for leaves the last values as they are
  assert.deepStrictEqual(roles.prepare({ resolved: rB, loads: { threads: 8, kvType: 'q8' }, last: { values: { '--max-num-seqs': '4' } } }).values, { '--max-num-seqs': '4' });
});

test('role values become each engine\'s own flags, and a KV cache word becomes both of llama.cpp\'s flags', () => {
  const model = { id: 'm', name: 'M', file: path.join(__dirname, 'x.gguf') };
  const mk = (id, opts) => ({ id, name: id, command: ['{exe}', '--model', '{model}', '--port', '{port}'], featured: [], options: opts });
  const a = runner.buildArgs(mk('a', optsA), process.execPath, model, 9000, 'm', { '@context': 32768, '@kvType': 'q8', '@parallel': 2 }, '', optsA);
  assert.deepStrictEqual(a.args.slice(4), ['--ctx-size', '32768', '--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0', '--parallel', '2']);
  const b = runner.buildArgs(mk('b', optsB), process.execPath, model, 9000, 'm', { '@context': 32768, '@kvType': 'q8', '@parallel': 2 }, '', optsB);
  assert.deepStrictEqual(b.args.slice(4), ['--max-model-len', '32768', '--max-num-seqs', '2']);    // B has no value for q8: not sent
  assert.deepStrictEqual(roles.fromValues(rA, { '--cache-type-k': 'q4_0', '--cache-type-v': 'q4_0', '-c': '4096' }), { context: 4096, kvType: 'q4' });
  assert.deepStrictEqual(roles.fromValues(rA, { '--cache-type-k': 'q4_0', '--cache-type-v': 'f16' }), {});   // K and V disagree: no shared word
});

test('a service\'s load body and load command get the role values under its own names', async () => {
  const model = { id: 'm', name: 'M', file: '' };
  const http = { id: 's', name: 'S', kind: 'service', featured: [{ flag: 'num_ctx', label: 'Context length' }], service: { load: { http: 'POST /api/generate', body: { model: '{service_model}', options: '{options}' } } } };
  const optsH = [{ flag: 'num_ctx', key: 'num_ctx', type: 'number', aliases: [] }];
  const d = await runner.serviceCommand(http, process.execPath, 'http://127.0.0.1:1', model, 'm:1', { '@context': 16384 }, optsH);
  assert.deepStrictEqual(JSON.parse(d[2]), { model: 'm:1', options: { num_ctx: 16384 } });
  const cli = { id: 'c', name: 'C', kind: 'service', featured: [{ flag: '--context-length', label: 'Context length' }, { flag: '--ttl', label: 'Unload when idle' }], service: { load: { command: ['{exe}', 'load', '{service_model}', '{options}'] } } };
  const optsC = [{ flag: '--context-length', type: 'number', aliases: [] }, { flag: '--ttl', type: 'number', aliases: [] }];
  const c = await runner.serviceCommand(cli, process.execPath, null, model, 'm', { '@context': 8192, '@idleUnload': 600 }, optsC);
  assert.deepStrictEqual(c.slice(1), ['load', 'm', '--context-length', '8192', '--ttl', '600']);
});

test('load settings found in old starts, kept across engines, and the ones an engine does not take', () => {
  const derived = roles.derive([{ resolved: rA, values: { '--ctx-size': '4096', '--parallel': '4' }, at: 10 }, { resolved: rB, values: { '--max-model-len': '65536' }, at: 20 }]);
  assert.deepStrictEqual(derived, { context: 65536 });          // the newest start wins per setting; requests at once stay per engine
  // a start on B keeps A's settings B does not have, and takes B's own
  assert.deepStrictEqual(roles.merge(rB, { context: 4096, threads: 8, kvType: 'q8' }, { '--max-model-len': '1000' }), { context: 1000, threads: 8, kvType: 'q8' });
  // a row left empty takes it out only when the user emptied a value it showed
  assert.deepStrictEqual(roles.merge(rB, { context: 4096 }, {}), { context: 4096 });
  assert.deepStrictEqual(roles.merge(rB, { context: 4096 }, {}, ['context']), {});
  // a value of this engine's own that does not carry (0: the model's own limit) replaces a shown one only when said
  assert.deepStrictEqual(roles.merge(rA, { context: 4096 }, { '--ctx-size': '0' }), { context: 4096 });
  assert.deepStrictEqual(roles.merge(rA, { context: 4096 }, { '--ctx-size': '0' }, ['context']), {});
  // stale roles that are no longer shared are dropped
  assert.deepStrictEqual(roles.merge(rB, { context: 1, parallel: 4 }, {}), { context: 1 });
  const maya = { id: 'p', name: 'Project Maya', modelSetup: { settings: { items: [{ key: 'context', label: 'Context length', read: 'arg:--max-context' }] } }, featured: [] };
  const notes = roles.notApplied(roles.resolve(maya, []), { context: 32768, parallel: 2 }, 'Project Maya').map(x => x.text);
  assert.deepStrictEqual(notes, ['Context length: Project Maya takes it from its own settings for this model, so it is not sent.']);
  assert.deepStrictEqual(roles.notApplied(rB, { kvType: 'q8' }, 'Engine B').map(x => x.text), ['KV cache: Engine B has no value for "q8", so it is not sent.']);
});

test('a plug-in\'s "roles" and "readback" are checked when it is read', () => {
  const base = { id: 'x', name: 'X', formats: ['gguf'], command: ['{exe}', '{model}', '--port', '{port}'] };
  const load = m => engines._normalize(JSON.parse(JSON.stringify({ ...base, ...m })), 'x.json');
  assert.ok(load({ roles: { context: '--ctx-size', gpuDevices: null, why: { gpuDevices: 'It always uses the first card.' }, kvType: { flags: ['--k', '--v'], values: { q8: 'q8_0' } } } }));
  assert.throws(() => load({ roles: { contextLength: '--ctx' } }), /role RoundHouse does not have: contextLength/);
  assert.throws(() => load({ roles: { context: { setting: 'context' } } }), /does not list/);
  assert.throws(() => load({ roles: { parallel: { flags: ['--np'], values: { q8: 1 } } } }), /only kvType/);
  assert.throws(() => load({ readback: { http: 'POST /props', context: 'n_ctx' } }), /where to ask/);
  assert.throws(() => load({ readback: { http: 'GET /props' } }), /at least one role/);
  assert.ok(load({ readback: { http: 'GET /props', context: 'default_generation_settings.n_ctx' } }));
});

test('an engine with no role found looks as it did: nothing is known', () => {
  assert.strictEqual(roles.anyKnown(roles.resolve({ id: 'z', featured: [] }, [{ flag: '--steps', aliases: [], type: 'number' }])), false);
  assert.strictEqual(roles.anyKnown(rA), true);
});

test('a value goes to another engine only where it means the same: no 0 or -1, no sizes in K, no requests at once', () => {
  // 0 is "the model's own limit" on llama.cpp and an error on vLLM; -1 is unlimited thinking on llama.cpp
  assert.deepStrictEqual(roles.fromValues(rA, { '--ctx-size': '0' }), {});
  assert.deepStrictEqual(roles.prepare({ resolved: rB, loads: { context: 0 }, last: { values: {} } }).values, {});
  assert.deepStrictEqual(roles.prepare({ resolved: rB, loads: { parallel: 64 }, last: { values: {} } }).values, {});
  // an engine that writes its context as "32K" gets no number of tokens, and gives none
  const crane = roles.resolve({ id: 'c', featured: [{ flag: '--context', label: 'Context length', suggest: ['16K', '32K'] }] }, [{ flag: '--context', aliases: [], type: 'text' }]);
  assert.strictEqual(crane.context.carry, false);
  assert.deepStrictEqual(roles.prepare({ resolved: crane, loads: { context: 32768 }, last: { values: {} } }).values, {});
  assert.deepStrictEqual(roles.fromValues(crane, { '--context': '32768' }), {});
  assert.match(roles.notApplied(crane, { context: 32768 }, 'Crane')[0].text, /cannot tell whether Crane counts it the same way/);
});

test('a flag RoundHouse fills itself, or a GPU count, is never taken for a role; extra arguments are not doubled', () => {
  const m = { id: 'x', managed: ['--max-model-len'], featured: [{ flag: '--max-model-len', label: 'Context length' }, { flag: '--n-gpu', label: 'GPUs', hint: 'How many GPUs to use.' }] };
  const r = roles.resolve(m, [{ flag: '--max-model-len', aliases: [], type: 'number' }, { flag: '--n-gpu', aliases: [], type: 'number' }]);
  assert.strictEqual(r.context.state, 'none');
  assert.strictEqual(r.gpuDevices.state, 'none');
  assert.strictEqual(roles.resolve({ id: 'y', managed: ['--ctx'], roles: { context: '--ctx' } }, []).context.state, 'none');
  // "-c 4096" typed into the extra arguments: the model's context is not added beside it
  const p = roles.prepare({ resolved: rA, loads: { context: 32768 }, last: { values: {}, extra: '-c 4096' } });
  assert.deepStrictEqual(p.values, {}); assert.deepStrictEqual(p.fromLoads, []);
});

test('a KV cache whose values only the plug-in vouches for is a row of its own, but a model\'s KV cache is not sent to it', () => {
  const kobold = views().find(v => v.id === 'koboldcpp').resolved.kvType;
  assert.strictEqual(kobold.state, 'option'); assert.strictEqual(kobold.carry, false);
  const r = { kvType: kobold };
  assert.deepStrictEqual(roles.prepare({ resolved: r, loads: { kvType: 'q8' }, last: { values: {} } }).values, {});
  assert.deepStrictEqual(roles.fromValues(r, { '--quantkv': 'q8_0' }), {});
  assert.match(roles.notApplied(r, { kvType: 'q8' }, 'KoboldCpp')[0].text, /^KV cache: Its KV cache values are not proven to mean the same/);
  // proven ones still carry: llama.cpp (its help lists ggml's type names), Kinetic and Paddock (their own help text)
  for (const id of ['llama-cpp', 'kinetic', 'paddock']) assert.notStrictEqual(views().find(v => v.id === id).resolved.kvType.carry, false, id);
  assert.throws(() => engines._normalize({ id: 'x', name: 'X', formats: ['gguf'], command: ['{exe}'], roles: { kvType: { carry: true } } }, 'x.json'), /can only be false/);
});

test('a flag typed into the extra arguments is passed once, as typed, and is what the engine is asked', () => {
  const model = { id: 'm', name: 'M', file: path.join(__dirname, 'x.gguf') };
  const m = { id: 'a', name: 'a', command: ['{exe}', '--model', '{model}'], featured: [], options: optsA };
  const b = runner.buildArgs(m, process.execPath, model, 9000, 'm', { '--ctx-size': '32768', '--parallel': '2' }, '-c 4096', optsA);
  assert.deepStrictEqual(b.args.slice(2), ['--parallel', '2', '-c', '4096']);
  assert.deepStrictEqual(runner.buildArgs(m, process.execPath, model, 9000, 'm', { '--ctx-size': '32768' }, '--ctx-size=1024', optsA).args.slice(2), ['--ctx-size=1024']);
  assert.strictEqual(roles.extraValue(rA.context, '-c 4096 --flash-attn'), 4096);
  assert.strictEqual(roles.extraValue(rA.context, '--ctx-size=1024'), 1024);
  assert.strictEqual(roles.extraValue(rA.context, '--parallel 2'), undefined);
});

test('a role\'s flag in the extra arguments decides the model\'s stored value: the typed number when it carries, else the stored one stays', () => {
  const merged = (values, extra, loads = { context: 8192 }, cleared = []) => { const w = roles.withExtra(rA, values, extra, cleared); return roles.merge(rA, loads, w.values, w.cleared); };
  // "-c 4096" beside a Context length row of 32768: the engine gets 4096 once, and 4096 is what is kept
  assert.deepStrictEqual(merged({ '--ctx-size': '32768' }, '-c 4096 --flash-attn'), { context: 4096 });
  assert.deepStrictEqual(merged({ '--ctx-size': '32768' }, '--ctx-size=16384'), { context: 16384 });
  // a value that does not carry (0: the model's own limit), or no number at all: the stored value stays as it was,
  // even when the row was emptied on purpose
  assert.deepStrictEqual(merged({ '--ctx-size': '32768' }, '-c 0'), { context: 8192 });
  assert.deepStrictEqual(merged({}, '-c', { context: 8192 }, ['context']), { context: 8192 });
  // no flag of the role in them: as before
  assert.deepStrictEqual(merged({ '--ctx-size': '32768' }, '--flash-attn'), { context: 32768 });
  assert.deepStrictEqual(merged({}, '', { context: 8192 }, ['context']), {});
});
