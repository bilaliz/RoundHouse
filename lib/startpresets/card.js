'use strict';
// The start command a model's own makers give for an engine, read from the model's page (its README) without AI (spec
// section 40.4). The page is untrusted text: nothing of it is run or shown as it is. Only a flag the engine itself lists
// is taken, only with a value of its type and choices, and never one of the kinds no preset may set.
const { forbidden } = require('./field');
const { problem } = require('../startsettings');

const MOST = 512 * 1024, BLOCKS = 200, LINES = 4000, WORDS = 400, FLAGS = 40;
const GENERIC = /^(python[\d.]*|py|node|wsl|docker|podman|uv|uvx|bash|sh|cmd|powershell|npx|server|serve|main|app|run|start)$/i;
// Engines started through another engine's command, told apart only by settings of their own: a command with one of them is
// that engine's and nobody else's, and one without them is not that engine's.
const MARKED = [{ engine: /^ktransformers(-|$)/, flag: /^--kt-/ }];
const another = (m, words) => MARKED.some(x => x.engine.test(m.id || '') !== words.some(w => x.flag.test(w)));
const base = s => String(s).split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();

// How a page may write this engine's start command: its program (with its subcommand), its Python module, its container
// image, and the plug-in's own "cardNames". Each a list of words.
function namesOf(m) {
  const out = []; const add = words => { if (words.length && !out.some(x => x.join(' ') === words.join(' '))) out.push(words); };
  const cmd = (Array.isArray(m.command) ? m.command : []).map(String); const plain = w => /^[A-Za-z][\w-]*$/.test(w);
  const at = cmd.indexOf('{exe}'); const sub = at >= 0 && plain(cmd[at + 1] || '') ? cmd[at + 1] : null;
  for (const c of (m.executable && m.executable.candidates) || []) { const b = base(c); if (b && !GENERIC.test(b) && !/[{}*]/.test(b)) add(sub ? [b, sub] : [b]); }
  cmd.forEach((w, i) => {
    if (cmd[i - 1] === '-m' && /^[\w.]+$/.test(w) && !GENERIC.test(w)) add([w.toLowerCase()]);
    if (/^[\w.-]+(\/[\w.-]+)+(:[\w.-]+)?$/.test(w) && !w.startsWith('/') && !/\.(py|sh|json)$/.test(w)) add([w.replace(/:[\w.-]+$/, '').toLowerCase()]);
  });
  for (const n of ((m.presets && m.presets.cardNames) || []).slice(0, 12)) add(String(n).trim().toLowerCase().split(/\s+/));
  return out;
}

const split = line => [...line.matchAll(/((?:"[^"]*"|'[^']*'|[^\s"'])+)/g)].slice(0, WORDS).map(x => x[1].replace(/"([^"]*)"|'([^']*)'/g, (a, d, s) => d ?? s));
// the commands in a page's code blocks, each as words, with lines that go on ("\") joined
function commands(text) {
  const lines = String(text || '').slice(0, MOST).split(/\r?\n/).slice(0, LINES * 5); const out = []; let fence = null, block = [], blocks = 0;
  const flush = () => {
    let cur = '';
    for (const l of [...block, '']) {
      const more = /[\\^`]\s*$/.test(l) && l.trim(); cur += `${cur ? ' ' : ''}${more ? l.replace(/[\\^`]\s*$/, '') : l}`.trimEnd(); if (more) continue;
      for (const part of cur.split(/\s*(?:&&|;|\|)\s*/)) { const w = split(part.replace(/^\s*(?:[$>]\s+)?/, '').replace(/\s+#.*$/, '')); if (w.length && !/^#/.test(w[0])) out.push(w); }
      cur = '';
    }
    block = [];
  };
  for (const l of lines) {
    const f = /^\s*(`{3,}|~{3,})/.exec(l);
    if (fence) { if (f && f[1][0] === fence) { flush(); fence = null; if (++blocks >= BLOCKS) break; } else if (block.length < LINES) block.push(l); } else if (f) fence = f[1][0];
  }
  return out;
}

// Gives { '--flag': value } from the first start command for this engine on the page, or null. options: the engine's own
// settings; cards: how many graphics cards this computer has (a command for more of them than there are would not start).
function advice(text, { m, options, cards = 0 }) {
  const names = namesOf(m); if (!text || !names.length) return null;
  const find = f => options.find(o => o.flag === f || (o.aliases || []).includes(f));
  for (const w of commands(text)) {
    if (/^(pip3?|git|cd|echo|export|curl|wget|brew|apt|conda|hf|huggingface-cli)$/i.test(w[0])) continue;
    let at = -1;
    for (const n of names) { const i = w.findIndex((x, j) => n.every((part, z) => { const y = w[j + z]; return y !== undefined && (y.toLowerCase() === part || (z === 0 && (base(y) === part || y.toLowerCase().replace(/:[\w.-]+$/, '') === part))); })); if (i >= 0) { at = i + n.length; break; } }
    if (at < 0 || another(m, w)) continue;
    const out = {}; let n = 0;
    for (let i = at; i < w.length && n < FLAGS; i++) {
      const x = w[i]; if (!/^-{1,2}[A-Za-z]/.test(x)) continue;
      const eq = x.indexOf('='); const flag = eq > 0 ? x.slice(0, eq) : x; const o = find(flag) || null;
      const next = eq > 0 ? x.slice(eq + 1) : w[i + 1] !== undefined && !/^-{1,2}[A-Za-z]/.test(w[i + 1]) ? w[i + 1] : null;
      if (!o || o.type === 'unknown' || forbidden(o.flag, o)) continue;
      if (o.type === 'bool') { out[o.flag] = o.negate ? 'on' : true; n++; continue; }
      if (next == null || !next || /[<>{}$]|\.\.\./.test(next) || next.length > 200 || problem(o, next) || forbidden(o.flag, o, { value: next })) continue;
      if ([o.flag, ...(o.aliases || [])].some(f => /^--(tensor-parallel-size|tp-size|tp|data-parallel-size|dp-size|pipeline-parallel-size)$/.test(f)) && +next > Math.max(1, cards)) continue;
      out[o.flag] = next; n++;
    }
    if (n) return out;
  }
  return null;
}
module.exports = { advice, namesOf, commands };
