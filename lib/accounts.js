'use strict';
// Sign-ins that engines need (a Hugging Face token to fetch a gated model, an NVIDIA key for its containers, any other
// key an engine reads from its environment). A token is kept in one file in Switchboard's data folder, is never sent
// back to the window, and reaches an engine only as environment variables when that engine starts.
const fs = require('fs');
const path = require('path');
const os = require('os');
const platform = require('./platform');

const FILE = path.join(platform.DATA, 'accounts.json');

const PROVIDERS = [
  { id: 'huggingface', name: 'Hugging Face', tint: '#ff9d00',
    about: 'Needed for models that ask you to accept terms first (gated models) and for private ones. A token with Read access is enough.',
    tokenUrl: 'https://huggingface.co/settings/tokens/new?tokenType=read', manageUrl: 'https://huggingface.co/settings/tokens', tokenHint: 'Starts with hf_',
    vars: ['HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN'] },
  { id: 'nvidia', name: 'NVIDIA NGC', tint: '#76b900',
    about: 'Needed by NVIDIA\'s own engines and containers (TensorRT-LLM, Triton, NIM). Fetching a container from nvcr.io also needs a one-time "docker login nvcr.io" in a terminal.',
    tokenUrl: 'https://org.ngc.nvidia.com/account/api-keys', manageUrl: 'https://org.ngc.nvidia.com/account/api-keys', tokenHint: 'Starts with nvapi-',
    vars: ['NGC_API_KEY', 'NVIDIA_API_KEY'] },
  { id: 'github', name: 'GitHub', tint: '#8b949e',
    about: 'Without it, GitHub allows 60 lookups an hour, which installing and updating engines can use up. Signed in, Switchboard gets 5,000, and engines you allow can fetch from your private repositories. A fine-grained token with read-only access to public repositories is enough.',
    tokenUrl: 'https://github.com/settings/personal-access-tokens/new', manageUrl: 'https://github.com/settings/personal-access-tokens', manageClassic: 'https://github.com/settings/tokens', tokenHint: 'Starts with github_pat_ or ghp_',
    vars: ['GITHUB_TOKEN', 'GH_TOKEN'] },
];
const CHECKS = new Set(['huggingface', 'github']);   // services that can say who a token belongs to
// names an engine's environment must never get from here: they change what program runs, not what it signs in to
const BLOCKED = /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|SHELL|WSLENV|NODE_OPTIONS|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|LD_.*|DYLD_.*|SWITCHBOARD_.*)$/i;

let cache = null;
function read() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { cache = {}; }
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) cache = {};
  return cache;
}
function write() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
  try { fs.chmodSync(FILE, 0o600); } catch { /* Windows keeps its own permissions */ }
}
const tail = t => (t.length > 8 ? `…${t.slice(-4)}` : '…');
const clean = t => String(t == null ? '' : t).trim().replace(/^["']|["']$/g, '');

// A sign-in made outside Switchboard that is already on this computer (the Hugging Face command-line login).
function found(id) {
  if (id === 'github') { for (const v of ['GH_TOKEN', 'GITHUB_TOKEN']) if (process.env[v]) return { token: process.env[v].trim(), source: `the ${v} variable` }; return null; }
  if (id !== 'huggingface') return null;
  for (const v of ['HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN']) if (process.env[v]) return { token: process.env[v].trim(), source: `the ${v} variable` };
  const files = [process.env.HF_TOKEN_PATH, process.env.HF_HOME && path.join(platform.expand(process.env.HF_HOME), 'token'), path.join(os.homedir(), '.cache', 'huggingface', 'token')];
  for (const f of files) { if (!f) continue; try { const t = fs.readFileSync(f, 'utf8').trim(); if (t) return { token: t, source: f }; } catch { /* none */ } }
  return null;
}

// Ask the service who a token belongs to. { ok: true, user, access } | { ok: false, reason } | { ok: null } when it cannot be asked.
async function verify(id, token) {
  if (id === 'github') return verifyGithub(token);
  if (id !== 'huggingface') return { ok: null };
  try {
    const r = await fetch('https://huggingface.co/api/whoami-v2', { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    if (r.status === 401 || r.status === 403) return { ok: false, reason: 'Hugging Face did not accept this token. Check that all of it was copied, and that it has not been deleted or expired.' };
    if (!r.ok) return { ok: null, reason: `Hugging Face answered with an error (${r.status}), so the token could not be checked.` };
    const j = await r.json();
    const role = j && j.auth && j.auth.accessToken && j.auth.accessToken.role;
    return { ok: true, user: String(j.name || j.fullname || ''), access: role === 'fineGrained' ? 'fine-grained' : role ? String(role) : '' };
  } catch { return { ok: null, reason: 'Hugging Face could not be reached, so the token could not be checked.' }; }
}

async function verifyGithub(token) {
  try {
    const r = await fetch('https://api.github.com/user', { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'switchboard-local' }, signal: AbortSignal.timeout(10000) });
    if (r.status === 401) return { ok: false, reason: 'GitHub did not accept this token. Check that all of it was copied, and that it has not been deleted or expired.' };
    if (!r.ok) return { ok: null, reason: `GitHub answered with an error (${r.status}), so the token could not be checked.` };
    const j = await r.json();
    return { ok: true, user: String(j.login || ''), access: token.startsWith('github_pat_') ? 'fine-grained' : 'classic' };
  } catch { return { ok: null, reason: 'GitHub could not be reached, so the token could not be checked.' }; }
}

function view(p, saved, ext) {
  // where the token was made: a classic GitHub token is listed on a different page from a fine-grained one
  const manageUrl = p.manageClassic && saved && saved.access === 'classic' ? p.manageClassic : p.manageUrl;
  const base = { id: p.id, name: p.name, tint: p.tint, about: p.about, tokenUrl: p.tokenUrl, manageUrl, tokenHint: p.tokenHint, vars: p.vars, custom: !!p.custom, canCheck: CHECKS.has(p.id) };
  if (saved) return { ...base, state: 'saved', ending: tail(saved.token), user: saved.user || '', access: saved.access || '', checked: saved.checked ?? null, note: saved.note || '', savedAt: saved.savedAt };
  if (ext) return { ...base, state: 'found', ending: tail(ext.token), source: ext.source };
  return { ...base, state: 'none' };
}
function list() {
  const all = read();
  const out = PROVIDERS.map(p => view(p, all[p.id], all[p.id] ? null : found(p.id)));
  for (const [id, a] of Object.entries(all)) if (id.startsWith('env:')) out.push(view({ id, name: id.slice(4), vars: [id.slice(4)], custom: true }, a));
  const g = grants();
  for (const x of out) x.engines = g[x.id] || [];
  return { accounts: out, file: FILE };
}

async function save(id, token) {
  token = clean(token);
  if (!token) throw new Error('Paste the token first.');
  if (/\s/.test(token)) throw new Error('A token has no spaces or line breaks in it. Copy it again.');
  let name = null;
  if (!PROVIDERS.some(p => p.id === id)) {
    name = String(id || '').replace(/^env:/, '').trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('The name can use letters, digits and underscores only, for example MY_API_KEY.');
    if (BLOCKED.test(name)) throw new Error(`"${name}" is a system setting, not a sign-in, so it cannot be set here.`);
    if (PROVIDERS.some(p => p.vars.includes(name.toUpperCase()))) throw new Error(`${name} belongs to an account above. Sign in there.`);
    id = `env:${name}`;
  }
  const v = await verify(id, token);
  if (v.ok === false) throw new Error(v.reason);
  read()[id] = { token, user: v.user || '', access: v.access || '', checked: v.ok === true ? Date.now() : null, note: v.ok === null ? v.reason || '' : '', savedAt: Date.now() };
  write();
  return list();
}
async function check(id) {
  const all = read(); const a = all[id]; const ext = a ? null : found(id);
  const token = a ? a.token : ext && ext.token;
  if (!token) throw new Error('There is no token to check.');
  const v = await verify(id, token);
  if (a) { if (v.ok === true) Object.assign(a, { user: v.user, access: v.access, checked: Date.now(), note: '' }); else a.note = v.reason || ''; if (v.ok === false) a.checked = null; write(); }
  return { ...list(), result: v };
}
function remove(id) { const all = read(); if (all[id]) { delete all[id]; if (all._grants) delete all._grants[id]; write(); } return list(); }

// Which engines may use which sign-in. Nothing is allowed until the user says so on the Accounts page: a token goes only
// to the engines named for it. Kept in accounts.json under "_grants": { <account id>: [engine ids] }.
function grants() { const g = read()._grants; return g && typeof g === 'object' && !Array.isArray(g) ? g : {}; }
function setGrant(id, engineIds) {
  const all = read();
  const ok = id && (PROVIDERS.some(p => p.id === id) || (String(id).startsWith('env:') && all[id]));
  if (!ok) throw new Error('Unknown account.');
  const g = { ...grants() };
  g[id] = [...new Set((Array.isArray(engineIds) ? engineIds : []).map(String).filter(x => /^[a-z0-9][a-z0-9-]{0,40}$/.test(x)))];
  all._grants = g; write();
  return g[id];
}
const allowed = (id, engineId) => (grants()[id] || []).includes(engineId);

// The variables an engine is started with: only the sign-ins this engine is allowed. A sign-in found on this computer
// (the Hugging Face command-line login) is passed on too when allowed, so an engine that keeps its own home (inside
// WSL, inside a container) sees the same account.
function env(engineId) {
  const all = read(); const out = {};
  for (const p of PROVIDERS) { if (!allowed(p.id, engineId)) continue; const t = all[p.id] ? all[p.id].token : (found(p.id) || {}).token; if (t) for (const v of p.vars) out[v] = t; }
  for (const [id, a] of Object.entries(all)) if (id.startsWith('env:') && a && a.token && allowed(id, engineId)) out[id.slice(4)] = a.token;
  return out;
}

// Switchboard's own use of a sign-in (fetching a gated model for the library): always allowed, it is the user's own app
function ownToken(id) { const all = read(); return all[id] ? all[id].token : (found(id) || {}).token || null; }

// Switchboard's own GitHub lookups (engine releases, updates, the converter): the GitHub sign-in, sent to GitHub's API
// only. A token never goes to another host, nor to github.com pages or downloads.
function githubAuth(url) {
  let host = ''; try { host = new URL(url).host; } catch { return {}; }
  const t = host === 'api.github.com' ? ownToken('github') : null;
  return t ? { authorization: `Bearer ${t}` } : {};
}

module.exports = { list, save, check, remove, env, grants, setGrant, ownToken, githubAuth, FILE };
