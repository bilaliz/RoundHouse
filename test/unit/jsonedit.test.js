'use strict';
// One entry added to another program's settings file and taken away again: every other byte stays (lib/jsonedit.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const J = require('../../lib/jsonedit');
const KEYS = ['mcpServers', 'roundhouse'], ENTRY = { command: 'C:\\Program Files\\n\\node.exe', args: ['/a b/é "q"/mcp.js'], env: { X: '1' } };

const FILES = {
  'comments and trailing commas': '// mine\n{\n  /* one */ "a": 1, // first\n  "mcpServers": {\n    // keep\n    "other": { "command": "x", "args": ["a", "b",], }, // why\n  },\n  "b": [1, 2, /* t */ 3],\n}\n// end\n',
  'no trailing comma, a comment after the last': '{\n\t"mcpServers": {\n\t\t"other": {"command": "x"} // note, with a comma\n\t\t/* more */\n\t}\n}',
  'Windows line ends and a mark at the start': '\uFEFF{\r\n    "mcpServers": {\r\n        "other": {}\r\n    }\r\n}\r\n',
  'one line': '{"z":1,"mcpServers":{"other":{"command":"x"}}}',
  'an empty group': '{\n  "mcpServers": {},\n  "x": "// no comment, } \\" {"\n}\n',
  'an empty group over two lines with a comment': '{\n  "mcpServers": {\n    // none yet\n  }\n}\n',
};
for (const [name, text] of Object.entries(FILES)) test(`${name}: added, read, and gone again byte for byte`, () => {
  const now = J.set(text, KEYS, ENTRY); assert.deepEqual(J.get(now, KEYS), ENTRY); assert.notEqual(now, text);
  let at = 0; for (const c of text) { at = now.indexOf(c, at) + 1; assert.ok(at, 'every character of the file is still there, in order'); }
  assert.equal(J.remove(now, KEYS), text); assert.equal(J.remove(text, KEYS), text, 'nothing to take away');
  const again = J.set(now, KEYS, { command: 'y' }); assert.deepEqual(J.get(again, KEYS), { command: 'y' }); assert.equal(J.remove(again, KEYS), text);
  if (text.includes('\r\n')) assert.ok(!/[^\r]\n/.test(now), 'the same line ends');
});

test('groups on the way are made; an empty or missing file becomes a small one', () => {
  assert.deepEqual(JSON.parse(J.set('', KEYS, ENTRY)), { mcpServers: { roundhouse: ENTRY } });
  assert.deepEqual(JSON.parse(J.set('{"a":1}', KEYS, ENTRY)), { a: 1, mcpServers: { roundhouse: ENTRY } });
  assert.deepEqual(J.get(J.set('{}', ['mcp', 'servers', 'roundhouse'], 1), ['mcp', 'servers']), { roundhouse: 1 });
});

test('an entry in the middle goes without touching its neighbours', () => {
  const t = '{\n  "s": {\n    "a": 1,\n    "roundhouse": { "x": [1] }, // ours\n    "c": 3\n  }\n}\n';
  assert.equal(J.remove(t, ['s', 'roundhouse']), '{\n  "s": {\n    "a": 1, // ours\n    "c": 3\n  }\n}\n');
});

test('what cannot be read with certainty is refused, with the line', () => {
  for (const [t, why] of [['{"a":1', /unfinished/], ['{\n"a" 1}', /colon on line 2/], ['{"a":1,"a":2}', /second time/], ['[1]', /group of settings/], ['{"mcpServers":[]}', /mcpServers/], ["{'a':1}", /quotes/], ['{"a":1} x', /after the end/], ['{"a":01}', /JSON/], ['{/* }', /comment/], ['{"a":"x\n"}', /does not end/], ['{,}', /quotes/]]) assert.throws(() => J.set(t, KEYS, ENTRY), e => e instanceof J.Refused && why.test(e.message), t);
  assert.throws(() => J.set('['.repeat(5000), KEYS, 1), /levels/);
});

test('a name such as __proto__ in the file changes nothing else', () => {
  const t = '{"__proto__":{"x":1},"mcpServers":{}}'; const now = J.set(t, KEYS, 1); assert.equal(J.remove(now, KEYS).replace(/\s/g, ''), t); assert.equal({}.x, undefined);
});

test('any settings file comes back as it was', () => {
  let n = 11; const r = k => (n = (n * 48271) % 2147483647) % k; const pick = a => a[r(a.length)];
  const gap = nl => pick(['', ' ', `${nl}  `, `${nl}\t`, ` /* c, } */ `, ` // c "{${nl}  `]);
  const value = (d, nl) => { const k = r(d > 3 ? 4 : 6); if (k < 4) return pick(['1', '-2.5e3', 'true', 'null', '"a\\"} // x"', '"é"']); const o = k === 4, c = r(4); let s = o ? '{' : '['; for (let i = 0; i < c; i++) s += `${gap(nl)}${o ? `"k${i}"${gap(nl)}:${gap(nl)}` : ''}${value(d + 1, nl)}${gap(nl)}${i < c - 1 || r(2) ? ',' : ''}`; return `${s}${gap(nl)}${o ? '}' : ']'}`; };
  for (let i = 0; i < 1500; i++) { const nl = pick(['\n', '\r\n']);
    const t = `${gap(nl)}{${gap(nl)}"p":${value(0, nl)},${gap(nl)}"mcpServers"${gap(nl)}:${gap(nl)}{${gap(nl)}"o":${value(1, nl)}${gap(nl)}${pick([',', ''])}${gap(nl)}}${gap(nl)}${pick([',', ''])}${gap(nl)}}${gap(nl)}`;
    const now = J.set(t, KEYS, ENTRY); assert.deepEqual(J.get(now, KEYS), ENTRY); assert.equal(J.remove(now, KEYS), t, JSON.stringify(t)); }
});

test('a file: a backup beside it, a link stays a link, and a file that cannot be read is left alone', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh json é ')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'new', 'mcp.json'); assert.equal(J.editFile(f, x => J.set(x, KEYS, ENTRY)).made, true); assert.deepEqual(J.get(J.readFile(f), KEYS), ENTRY);
  const text = FILES['comments and trailing commas']; fs.writeFileSync(f, text); const r = J.editFile(f, x => J.set(x, KEYS, ENTRY));
  assert.equal(fs.readFileSync(r.backup, 'utf8'), text); assert.equal(J.editFile(f, x => x).changed, false); J.editFile(f, x => J.remove(x, KEYS)); assert.equal(fs.readFileSync(f, 'utf8'), text);
  fs.writeFileSync(f, '{ broken'); assert.throws(() => J.editFile(f, x => J.set(x, KEYS, ENTRY)), /unfinished|quotes/); assert.equal(fs.readFileSync(f, 'utf8'), '{ broken');
  fs.writeFileSync(f, Buffer.from([0x7b, 0x7d, 0xff])); assert.throws(() => J.editFile(f, x => x), /UTF-8/);
  assert.throws(() => { fs.writeFileSync(f, '{}'); J.editFile(f, x => { fs.writeFileSync(f, '{"by":"another"}'); return J.set(x, KEYS, 1); }); }, /another program/); assert.equal(fs.readFileSync(f, 'utf8'), '{"by":"another"}');
  const link = path.join(dir, 'link.json'); try { fs.symlinkSync(f, link); } catch { return; } J.editFile(link, x => J.set(x, KEYS, 1)); assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.deepEqual(fs.readdirSync(path.dirname(f)).filter(n => /roundhouse-new/.test(n)), []);
});
