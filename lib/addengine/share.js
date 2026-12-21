// "Save a copy to share": a plug-in made here, cleaned of anything about this computer and its person, so it can be sent
// to the engine's project. Absolute paths become search rules ("llama-server" on the PATH, a path under {home} or
// {exe_dir}) or are left out; an address that is not 127.0.0.1 is left out; nothing names a user. The person's own
// file is never changed.
'use strict';
const path = require('path');

const ABS = /^([A-Za-z]:[\\/]|\\\\|\/)/;
const slash = p => String(p).replace(/\\/g, '/');
function under(p, dir) { if (!dir) return null; const a = slash(p).toLowerCase(), b = slash(dir).replace(/\/+$/, '').toLowerCase(); return a.startsWith(`${b}/`) ? slash(p).slice(b.length + 1) : null; }

// o: { home, user, exe (the program the person chose), runtime (RoundHouse's own install folder) }
function clean(plugin, o = {}) {
  const m = JSON.parse(JSON.stringify(plugin));
  delete m.fileName; delete m.source; delete m.broken;
  const exe = o.exe || (m.executable && m.executable.candidates && m.executable.candidates[0]) || null;
  const exeDir = exe && ABS.test(exe) ? path.posix.dirname(slash(exe)) : null;
  const word = s => {
    if (typeof s !== 'string' || !ABS.test(s)) return s;
    const inExe = under(s, exeDir); if (inExe) return `{exe_dir}/${inExe}`;
    const inHome = under(s, o.home); if (inHome) return `{home}/${inHome}`;
    return slash(s).split('/').pop();
  };
  const fix = v => (Array.isArray(v) ? v.map(fix) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)])) : word(v));
  // the program: found by its name on the PATH (or in the install folder, which the install itself sets)
  if (m.executable && Array.isArray(m.executable.candidates)) {
    m.executable.candidates = [...new Set(m.executable.candidates.map(c => {
      if (!ABS.test(c)) return c;
      if (o.runtime && under(c, o.runtime)) return null;
      const h = under(c, o.home); return h ? `~/${h}` : slash(c).split('/').pop().replace(/\.exe$/i, '');
    }).filter(Boolean))];
  }
  for (const k of ['command', 'help', 'version', 'detect', 'stop', 'requires', 'logFiles', 'cwd', 'env']) if (m[k] != null) m[k] = fix(m[k]);
  // an address on another computer is the person's own network: left out
  if (m.service && m.service.address && Array.isArray(m.service.address.candidates)) m.service.address.candidates = m.service.address.candidates.filter(u => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(u));
  // free text: paths and the user's name out
  const who = o.user && o.user.length > 1 ? new RegExp(`\\b${o.user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g') : null;
  const text = s => { const t = String(s).replace(/[A-Za-z]:\\[^\s"']+|\/(home|Users)\/[^\s"']+/g, p => slash(p).split('/').pop()); return who ? t.replace(who, 'you') : t; };
  for (const k of ['notes', 'tagline', 'name']) if (typeof m[k] === 'string') m[k] = text(m[k]);
  if (m.verified && typeof m.verified === 'object') m.verified = { ...m.verified, what: text(m.verified.what) };
  // what is left must not name this computer's home folder
  const left = JSON.stringify(m).toLowerCase();
  if (o.home && (left.includes(slash(o.home).toLowerCase()) || left.includes(String(o.home).replace(/\\/g, '\\\\').toLowerCase()))) throw new Error('The copy would still hold a path of this computer, so it was not made.');
  return m;
}

module.exports = { clean };
