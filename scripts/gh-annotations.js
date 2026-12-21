'use strict';
// A test reporter for CI (node --test --test-reporter=./scripts/gh-annotations.js): each failing test becomes a GitHub
// Actions "::error file=…,line=…,title=…::message" line. GitHub shows those on the run's summary page to anyone, signed
// in or not, where the step's log shows anonymous viewers only "exit code 1". The spec reporter still writes the log.
const path = require('path'), util = require('util');

const MAX = 3000;                                            // characters of one message: enough for a diff's head
const LINES = 12;                                            // lines of the error's message
const SIDE = 4;                                              // lines each of actual and expected
const WIDE = 300;                                            // characters of one line

// The workflow-command rules: in the message, % and line breaks are escaped; in a property, also : and ,.
const escapeData = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = s => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const head = (s, n) => { const l = String(s).split(/\r?\n/); return l.slice(0, n).map(x => cut(x, WIDE)).join('\n') + (l.length > n ? '\n…' : ''); };
const shown = v => (typeof v === 'string' ? JSON.stringify(v) : util.inspect(v, { depth: 3, breakLength: 100, maxArrayLength: 20, maxStringLength: 400 }));
// the file as the repository names it, with forward slashes, so GitHub can point at the line
const repoFile = f => { const s = String(f || '').replace(/^file:\/\//, ''); const r = path.relative(process.cwd(), s); return (r && !r.startsWith('..') && !path.isAbsolute(r) ? r : s).split(path.sep).join('/'); };

// One "::error" line for a test:fail event, or null for a test that failed only because a subtest did (that one has its
// own line).
function annotate(data) {
  const err = data && data.details && data.details.error;
  if (!err || err.failureType === 'subtestsFailed') return null;
  const e = err.code === 'ERR_TEST_FAILURE' && err.cause ? err.cause : err;
  const file = data.file || '';
  // the line of the failing assertion, when the stack shows it in the test's own file; else the test's own line
  let line = data.line;
  const at = String((e && e.stack) || '').split('\n').find(l => file && l.includes(`${file}:`));
  const m = at && new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+)`).exec(at); if (m) line = +m[1];
  let msg = head(e && e.message != null ? e.message : String(e), LINES);
  if (e && typeof e === 'object' && ('actual' in e || 'expected' in e) && e.operator !== 'fail') {
    msg += `\nactual: ${head(shown(e.actual), SIDE)}\nexpected: ${head(shown(e.expected), SIDE)}`;
  }
  const props = [file && `file=${escapeProperty(repoFile(file))}`, line && `line=${line}`, data.column && line === data.line && `col=${data.column}`,
    `title=${escapeProperty(cut(`${data.name || 'a test'} failed`, 200))}`].filter(Boolean);
  return `::error ${props.join(',')}::${escapeData(cut(msg, MAX))}\n`;
}

async function* reporter(source) {
  for await (const ev of source) if (ev && ev.type === 'test:fail') { const s = annotate(ev.data); if (s) yield s; }
}
module.exports = reporter;
Object.assign(module.exports, { annotate, escapeData, escapeProperty, MAX });
