// "Add an engine", the part that needs no program, no server and no model: from what a program printed for its help
// (and, when there is one, a README) to a draft plug-in and the questions the rules could not settle.
//
// Fixed rules only. Each setting the start command needs is found from the option names the help lists, their value
// words and their descriptions; a rule that finds exactly one candidate settles it, and one that finds several (or none,
// for a setting the command cannot do without) becomes a question with the candidates it found. Nothing here guesses a
// flag the text does not show: every flag in a draft appears in the help text it was given.
//
//   analyse({ helps, readme, exe, name, prefix })   what was found, and the open questions
//   build(analysis, answers, { exe, name, ... })     the plug-in file, from what was found and the answers given
//   commandOf(found)                                 just the start command
'use strict';
const path = require('path');
const { parseHelp } = require('../helpparse');
const R = require('../roles');

const norm = f => String(f || '').replace(/^-+/, '').toLowerCase().replace(/_/g, '-');
const SERVE = ['serve', 'server', 'api'];
// a value word that names a file or folder: the option takes a path
const PATHISH = /^[[<({]?(file|fname|filename|filenames|path|dir|directory|folder|model[-_]?path|model[-_]?file|gguf|model[-_]?dir|model-path)[\]>)}]?$/i;
const NAMEISH = /^[[<({]?(name|model[-_]?name|repo|id|model[-_]?id|tag)[\]>)}]?$/i;
// options that hold the model: their name, in order of preference
const MODEL_NAMES = ['model', 'model-path', 'model-file', 'm', 'model-artifact', 'model-dir', 'gguf', 'weights', 'checkpoint', 'ckpt', 'model-name-or-path', 'diffusion-model'];
const NOT_MODEL = /draft|mmproj|alias|vocoder|lora|tokenizer|vision|clip|vae|proj|url|repo|^hf|served|timeout|type|format|impl|loader|revision|cache|config|dtype|len|name$|-id$|^models?-dir$|^models$/;
const PORT_NAMES = ['port', 'listen-port', 'server-port', 'http-port', 'api-port', 'web-port'];
const NOT_PORT = /metric|grpc|zmq|nccl|master|dist|rpc|prometheus|ws|websocket|debug|dashboard|admin|rank|data-parallel|dp-|kv-|fallback|file|range|offset/;
const HOST_NAMES = ['host', 'hostname', 'listen-ip', 'bind-host', 'listen-host', 'server-host', 'ip', 'bind-ip'];
const ADDR_NAMES = ['addr', 'address', 'bind', 'listen', 'server-bind', 'listen-addr', 'listen-address', 'bind-address', 'server-address', 'http-addr', 'urls'];
const ALIAS_NAMES = ['alias', 'served-model-name', 'model-alias', 'served-name'];
// switches that keep a server from opening a window or a browser page of its own when RoundHouse starts it
const QUIET = /^(no-?browser|no-?open|no-?open-?browser|skip-?launcher|no-?launch)$/;
// options RoundHouse must never set (a browser page, a key RoundHouse would then not send): kept out of the settings
const NEVER = /^(open|launch|open-?browser|show-?gui|api-?key|api-?keys|api-?key-?file|server-?api-?key)$/;
// file types a model option's description may name that are not model formats
const NOT_FORMAT = new Set(['path', 'file', 'dir', 'json', 'txt', 'py', 'html', 'htm', 'exe', 'yaml', 'yml', 'toml', 'cfg', 'ini', 'log', 'sock', 'md', 'csv', 'jinja', 'png', 'jpg', 'jpeg', 'wav', 'mp3', 'dll', 'so', 'bat', 'sh', 'ps1', 'zip', 'tar', 'gz', 'com', 'org', 'io', 'ai', 'net', 'dev', 'cpp', 'pem', 'key', 'crt', 'js', 'css', 'pdf', 'cmd', 'whl', 'git', 'github', 'tokens', 'pt', 'pth', 'jsonl', 'npy', 'npz']);

// the usage lines of a help text (a usage block runs until a blank line)
function usageOf(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n'); const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*usage:?\s/i.test(lines[i]) && !/^\s*usage:\s*$/i.test(lines[i])) continue;
    out.push(lines[i].replace(/^\s*usage:?\s*/i, ''));
    for (let j = i + 1; j < lines.length && lines[j].trim() && /^\s/.test(lines[j]); j++) out.push(lines[j].trim());
  }
  return out;
}
// The subcommands a help names: argparse's {serve,chat}, a "Commands:" section's "  serve   Start the server", and the
// words after the program's name in a usage line ("Usage: kinetic serve [OPTIONS]").
function subcommands(text) {
  const t = String(text || '').replace(/\r/g, ''); const found = [];
  const add = w => { const x = String(w).toLowerCase(); if (/^[a-z][\w-]*$/.test(x) && !found.includes(x)) found.push(x); };
  for (const m of t.matchAll(/\{([a-z][\w-]*(?:,[a-z][\w-]*)+)\}/g)) m[1].split(',').forEach(add);
  let inCmds = false;
  for (const line of t.split('\n')) {
    if (/^\s*(available\s+)?(sub-?)?commands\s*:?\s*$/i.test(line)) { inCmds = true; continue; }
    if (inCmds) {
      const m = line.match(/^\s{1,8}([a-z][\w-]*)(?:,\s*[a-z][\w-]*)*(?:\s{2,}\S|\s*$)/);
      if (m) { add(m[1]); continue; }
      if (line.trim()) inCmds = false;
    }
  }
  for (const u of usageOf(t)) {
    const words = u.split(/\s+/).slice(1);
    for (const w of words) { if (!/^[a-z][\w-]*$/.test(w) || /^(options?|command|args?)$/i.test(w)) break; add(w); }
  }
  return found;
}
// The model as a word of its own, when the usage or the positional arguments name one: [MODEL], <MODEL>, model_tag
const POS_NAME = /^[[<{(]?(model|model[-_]tag|force[-_]model|model[-_]path|model[-_]file)[\]>})]?(\.\.\.)?$/i;
function positionalModel(text) {
  const t = String(text || '').replace(/\r/g, '');
  for (const u of usageOf(t)) for (const w of u.split(/\s+/).slice(1)) if (POS_NAME.test(w)) return w.replace(/[[\]<>{}()]|\.\.\./g, '');
  let inPos = false;
  for (const line of t.split('\n')) {
    if (/^\s*(positional arguments|arguments)\s*:\s*$/i.test(line)) { inPos = true; continue; }
    if (inPos) { const m = line.match(/^\s{1,8}([[<]?[A-Za-z][\w-]*[\]>]?)(\s{2,}|\s*$)/); if (m && POS_NAME.test(m[1])) return m[1].replace(/[[\]<>]/g, ''); if (line.trim() && !/^\s/.test(line)) inPos = false; }
  }
  return null;
}
// What the help says about that word: "  MODEL   a .gguf or .flyx file" or "  [MODEL]" with its text on the next lines
function positionalDesc(text, word) {
  if (!word) return '';
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const re = new RegExp(`^(\\s{1,8})[[<]?${word.replace(/[^\w-]/g, '')}[\\]>]?(\\s{2,}(.*))?$`, 'i');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re); if (!m) continue;
    const out = [m[3] || '']; const ind = m[1].length;
    for (let j = i + 1; j < lines.length && j < i + 5; j++) { const l = lines[j]; if (!l.trim()) { if (out.join('').trim()) break; continue; } if ((l.match(/^\s*/)[0].length) <= ind || /^\s*-/.test(l)) break; out.push(l.trim()); }
    return out.join(' ').trim();
  }
  return '';
}
// A switch the help names only in its prose: "-m loads that model at start"
function prosedModel(text) {
  const m = String(text || '').match(/(?:^|[\s(;,])(-{1,2}[A-Za-z][\w-]*) (?:loads|selects|names|sets|picks|opens) (?:that|the|a) model\b/);
  return m ? m[1] : null;
}

const names = o => [o.flag, ...(o.aliases || [])];
const has = (o, list) => names(o).some(n => list.includes(norm(n)));
const valueWord = o => String(o.value || '').trim().split(/\s+/)[0] || '';
const first = (o, list) => names(o).find(n => list.includes(norm(n))) || o.flag;
const short = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 160);
const choice = (o, why) => ({ value: o.flag, label: o.flag, desc: short(o.desc), why });

// ---- each setting ----
function findModel(opts, text) {
  const cands = opts.filter(o => has(o, MODEL_NAMES) || names(o).some(n => /^-?-?model([-_](path|file|artifact))?$/i.test(n.replace(/^-+/, '')) || (/model/.test(norm(n)) && !NOT_MODEL.test(norm(n)) && (o.type === 'path' || PATHISH.test(valueWord(o))))));
  // "-m" only when its description is about the model (whisper's -m is the model, llama.cpp's -m is --model's alias)
  // and never a helper model: a draft, a projector, an adapter
  const ok = cands.filter(o => !(names(o).every(n => norm(n) === 'm') && !/model/i.test(o.desc)) && o.type !== 'bool' && (has(o, ['model']) || !/\bdraft|drafter|speculative|projector|mmproj|\bvision\b|\blora\b|adapter|\bvae\b/i.test(o.desc)));
  // 3: takes a path; 1: takes a name (a Hub id); 2: either, or the help does not say. "Name or path" is 2.
  const score = o => { const d = String(o.desc || ''); const named = NAMEISH.test(valueWord(o)) || /^name of|hugging ?face (model )?name|\brepo\b/i.test(d); const either = /\bname or path\b|\bpath or (hugging ?face )?name\b/i.test(d);
    return either ? 2 : (o.type === 'path' || PATHISH.test(valueWord(o)) || /\bpath\b|\bfile\b|\.gguf|folder/i.test(d)) ? 3 : named ? 1 : 2; };
  const rank = o => { const i = MODEL_NAMES.findIndex(n => names(o).some(x => norm(x) === n)); return i < 0 ? 99 : i; };
  const sorted = ok.map(o => ({ o, s: score(o), r: rank(o) })).sort((a, b) => b.s - a.s || a.r - b.r);
  const pos = positionalModel(text);
  const top = sorted.filter(x => x.s === (sorted[0] && sorted[0].s));
  const positional = { value: '{positional}', label: 'On its own, with no setting name', desc: pos ? `Its usage line shows ${pos.toUpperCase()} as a word of its own.` : '', why: 'positional' };
  const asChoices = () => [...sorted.map(x => choice(x.o, x.s === 3 ? 'takes a path' : x.s === 1 ? 'takes a name' : 'takes a model')), ...(pos || !sorted.length ? [positional] : [])];
  // the program's own usage line shows the model as a word of its own, and no option says it takes a path: that word
  // is the documented way (vLLM's "vllm serve [model_tag]" beside "--model: Name or path")
  if (pos && (!sorted.length || sorted[0].s < 3)) return { positional: true, how: `its usage line shows ${pos.toUpperCase()} on its own${sorted.length ? `, and ${sorted[0].o.flag} does not say it takes a path` : ''}`, choices: asChoices() };
  // a path option with the model's own name wins; a name-only option ("--model NAME" beside "--model-path PATH") loses
  if (top.length === 1 && top[0].s >= 2) return { flag: first(top[0].o, MODEL_NAMES), how: `${top[0].o.flag}: ${short(top[0].o.desc) || 'the model option'}`, choices: asChoices() };
  const named = top.filter(x => x.r < 99);
  if (top.length > 1 && top[0].s >= 2 && named.length === 1) return { flag: first(named[0].o, MODEL_NAMES), how: `${named[0].o.flag}: ${short(named[0].o.desc) || 'the model option'}`, choices: asChoices() };
  if (top.length > 1 && top[0].s >= 2 && top.some(x => has(x.o, ['model']))) { const w = top.find(x => has(x.o, ['model'])); return { flag: first(w.o, ['model']), how: `${w.o.flag}, the plainest of ${top.length} model options`, choices: asChoices() }; }
  const prose = !sorted.length && prosedModel(text);
  if (prose) return { open: true, choices: [{ value: prose, label: prose, desc: 'Named in its help text, not in its list of options.', why: 'named in the text' }, positional] };
  return { open: true, choices: asChoices().length ? asChoices() : [positional] };
}
// "--addr <ADDR>" whose words say it is host and port together ("127.0.0.1:8000", "HOST:PORT")
const isAddr = o => has(o, ADDR_NAMES) && (/(\d+\.\d+\.\d+\.\d+|host|ip|addr(ess)?|localhost|\]):(\d+|port)\b|host and port|address and port|ip:port|\bhost:port\b/i.test(`${o.value || ''} ${o.desc || ''} ${o.default || ''}`) || /^[[<]?(addr|address)[\]>]?$/i.test(valueWord(o)) && !/\bport\b/i.test(o.desc || '') === false);
function findPort(opts) {
  const named = opts.filter(o => has(o, PORT_NAMES) && !names(o).some(n => NOT_PORT.test(norm(n))));
  const p = opts.filter(o => names(o).some(n => norm(n) === 'p') && /\bport\b/i.test(o.desc) && !named.includes(o));
  const other = opts.filter(o => !named.includes(o) && !p.includes(o) && names(o).some(n => /-port$/.test(norm(n)) && !NOT_PORT.test(norm(n))) && /listen|server|serve|http|bind|api/i.test(o.desc));
  const all = [...named, ...p, ...other].filter(o => o.type !== 'bool');
  const exact = all.filter(o => has(o, ['port']));
  if (exact.length === 1) return { flag: first(exact[0], ['port']), how: `${exact[0].flag}: ${short(exact[0].desc) || 'the port option'}`, choices: all.map(o => choice(o, 'names a port')) };
  if (all.length === 1) return { flag: all[0].flag, how: `${all[0].flag}: ${short(all[0].desc) || 'the port option'}`, choices: all.map(o => choice(o, 'names a port')) };
  const addr = opts.filter(isAddr);
  if (!all.length && addr.length === 1) return { addr: first(addr[0], ADDR_NAMES), how: `${addr[0].flag} takes the address and port together (${short(addr[0].default || addr[0].value)})`, choices: addr.map(o => choice(o, 'takes host:port')) };
  return { open: true, choices: [...all.map(o => choice(o, 'names a port')), ...addr.map(o => ({ ...choice(o, 'takes host:port'), value: `${o.flag}={addr}` }))] };
}
function findHost(opts, port) {
  if (port && port.addr) return { none: true, how: 'the address option holds it' };
  const all = opts.filter(o => has(o, HOST_NAMES) && o.type !== 'bool' && !/name of (the )?container|container name/i.test(o.desc));
  const exact = all.filter(o => has(o, ['host']));
  const pick = exact.length === 1 ? exact[0] : all.length === 1 ? all[0] : null;
  if (pick) return { flag: first(pick, HOST_NAMES), how: `${pick.flag}: ${short(pick.desc) || 'the address to listen on'}`, choices: all.map(o => choice(o, 'names an address')) };
  if (!all.length) return { none: true, how: 'it lists no address option, so it listens where it does by default' };
  return { open: true, optional: true, choices: all.map(o => choice(o, 'names an address')) };
}
function findAlias(opts) {
  const all = opts.filter(o => (has(o, ALIAS_NAMES) || (has(o, ['name']) && /served|alias|model name|name of the model|reported by the api|api reports|by the api/i.test(o.desc))) && o.type !== 'bool' && !/name of (the )?container|container name|container in which/i.test(o.desc));
  if (all.length === 1) return { flag: first(all[0], [...ALIAS_NAMES, 'name']), how: `${all[0].flag}: ${short(all[0].desc) || 'the name apps use'}` };
  if (!all.length) return { none: true };
  const exact = all.find(o => has(o, ['alias'])) || all.find(o => has(o, ['served-model-name']));
  return exact ? { flag: first(exact, ALIAS_NAMES), how: `${exact.flag}: ${short(exact.desc)}` } : { none: true, several: all.map(o => o.flag) };
}
// Model file types: the extensions the model option (or the whole help) names. The engine's own type, one only it
// names, comes first, as the plug-in format rule wants (spec section 6).
function findFormats(opts, text, model, posDesc) {
  const m = model && model.flag ? opts.find(o => names(o).includes(model.flag)) : null;
  const near = `${m ? m.desc : ''} ${m ? m.value || '' : ''} ${m && m.default ? m.default : ''} ${posDesc || ''}`;
  const all = String(text || '');
  // ".gguf", ".flyx", and the last extension of a file name ("models/ggml-base.en.bin")
  const exts = s => [...new Set([...s.matchAll(/(?:^|[\s(,'"`/*[])\.([a-z][a-z0-9]{1,9})\b|[\w-]+(?:\.[\w-]+)*\.([a-z][a-z0-9]{1,9})(?=[\s\]),;'"`]|$)/gi)].map(x => (x[1] || x[2]).toLowerCase()).filter(e => !NOT_FORMAT.has(e) && !/^(e\.g|i\.e|en|vs)$/.test(e)))];
  const out = [];
  for (const e of exts(near)) if (!out.includes(e)) out.push(e);
  if (/\bgguf\b/i.test(near) || (!out.length && /\.gguf\b|\bgguf\b/i.test(all))) { if (!out.includes('gguf')) out.push('gguf'); }
  if (/safetensors?|hugging ?face (model|repo|snapshot)|transformers model|model folder|hf model|repo id|model id/i.test(near) || (!out.length && /\bsafetensors?\b/i.test(all))) { if (!out.includes('safetensors')) out.push('safetensors'); }
  // the shared types first (gguf), then the engine's own, then folders and the rest
  const own = out.filter(e => e !== 'gguf' && e !== 'safetensors');
  const formats = [...(out.includes('gguf') ? ['gguf'] : []), ...own, ...(out.includes('safetensors') ? ['safetensors'] : [])];
  return formats.length ? { list: formats, how: `${m ? `${m.flag}'s description` : posDesc ? 'the description of the model word' : 'its help'} names ${formats.map(f => (f === 'safetensors' ? 'Hugging Face model folders' : `.${f}`)).join(', ')}` } : { open: true, list: [] };
}

// ---- the whole reading ----
// helps: [{ args: ['serve', '--help'], text }] in the order they were run. prefix: words that always come first
// (['-m', 'pkg.server'] for a Python module). Gives the reading, never throws on odd text.
function analyse({ helps = [], readme = '', exe = '', name = '', prefix = [] } = {}) {
  const readings = helps.filter(x => x && typeof x.text === 'string');
  const parsed = readings.map(x => ({ args: x.args || [], text: x.text.slice(0, 400000), opts: parseHelp(x.text.slice(0, 400000)) }));
  // the subcommand: the help of a subcommand that was read (its args), else one the top help names
  // A subcommand's help: one read as "<sub> --help" ("--server --help" is a switch, not a subcommand). The one that
  // starts the server is serve, server or api; else any whose own help has both a model and a port setting (Strata's
  // "launch"). The top help is the reading of no subcommand.
  const subOf = x => (x.args.length && /^[a-z][\w-]*$/.test(x.args[0]) && !/^help$/.test(x.args[0]) ? x.args[0] : null);
  const top = parsed.find(x => !subOf(x)) || parsed[0] || { text: '', opts: [], args: [] };
  const serves = x => { const m = findModel(x.opts, x.text); const p = findPort(x.opts); return !m.open && !p.open; };
  const readSub = parsed.find(x => SERVE.includes(subOf(x))) || parsed.find(x => subOf(x) && serves(x));
  const named = subcommands(top.text);
  const sub = readSub ? subOf(readSub) : SERVE.find(s => named.includes(s)) || null;
  // the options that start the server: the subcommand's own help when it was read, else everything read
  const main = readSub || top;
  const opts = []; for (const p of readSub ? [readSub] : parsed) for (const o of p.opts) if (!opts.some(x => x.flag === o.flag)) opts.push(o);
  const text = (readSub ? readSub.text : parsed.map(p => p.text).join('\n'));
  // a "server mode" switch on a program that does more (llamafile's --server)
  // (or one the help was read with: "llamafile --server --help")
  const HELPW = /^(--help(=\w+)?|-h|help)$/;
  const readWith = (readSub || top).args.filter(a => !HELPW.test(a) && a !== sub);
  const mode = readWith.find(a => /^--?server$/.test(a)) || (!sub ? (opts.find(o => o.flag === '--server' && o.type === 'bool' && /server|http|api/i.test(o.desc)) || {}).flag : null) || null;
  const model = findModel(opts, text);
  const port = findPort(opts);
  const host = findHost(opts, port);
  const alias = findAlias(opts);
  const formats = findFormats(opts, `${text}\n${readme || ''}`, model, positionalDesc(text, positionalModel(text)));
  const quiet = opts.filter(o => o.type === 'bool' && names(o).some(n => QUIET.test(norm(n)))).map(o => names(o).find(n => QUIET.test(norm(n))));
  const version = parsed.some(x => x.opts.some(o => names(o).includes('--version'))) ? ['--version'] : null;
  const helpArgs = (readSub || top).args && (readSub || top).args.length ? (readSub || top).args : ['--help'];
  const never = opts.filter(o => names(o).some(n => NEVER.test(norm(n)))).map(o => o.flag);
  const tagline = taglineOf(main.text) || taglineOf(top.text);
  const found = { sub, mode, prefix: (prefix || []).map(String), model, port, host, alias, formats, quiet, version, help: [...(prefix || []), ...helpArgs], never, tagline, optionCount: opts.length, subcommands: named };
  return { found, questions: questionsOf(found), name: name || nameOf(exe), options: opts.map(o => ({ flag: o.flag, aliases: o.aliases || [], type: o.type, desc: short(o.desc), ...(o.choices ? { choices: o.choices } : {}) })) };
}
// one plain line about what it is: the first sentence of prose near the top of its help (a line that starts with a
// capital letter at most two spaces in, with its next line joined when the sentence goes on), never a log line, a
// version line, a usage line or a path
function taglineOf(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').slice(0, 14);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]; const l = raw.trim();
    if (!/^ {0,2}[A-Z](?:[a-z]|\s)/.test(raw) || /:$/.test(l) || /^(usage|options|arguments|commands|version)\b/i.test(l) || /^[\w.-]+:\s/.test(l) || /[█╗╔═║]/.test(l)) continue;
    let t = l;
    for (let j = i + 1; j < lines.length && j < i + 3 && !/[.!?)]$/.test(t); j++) { const n = lines[j]; if (!n.trim() || /^\s*(-|usage|\[)/i.test(n)) break; t += ` ${n.trim()}`; }
    t = t.replace(/\s+/g, ' '); const end = t.search(/[.!?]\s/); if (end > 0) t = t.slice(0, end + 1);
    if (t.length < 12 || t.length > 160 || /[\\/]\w+[\\/]|\bcommit\b|\bversion\b|[{}`]/i.test(t) || !/\s/.test(t)) continue;
    return t.replace(/[.:;,]?$/, '.');
  }
  return null;
}
const nameOf = exe => path.basename(String(exe || '').replace(/\\/g, '/')).replace(/\.(exe|cmd|bat|sh|py|appimage)$/i, '').replace(/[-_](server|serve|cli|runner)$/i, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) || 'New engine';
const idOf = name => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'engine';

// The questions a person answers in the form: only what the rules left open.
function questionsOf(f) {
  const q = [];
  if (f.model.open) q.push({ id: 'model', required: true, text: 'How is it told which model to load?', choices: f.model.choices });
  if (f.port.open) q.push({ id: 'port', required: true, text: f.port.choices.length ? 'Which of these is the port setting?' : 'Its help lists no port setting. Which option sets the port it listens on?', choices: f.port.choices, free: true });
  if (f.host.open) q.push({ id: 'host', required: false, text: 'Which of these is the address it listens on?', choices: [...f.host.choices, { value: '', label: 'None of these' }] });
  if (f.formats.open) q.push({ id: 'formats', required: true, text: 'Which kinds of model file does it run?', choices: [{ value: 'gguf', label: 'GGUF files (.gguf)' }, { value: 'safetensors', label: 'Hugging Face model folders (safetensors)' }], free: true, many: true });
  return q;
}

// What the answers settle: { model: '--model' | '{positional}', port: '--port' | '--addr={addr}', host, formats: [] }
function settle(found, answers = {}) {
  const f = JSON.parse(JSON.stringify(found));
  const flagOk = v => typeof v === 'string' && /^-{1,2}[A-Za-z0-9][\w.-]*$/.test(v);
  if (answers.model != null) {
    if (answers.model === '{positional}') f.model = { positional: true, how: 'you chose it' };
    else if (flagOk(answers.model)) f.model = { flag: answers.model, how: 'you chose it' };
  }
  if (answers.port != null) {
    const m = String(answers.port).match(/^(-{1,2}[A-Za-z0-9][\w.-]*)=\{addr\}$/);
    if (m) f.port = { addr: m[1], how: 'you chose it' }; else if (flagOk(answers.port)) f.port = { flag: answers.port, how: 'you chose it' };
    if (f.port.addr) f.host = { none: true };
  }
  if (answers.host != null) f.host = flagOk(answers.host) ? { flag: answers.host, how: 'you chose it' } : { none: true, how: 'you said none' };
  if (answers.formats != null) {
    const list = (Array.isArray(answers.formats) ? answers.formats : String(answers.formats).split(/[,\s]+/)).map(x => String(x).toLowerCase().replace(/^\./, '').trim()).filter(x => /^[a-z0-9][a-z0-9_-]{0,19}$/.test(x));
    if (list.length) f.formats = { list: [...new Set(list)], how: 'you chose them' };
  }
  return f;
}
// What is still open after the answers, by question id
const stillOpen = f => [f.model.open && 'model', f.port.open && 'port', f.formats.open && 'formats'].filter(Boolean);

// The start command: {exe}, the prefix, the subcommand or server switch, the model, the address, the name, the quiet switches.
function commandOf(f) {
  const c = ['{exe}', ...(f.prefix || []), ...(f.sub ? [f.sub] : []), ...(f.mode ? [f.mode] : [])];
  if (f.model.positional) c.push('{model}'); else if (f.model.flag) c.push(f.model.flag, '{model}');
  if (f.host.flag) c.push(f.host.flag, '{host}');
  if (f.port.addr) c.push(f.port.addr, '{host}:{port}'); else if (f.port.flag) c.push(f.port.flag, '{port}');
  if (f.alias && f.alias.flag) c.push(f.alias.flag, '{alias}');
  for (const q of f.quiet || []) if (!c.includes(q)) c.push(q);
  return c;
}

// The plug-in file. o: { exe, name, id, tagline, reason (why there is no install), install (an install.auto), verified }
function build(analysis, answers = {}, o = {}) {
  const f = settle(analysis.found, answers);
  const open = stillOpen(f);
  if (open.length) throw Object.assign(new Error(`Answer the question about the ${open.join(' and the ')} first.`), { open });
  const name = String(o.name || analysis.name || 'New engine').trim().slice(0, 60) || 'New engine';
  const command = commandOf(f);
  const managed = [...new Set([f.model.flag, f.port.flag, f.port.addr, f.host.flag, f.alias && f.alias.flag, ...(f.quiet || []), ...(f.never || [])].filter(Boolean))];
  const featured = featuredOf(analysis, f, managed);
  const m = {
    id: o.id || idOf(name), name,
    tagline: String(o.tagline || f.tagline || `Added from ${path.basename(String(o.exe || 'its program').replace(/\\/g, '/'))}.`).trim().slice(0, 160),
    formats: f.formats.list,
    executable: { candidates: o.exe ? [o.exe] : [] },
    command, help: [f.help], managed,
    ...(f.version ? { version: [...(f.prefix || []), ...f.version] } : {}),
    ...(featured.length ? { featured } : {}),
    ...(o.ready ? { ready: o.ready } : {}),
    install: o.install ? { auto: o.install, ...(o.installUrl ? { url: o.installUrl } : {}), summary: o.installSummary || 'RoundHouse installs it from its GitHub release.' }
      : { manual: o.reason || 'It was added from a program that was already on this computer, so RoundHouse had nothing to install.', summary: 'Install a newer version yourself, then press Read settings again on its card.' },
    verified: o.verified || false,
  };
  return m;
}
// The settings a person most often changes, for the start sheet: each role the rules can name by itself (spec 28),
// with the role's own label, and nothing RoundHouse sets itself.
function featuredOf(analysis, f, managed) {
  const opts = [];
  // a role is found from the option names alone, exactly as the start sheet will find it
  const fake = { id: 'draft', kind: 'process', featured: [], options: [], managed };
  let resolved = {}; try { resolved = R.resolve(fake, analysis.options || []); } catch { resolved = {}; }
  const LABEL = { context: 'Context length', gpuLayers: 'GPU layers', gpuMemory: 'GPU memory share', parallel: 'Parallel requests', threads: 'CPU threads', thinkingBudget: 'Thinking budget' };
  for (const [id, e] of Object.entries(resolved)) if (e && e.state === 'option' && LABEL[id] && e.flags && e.flags[0] && !managed.includes(e.flags[0])) opts.push({ flag: e.flags[0], label: LABEL[id] });
  return opts.slice(0, 9);
}

module.exports = { analyse, build, settle, stillOpen, commandOf, subcommands, positionalModel, usageOf, taglineOf, nameOf, idOf, norm, SERVE };
