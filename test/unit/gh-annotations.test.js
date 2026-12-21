'use strict';
// scripts/gh-annotations.js: the CI reporter that turns each failing test into a GitHub "::error" line, fed made-up
// test:fail events shaped as node:test sends them.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const reporter = require('../../scripts/gh-annotations');

const FILE = path.join(process.cwd(), 'test', 'unit', 'made-up.test.js');
// an AssertionError as a failing assertion throws it, with its stack pointing at line 42 of FILE
function failed(f) { try { f(); } catch (e) { e.stack = `${e.message}\n    at TestContext.<anonymous> (${FILE}:42:12)\n    at Test.runInAsyncScope (node:async_hooks:214:14)`; return e; } throw new Error('did not fail'); }
const event = (name, cause, extra = {}) => ({ type: 'test:fail', data: { name, nesting: 0, testNumber: 1, file: FILE, line: 7, column: 1, ...extra,
  details: { duration_ms: 1, error: Object.assign(new Error('test failed'), { code: 'ERR_TEST_FAILURE', failureType: 'testCodeFailure', cause }) } } });
async function run(events) { const out = []; for await (const s of reporter((async function* () { yield* events; })())) out.push(s); return out; }
const parse = line => { const m = /^::error (.*?)::(.*)\n$/s.exec(line); assert.ok(m, line); return { props: Object.fromEntries(m[1].split(',').map(p => p.split(/=(.*)/s).slice(0, 2))), msg: m[2] }; };

test('a failing assertion becomes one ::error line at the assertion, with the test\'s name and the first lines of actual and expected', async () => {
  const e = failed(() => assert.deepStrictEqual(['C:\\maya\\maya-a.json sets an API key.'], ['maya-a.json sets an API key.']));
  const out = await run([{ type: 'test:pass', data: { name: 'fine' } }, event('a settings file\'s warnings, by its own keys', e)]);
  assert.strictEqual(out.length, 1);
  assert.ok(!/\n./.test(out[0]), 'one line');
  const { props, msg } = parse(out[0]);
  assert.deepStrictEqual(props, { file: 'test/unit/made-up.test.js', line: '42', title: 'a settings file\'s warnings%2C by its own keys failed' });
  const text = decodeURIComponent(msg);
  assert.match(text, /^Expected values to be strictly deep-equal:/);
  assert.match(text, /\nactual: \[ 'C:\\\\maya\\\\maya-a\.json sets an API key\.' \]\nexpected: \[ 'maya-a\.json sets an API key\.' \]$/);
});

test('the workflow-command escapes: %, CR and LF in the message; also : and , in a property', () => {
  assert.strictEqual(reporter.escapeData('100% a\r\nb: c, d'), '100%25 a%0D%0Ab: c, d');
  assert.strictEqual(reporter.escapeProperty('100% a\r\nb: c, d'), '100%25 a%0D%0Ab%3A c%2C d');
  const { props, msg } = parse(reporter.annotate(event('x: 50%, then y', new Error('line one\nline two: 5%')).data));
  assert.strictEqual(props.title, 'x%3A 50%25%2C then y failed');
  assert.strictEqual(msg, 'line one%0Aline two: 5%25', 'no actual or expected for a plain error');
  assert.strictEqual(props.line, '7', 'no stack in the test\'s file: the test\'s own line'); assert.strictEqual(props.col, '1');
});

test('a long message is cut, a long value shows its first lines, and a test failing only by its subtests says nothing', async () => {
  const big = Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(500)}`).join('\n');
  const one = reporter.annotate(event('big', failed(() => assert.strictEqual(big, 'short'))).data);
  const text = decodeURIComponent(parse(one).msg);
  assert.ok(text.length <= reporter.MAX, `${text.length} characters`);
  assert.ok(text.split('\n').every(l => l.length <= 300), 'every line cut');
  const deep = reporter.annotate(event('deep', failed(() => assert.deepStrictEqual(Array.from({ length: 50 }, (_, i) => ({ i })), []))).data);
  assert.match(decodeURIComponent(parse(deep).msg), /\nactual: \[\n.*\n.*\n.*\n…\nexpected: \[\]$/);
  const parent = { ...event('parent', null).data, details: { error: Object.assign(new Error('1 subtest failed'), { code: 'ERR_TEST_FAILURE', failureType: 'subtestsFailed' }) } };
  assert.deepStrictEqual(await run([{ type: 'test:fail', data: parent }]), []);
  assert.strictEqual(reporter.annotate({ name: 'no details' }), null);
});

test('a file that fails to load names the file, relative to the repository, with forward slashes', () => {
  const { props } = parse(reporter.annotate({ name: FILE, file: FILE, line: 1, column: 1, details: { error: Object.assign(new Error('test failed'), { code: 'ERR_TEST_FAILURE', failureType: 'testCodeFailure', cause: 'test failed' }) } }));
  assert.strictEqual(props.file, 'test/unit/made-up.test.js'); assert.strictEqual(props.line, '1');
});
