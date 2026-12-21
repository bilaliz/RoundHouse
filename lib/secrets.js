// Values that look like secrets (a key, token, secret or password given to an engine as an argument or a setting) are
// kept as they were typed (Start again needs them, and the data folder is the owner's own) but never shown in plain
// sight: the run history, the performance pages, the start sheet's command and RoundHouse's own log of a start show
// "(hidden)" in their place. A page asks for the real values on their own, when the person presses Show
// (GET /api/history/run/<id>/secrets); no list ever carries them.
'use strict';

const HIDDEN = '(hidden)';
const SECRET_NAME = /(api[-_]?key|access[-_]?key|private[-_]?key|secret|passw(or)?d|passwd|token|credential|auth)/i;
// a flag whose value is a secret: "--api-key", "--hf-token", "--password"; not "--no-auth", "--max-tokens", "--n-tokens"
const secretFlag = f => /^--?[A-Za-z]/.test(f) && SECRET_NAME.test(f) && !/^--?(no|disable)[-_]/i.test(f) && !/tokens\b|token[-_]?(limit|count|budget)|max[-_]?tokens?/i.test(f);
const isFlag = a => /^--?[A-Za-z]/.test(String(a));

// an argument list ["--api-key", "sk-1", "--x=y"]: the value after (or in) a secret-looking flag is hidden
function maskArgs(list) {
  const a = (list || []).map(String); const out = [];
  for (let i = 0; i < a.length; i++) {
    const m = a[i].match(/^(--?[\w.-]+)=(.*)$/);
    if (m && secretFlag(m[1])) { out.push(`${m[1]}=${HIDDEN}`); continue; }
    out.push(a[i]);
    if (secretFlag(a[i]) && i + 1 < a.length && !isFlag(a[i + 1])) { out.push(HIDDEN); i++; }
  }
  return out;
}
// a line of text: "--api-key sk-1", "--hf-token=hf_x", "api_key='sk-1'", "HF_TOKEN=hf_x", "password: x"
function maskText(t) {
  return String(t)
    .replace(/(^|\s)(--?[\w.-]+)(=|\s+)("[^"]*"|'[^']*'|[^\s"']+)/g, (all, sp, flag, sep, v) => (secretFlag(flag) && !isFlag(v) ? `${sp}${flag}${sep}${HIDDEN}` : all))
    .replace(/\b([\w-]*(?:api[-_]?key|access[-_]?key|secret|passw(?:or)?d|[-_]token|_auth))(['"]?\s*[:=]\s*)(['"]?)([^\s'",}]+)/gi, (all, name, sep, q) => `${name}${sep}${q}${HIDDEN}`);
}
// settings { "--api-key": "x" }: the values of secret-looking names hidden
const maskValues = values => Object.fromEntries(Object.entries(values || {}).map(([k, v]) => [k, secretFlag(k) && v !== true && v !== '' && v != null ? HIDDEN : v]));

// A run record (or its summary) as a page may see it: settings, values, extra arguments and command masked, and
// "secret": true when anything was. Fields a record does not have are left out as they were.
function maskRun(r) {
  if (!r || typeof r !== 'object') return r;
  const out = { ...r }; let hid = false;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (Array.isArray(r.settings)) { out.settings = maskArgs(r.settings); hid = hid || !same(out.settings, r.settings); }
  if (Array.isArray(r.command)) { out.command = maskArgs(r.command); hid = hid || !same(out.command, r.command); }
  if (r.values && typeof r.values === 'object') { out.values = maskValues(r.values); hid = hid || !same(out.values, r.values); }
  if (typeof r.extra === 'string' && r.extra) { out.extra = maskText(r.extra); hid = hid || out.extra !== r.extra; }
  out.secret = hid;
  return out;
}
// the real values of a run, for Show and for Start again
const secretsOf = r => ({ values: r.values || {}, extra: r.extra || '', command: r.command || null, settings: r.settings || null });

module.exports = { HIDDEN, secretFlag, maskArgs, maskText, maskValues, maskRun, secretsOf };
