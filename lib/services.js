// Service engines (kind "service"): a daemon such as Ollama or LM Studio that is already running, or that RoundHouse
// starts once, and that loads and unloads models itself. Every action in a plug-in's "service" section is either an
// HTTP call to the service or a command, so a service driven by a CLI fits as well as one driven by HTTP.
'use strict';
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { fill, lookup, exeVars, run, programOf } = require('./engines');
const platform = require('./platform');

// Spec section 30: a service whose own interface RoundHouse speaks in code ("driver"), such as ComfyUI's workflows.
const DRIVERS = { comfyui: () => require('./comfy') };
// Section 35: a process plug-in may name one too ("driver" beside "command"): a copy RoundHouse runs itself.
const driverOf = m => { const d = m && (m.kind === 'service' ? m.service && m.service.driver : m.driver); return typeof d === 'string' && Object.prototype.hasOwnProperty.call(DRIVERS, d) ? DRIVERS[d]() : null; };
// "address": { "loopback": true }: only an address on this computer is ever used
const LOOP = new Set(['127.0.0.1', 'localhost', '[::1]']);
const isLoopback = url => { try { return LOOP.has(new URL(url).hostname); } catch { return false; } };

const get = (obj, dotted) => (dotted == null || dotted === '' ? obj : String(dotted).split('.').reduce((o, k) => (o != null && typeof o === 'object' ? o[k] : undefined), obj));
const parseJson = s => { try { return JSON.parse(s); } catch { /* not JSON */ } const t = String(s || '').trim(); const at = t.search(/[[{]/); if (at > 0) { try { return JSON.parse(t.slice(at)); } catch { /* still not */ } } return undefined; };

// "127.0.0.1:11435", "0.0.0.0", "http://[::]:11434/" -> "http://127.0.0.1:<port>". A listening-on-everything address is reached locally.
function normalizeUrl(v, defaultPort) {
  let s = String(v || '').trim(); if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  let u; try { u = new URL(s); } catch { return null; }
  if (['0.0.0.0', '[::]', '::', ''].includes(u.hostname)) u.hostname = '127.0.0.1';
  if (!u.port && defaultPort) u.port = String(defaultPort);
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

function request(base, method, p, body, ms = 10000) {
  return new Promise(resolve => {
    let u; try { u = new URL(`${String(base).replace(/\/+$/, '')}${p.startsWith('/') ? '' : '/'}${p}`); } catch (e) { return resolve({ status: 0, error: e.message }); }
    const data = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method, timeout: ms,
      headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, text, json: parseJson(text) }); });
    });
    req.on('error', e => resolve({ status: 0, error: e.message })); req.on('timeout', () => { req.destroy(new Error('timed out')); });
    req.end(data || undefined);
  });
}

// Options chosen in the UI, typed for a JSON body: { "num_ctx": 8192 }. An option's "key" may be dotted
// ("options.num_gpu"): the value then goes inside that object ({ "options": { "num_gpu": 20 } }), so one "{options}"
// can fill fields at the top of a body and inside it (spec section 28.1).
function optionObject(values = {}, options = []) {
  const byFlag = new Map(options.map(o => [o.flag, o])); const out = {};
  for (const [flag, v] of Object.entries(values)) {
    if (v === '' || v == null || v === false) continue;
    const o = byFlag.get(flag) || {};
    const path = String(o.key || flag).split('.'); const last = path.pop(); let at = out;
    for (const k of path) { if (!at[k] || typeof at[k] !== 'object' || Array.isArray(at[k])) at[k] = {}; at = at[k]; }
    if (v === true || v === 'on') at[last] = true;
    else if (v === 'off') at[last] = false;
    else if (o.type === 'number' && /^-?\d+(\.\d+)?$/.test(String(v).trim())) at[last] = +v;
    else at[last] = String(v);
  }
  return out;
}
// The options a service also wants in every request passed to it ("everyRequest": true, spec section 28.1), as the
// top-level fields of a request body: { "keep_alive": 600 }. Only options with a plain (not dotted) key.
function requestFields(values = {}, options = []) {
  const every = options.filter(o => o && o.everyRequest === true && !String(o.key || o.flag).includes('.'));
  if (!every.length) return {};
  const picked = Object.fromEntries(Object.entries(values || {}).filter(([f]) => every.some(o => o.flag === f)));
  return optionObject(picked, every);
}
// The same options as command-line words: --context-length 8192 --gpu max
function optionArgs(values = {}, options = []) {
  const byFlag = new Map(options.map(o => [o.flag, o])); const args = [];
  for (const [flag, v] of Object.entries(values)) {
    if (v === '' || v == null || v === false) continue;
    const o = byFlag.get(flag);
    if (v === true || (v === 'on' && o && o.type === 'bool')) args.push(flag);
    else if (v === 'off' && o && o.negate) args.push(o.negate);
    else args.push(flag, String(v));
  }
  return args;
}
// A JSON value with the template values filled in (spec sections 7 and 16):
// - a string that is exactly "{options}" becomes the options object;
// - a string that is exactly one dotted value ("{service_entry.size}") keeps that value's own JSON type, and is null
//   when the value is missing (a string with more around it is filled as text, as everywhere else);
// - the key "..." merges the object it stands for into the surrounding object, where it is written, so later keys win.
const ONE = /^\{(\w+(?:\.[\w-]+)+)\}$/;
function fillBody(body, vars, opts) {
  if (typeof body === 'string') {
    if (body === '{options}') return opts;
    const one = body.match(ONE);
    if (one && one[1].split('.')[0] in vars) { const v = lookup(vars, one[1]); return v === undefined ? null : v; }
    return fill(body, vars);
  }
  if (Array.isArray(body)) return body.map(b => fillBody(b, vars, opts));
  if (body && typeof body === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(body)) {
      const val = fillBody(v, vars, opts);
      if (k === '...') { if (val && typeof val === 'object' && !Array.isArray(val)) Object.assign(out, val); }
      else out[k] = val;
    }
    return out;
  }
  return body;
}

// What an action will do, without doing it: for the "Show command" box.
function describe(action, base, exe, vars, values, options) {
  if (!action) return [];
  if (action.http) {
    const [method, p] = String(action.http).split(/\s+/);
    const body = action.body ? fillBody(action.body, { ...exeVars(exe), ...vars }, optionObject(values, options)) : null;
    return [method, `${base || ''}${fill(p, vars)}`, ...(body ? [JSON.stringify(body)] : [])];
  }
  const words = commandWords(action, exe, vars, values, options);
  return words;
}
function commandWords(action, exe, vars, values = {}, options = []) {
  const all = { ...exeVars(exe), ...vars }; const opts = optionArgs(values, options); const out = []; let placed = false;
  for (const c of action.command || []) { if (c === '{options}') { out.push(...opts); placed = true; } else out.push(fill(c, all)); }
  if (!placed) out.push(...opts);
  return out;
}

// Runs one action. Returns { ok, json, text, message }; message is the service's own words when it failed.
// a service engine (Ollama, LM Studio) is the user's own app: it gets the usual list plus its own settings variables
const serviceEnv = () => require('./envpolicy').engineEnv({ envPass: ['OLLAMA_*', 'LMSTUDIO_*', 'LMS_*'] });
async function act(action, { base, exe, vars = {}, values, options, cwd, manifest } = {}) {
  if (!action) return { ok: false, message: 'This engine does not define that action.' };
  const ms = Math.max(1, +action.timeoutSec || 30) * 1000;
  if (action.http) {
    const [method, p] = String(action.http).split(/\s+/);
    if (!base) return { ok: false, message: 'The service address is not known.' };
    const body = action.body ? fillBody(action.body, { ...exeVars(exe), ...vars }, optionObject(values, options)) : null;
    const r = await request(base, (method || 'GET').toUpperCase(), fill(p || '/', vars), body, ms);
    const err = r.json && typeof r.json === 'object' && !Array.isArray(r.json) && r.json.error;
    const ok = r.status >= 200 && r.status < 300 && !err;
    return { ok, json: r.json, text: r.text || r.error || '', status: r.status,
      message: ok ? null : (err ? (err.message || String(err)) : r.error ? `No answer from ${base}: ${r.error}` : `HTTP ${r.status}: ${String(r.text || '').slice(0, 200)}`) };
  }
  if (Array.isArray(action.command) && action.command.length) {
    const [prog, ...args] = commandWords(action, exe, vars, values, options);
    const env = action.env ? Object.fromEntries(Object.entries(action.env).map(([k, v]) => [k, fill(v, { ...exeVars(exe), ...vars })])) : undefined;
    const whole = () => require('./media').addTo({ ...serviceEnv(), ...(env || {}) }, manifest, programOf(prog));   // with FFmpeg for a plug-in that needs it (spec section 39)
    if (action.background) {                                  // a daemon: started and left running on its own
      // Windows: with a console of its own that has no window (lib/platform.js), so what it starts opens no windows
      const viaHelper = await platform.startEngine({ program: programOf(prog), args, cwd: cwd || path.dirname(exe), env: whole(), log: '' }).catch(e => ({ error: e }));
      if (viaHelper && viaHelper.error) return { ok: false, message: `Could not start it: ${viaHelper.error.message}` };
      if (viaHelper) return { ok: true, pid: viaHelper.pid, text: '' };
      return new Promise(resolve => {
        try {
          const child = spawn(programOf(prog), args, { cwd: cwd || path.dirname(exe), env: whole(), stdio: 'ignore', windowsHide: true, detached: true });
          child.once('error', e => resolve({ ok: false, message: `Could not start it: ${e.message}` }));
          child.once('spawn', () => { child.unref(); resolve({ ok: true, pid: child.pid, text: '' }); });
        } catch (e) { resolve({ ok: false, message: e.message }); }
      });
    }
    const r = await run(programOf(prog), args, cwd || path.dirname(exe), ms, env);
    const lines = r.text.split(/\r?\n/).map(s => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim()).filter(Boolean);
    return { ok: r.code === 0, json: parseJson(r.stdout), text: r.text, message: r.code === 0 ? null : (lines.filter(l => /error|fail|not|cannot|could/i.test(l)).pop() || lines.pop() || r.error || `Exit code ${r.code}`) };
  }
  return { ok: false, message: 'The action has neither "http" nor "command".' };
}

async function healthy(m, exe, base) {
  const h = m.service.health;
  if (!h) { const r = await request(base, 'GET', `${m.service.openai || '/v1'}/models`, null, 2500); return r.status === 200; }
  const r = await act({ timeoutSec: 3, ...h }, { base, exe });
  return r.ok && (!h.expect || get(r.json, h.expect) !== undefined);
}

// Where the service answers. The user's setting, then the environment variables the plug-in names, then a command
// that reports it, then the plug-in's usual addresses: the first one that passes the health check wins, so a variable
// that says one port while the service listens on another does not mislead it.
const addrCache = new Map();
async function address(m, exe, settings = {}, force = false) {
  const c = addrCache.get(m.id);
  if (!force && c && Date.now() - c.at < 10000) return c.value;
  const a = m.service.address || {}; const cands = (a.candidates || []).map(x => normalizeUrl(x)).filter(Boolean);
  const defPort = cands.length ? new URL(cands[0]).port : null;
  const list = [];
  if (settings.address) {                                   // an address the user set is the only one tried
    let url = normalizeUrl(settings.address, defPort);
    if (url && a.loopback && !isLoopback(url)) url = null;   // never another computer's, whatever the settings say
    const value = { url, up: !!url && await healthy(m, exe, url), tried: url ? [url] : [] };
    addrCache.set(m.id, { at: Date.now(), value }); return value;
  }
  for (const v of a.env || []) if (process.env[v]) list.push(normalizeUrl(process.env[v], defPort));
  if (a.command && exe) {
    const r = await act({ command: a.command, timeoutSec: a.timeoutSec || 15 }, { exe });
    if (a.match) {                                          // plain-text output: every address the pattern finds (spec section 17)
      const text = String(r.text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      try { for (const x of text.matchAll(new RegExp(a.match, 'gi'))) list.push(normalizeUrl(x[1] || x[0], defPort)); } catch { /* a bad pattern finds nothing */ }
    } else {
      const port = r.json && get(r.json, a.port || 'port'); const url = r.json && a.url && get(r.json, a.url);
      if (url) list.push(normalizeUrl(url, defPort)); else if (port) list.push(`http://127.0.0.1:${port}`);
    }
  }
  list.push(...cands);
  const tried = [...new Set(list.filter(Boolean))].filter(u => !a.loopback || isLoopback(u));
  let value = { url: tried[0] || null, up: false, tried };
  for (const url of tried) if (await healthy(m, exe, url)) { value = { url, up: true, tried }; break; }
  addrCache.set(m.id, { at: Date.now(), value });
  return value;
}
const forgetAddress = id => addrCache.delete(id);

// Starts the service when it is not answering, and waits for it.
async function ensureUp(m, exe, settings, log = () => {}) {
  let a = await address(m, exe, settings, true);
  if (a.up) return a;
  const st = m.service.start;
  if (!st) throw new Error(`${m.name} is not running, and its plug-in does not say how to start it. Start it yourself, then try again.`);
  log(`> ${describe(st, a.url, exe, {}, {}, []).join(' ')}`);
  const r = await act(st, { base: a.url, exe, manifest: m });
  if (!r.ok) throw new Error(`${m.name} could not be started: ${r.message}`);
  const wait = Math.max(5, +st.waitSec || 30); const until = Date.now() + wait * 1000;
  while (Date.now() < until) {
    await new Promise(res => setTimeout(res, 1000));
    a = await address(m, exe, settings, true);
    if (a.up) { log(`${m.name} is answering at ${a.url}`); return a; }
  }
  throw new Error(`${m.name} was started but did not answer within ${wait} seconds.`);
}

// The service's models ("models") or the ones in memory now ("loaded"), as { id, name, path, size, category }.
async function list(m, exe, base, which) {
  const d = driverOf(m);
  if (d && d.list) return d.list(m, base, which);
  const spec = m.service[which]; if (!spec) return null;
  const r = await act(spec, { base, exe });
  if (!r.ok) throw new Error(r.message);
  const arr = get(r.json, spec.list || '');
  if (!Array.isArray(arr)) throw new Error(`${m.name} gave an answer RoundHouse could not read.`);
  // a list of plain names is read as ids; "sizeUnit" (kb, mb, gb) is for services that do not count in bytes
  const unit = { kb: 1e3, mb: 1e6, gb: 1e9 }[String(spec.sizeUnit || '').toLowerCase()] || 1;
  // "entry" is the service's own record, for {service_entry.…} in the load action (spec section 16)
  // "model" (for "loaded"): the field that gives the service's own id of the model, when a loaded copy is known by
  // another name (LM Studio's identifier); by default the id itself
  // "where": only the entries whose dotted paths hold exactly these values (Magnitude lists every model, each with its
  // state); "failed" (for "loaded"): the entries that say a load failed, kept aside with "failedReason" (spec section 7)
  const out = arr.filter(e => !spec.where || matches(e, spec.where)).map(e => (typeof e === 'string' || typeof e === 'number' ? { id: String(e), name: String(e), model: String(e), path: null, size: 0, category: '', entry: e } : { id: String(get(e, spec.id || 'id') ?? ''), name: get(e, spec.name || spec.id || 'id'), model: String(get(e, spec.model || spec.id || 'id') ?? ''), path: spec.path ? get(e, spec.path) : null,
    size: Math.round((+get(e, spec.size || 'size') || 0) * unit), category: spec.category ? String(get(e, spec.category) || '') : '', entry: e })).filter(e => e.id);
  if (spec.failed) out.failed = arr.filter(e => matches(e, spec.failed)).map(e => ({ id: String(get(e, spec.id || 'id') ?? ''), reason: spec.failedReason ? String(get(e, spec.failedReason) ?? '').trim() : '' }));
  return out;
}
const matches = (e, pairs) => !!e && typeof e === 'object' && Object.entries(pairs).every(([k, v]) => get(e, k) === v);
// Whether an action uses {service_entry…}, so the model's record has to be read before it runs.
const usesEntry = action => !!action && JSON.stringify(action).includes('{service_entry');

module.exports = { driverOf, isLoopback, act, describe, address, forgetAddress, ensureUp, list, usesEntry, normalizeUrl, optionObject, optionArgs, requestFields, fillBody, get, request };
