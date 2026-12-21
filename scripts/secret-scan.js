'use strict';
// Scans files for tokens, keys and personal paths before they are committed.
// Usage: node scripts/secret-scan.js [--staged | --dir <folder>]   (exits 1 when something is found)
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const RULES = [
  ['Hugging Face token', /\bhf_[A-Za-z0-9]{30,}\b/],
  ['NVIDIA key', /\bnvapi-[A-Za-z0-9_-]{30,}\b/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['OpenAI-style key', /\bsk-(proj-)?[A-Za-z0-9_-]{32,}\b/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{30,}\b/],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Cloudflare token', /\bCLOUDFLARE_API_TOKEN\s*[=:]\s*['"]?[A-Za-z0-9_-]{30,}/],
  ['Private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Windows user path', /[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}(?!Public\b|<|%|\$|\{|name\b|you\b)[A-Za-z0-9._-]+/],
  // Any other drive path is one person's folder layout, unless it is a system folder, an engine's documented default
  // install folder, or a made-up example name used in the docs and tests.
  ['Windows drive path', /(?<![A-Za-z0-9])[A-Za-z]:(?:\\{1,2}|\/)(?=[A-Za-z0-9._-])(?!(?:Windows|Program Files|ProgramData|Users|ovms|project-maya|yasakani|models|path|maya|old|run|[a-z])(?![A-Za-z0-9._-]))/i],
  ['Linux home path', /\/home\/(?!user\b|you\b|<|\$|\{)[a-z0-9._-]+\//],
];
// every file under a folder (an installer's staging folder), as paths relative to it
const DIR = process.argv.includes('--dir') ? path.resolve(process.argv[process.argv.indexOf('--dir') + 1]) : null;
const walk = (d, rel = '', skip = new Set()) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (skip.has(e.name) ? [] : walk(path.join(d, e.name), `${rel}${e.name}/`, skip)) : [`${rel}${e.name}`]));
function files() {
  if (DIR) return walk(DIR);
  const staged = process.argv.includes('--staged');
  try {
    const out = execFileSync('git', staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACM'] : ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').filter(Boolean);
  } catch {
    // a ZIP download or a git archive export has no repository (or git is not installed): scan the folder itself
    if (staged) { console.log('secret scan: --staged needs a git repository.'); process.exit(1); }
    return walk(ROOT, '', new Set(['data', 'node_modules', '.git', 'dist']));
  }
}
let found = 0;
for (const f of files()) {
  let text; try { text = fs.readFileSync(path.join(DIR || ROOT, f), 'utf8'); } catch { continue; }
  if (text.includes('\u0000')) continue;
  if (f === 'scripts/secret-scan.js') continue;
  text.split('\n').forEach((line, i) => {
    for (const [name, re] of RULES) if (re.test(line)) { found++; console.log(`${f}:${i + 1}  ${name}`); }
  });
}
if (found) { console.log(`\n${found} possible secret(s). Remove them, or move the file under data/.`); process.exit(1); }
console.log('secret scan: clean');
