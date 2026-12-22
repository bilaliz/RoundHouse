// Running a function a model wrote against an item's tests (HumanEval / MBPP style). Only when the user turns it on
// for a run. Each answer runs in its own Node process started with the permission model (--permission): it cannot
// read or write files, start programs or load add-ons. It gets an empty environment, a scratch folder, 128 MB of
// memory and 10 seconds; then it is stopped.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The code in the answer: the last fenced block that defines the function asked for (an example of its use may come
// before or after it, and a model that corrects itself does so further down), else the first block, else all of it. A
// block left open runs to the end. The function runs as a plain script, so "export" is taken off.
function codeOf(answer, name) {
  const t = String(answer || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '');
  const blocks = [...t.matchAll(/```[^\n`]*\n([\s\S]*?)(?:```|$)/g)].map(m => m[1]);
  const defines = name ? new RegExp(`\\bfunction\\s*\\*?\\s*${name}\\b|\\b${name}\\s*=(?![=>])`) : null;
  const code = (defines && blocks.filter(b => defines.test(b)).pop()) || (blocks.length ? blocks[0] : t);
  return code.replace(/^[ \t]*export\s+(?:default\s+)?(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm, '').replace(/^[ \t]*export\s+(?:default\s+[\w$]+|\{[^}]*\})[ \t]*;?[ \t]*$/gm, '').trim();
}

// The program the child runs: it reads { code, name, tests } on stdin and prints one JSON line.
const HARNESS = `
let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  const { code, name, tests } = JSON.parse(input);
  const canon = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, key) => (o[key] = x[key], o), {}) : x));
  const out = { passed: 0, total: tests.length / 2, fails: [] };
  let fn;
  // what the code prints is dropped: this program's own output is the result
  const quiet = new Proxy({}, { get: () => () => {} });
  try { fn = new Function('console', code + '\\n;return typeof ' + name + ' === "function" ? ' + name + ' : undefined;')(quiet); }
  catch (e) { out.error = 'The code did not load: ' + String(e && e.message || e).slice(0, 200); }
  if (!out.error && typeof fn !== 'function') out.error = 'There is no function named ' + name + '.';
  if (!out.error) for (let i = 0; i < tests.length; i += 2) {
    try { const got = fn(...JSON.parse(JSON.stringify(tests[i]))); if (canon(got) === canon(tests[i + 1])) out.passed++; else out.fails.push(name + '(' + JSON.stringify(tests[i]).slice(1, -1) + ') gave ' + String(canon(got)).slice(0, 80)); }
    catch (e) { out.fails.push(name + '(' + JSON.stringify(tests[i]).slice(1, -1) + ') threw ' + String(e && e.message || e).slice(0, 80)); }
  }
  process.stdout.write(JSON.stringify(out));
});`;

function runCode(answer, check, { timeoutMs = 10000 } = {}) {
  const code = codeOf(answer, check.name);
  if (!code) return Promise.resolve({ pass: false, score: 0, got: '', why: 'No code in the answer' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-eval-'));
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--permission', '--max-old-space-size=128', '-e', HARNESS], { cwd: dir, env: {}, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', killed = false;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', d => { if (out.length < 200000) out += d; });
    child.stderr.on('data', d => { if (err.length < 4000) err += d; });
    child.on('error', e => { err += e.message; });
    child.on('close', () => {
      clearTimeout(timer); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left for the system */ }
      if (killed) return resolve({ pass: false, score: 0, got: code.slice(0, 200), why: `Did not finish within ${timeoutMs / 1000} seconds` });
      let r; try { r = JSON.parse(out); } catch { return resolve({ pass: false, score: 0, got: code.slice(0, 200), why: (err.split(/\r?\n/).find(l => /Error/.test(l)) || 'The code stopped with an error').slice(0, 200) }); }
      if (r.error) return resolve({ pass: false, score: 0, got: code.slice(0, 200), why: r.error });
      const pass = r.passed === r.total;
      resolve({ pass, score: r.total ? r.passed / r.total : 0, got: code.slice(0, 300), why: pass ? '' : `${r.passed} of ${r.total} tests passed. ${r.fails.slice(0, 2).join('; ')}` });
    });
    child.stdin.on('error', () => { /* the child ended early */ });
    child.stdin.end(JSON.stringify({ code, name: check.name, tests: check.tests }));
  });
}

module.exports = { runCode, codeOf };
