'use strict';
// lib/secrets.js: what looks like a key, token, secret or password, and how it is masked.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../../lib/secrets');

test('the value after a secret-looking flag is masked, in every way it is written; other flags are left alone', () => {
  assert.deepStrictEqual(S.maskArgs(['server', '--api-key', 'sk-test', '--hf-token=hf_x', '--password', 'p', '--max-tokens', '512', '--no-auth', '--port', '8080', '--auth-token', '--next']),
    ['server', '--api-key', '(hidden)', '--hf-token=(hidden)', '--password', '(hidden)', '--max-tokens', '512', '--no-auth', '--port', '8080', '--auth-token', '--next']);
  assert.strictEqual(S.maskText('--api-key sk-test --hf-token=hf_x -c 4096'), '--api-key (hidden) --hf-token=(hidden) -c 4096');
  assert.strictEqual(S.maskText('--api-key "sk test"'), '--api-key (hidden)');
  assert.strictEqual(S.maskText("non-default args: {'api_key': 'sk-1', 'port': 8000} HF_TOKEN=hf_2 password: x1"), "non-default args: {'api_key': '(hidden)', 'port': 8000} HF_TOKEN=(hidden) password: (hidden)");
  assert.strictEqual(S.maskText('print_info: EOS token = 2; n_tokens = 512'), 'print_info: EOS token = 2; n_tokens = 512');
  assert.deepStrictEqual(S.maskValues({ '--api-key': 'sk', '--hf-token': 'hf', '-c': '4096', '--secret-file': true }), { '--api-key': '(hidden)', '--hf-token': '(hidden)', '-c': '4096', '--secret-file': true });
});

test('a run as a page sees it: masked, with "secret" saying so, and the real values apart', () => {
  const r = { id: 'r', settings: ['--api-key', 'sk'], command: ['x', '--api-key', 'sk'], values: { '--api-key': 'sk' }, extra: '--hf-token=hf', tps: 5 };
  const m = S.maskRun(r);
  assert.strictEqual(m.secret, true); assert.ok(!/\bsk\b|=hf\b/.test(JSON.stringify(m))); assert.strictEqual(m.tps, 5);
  assert.deepStrictEqual(S.secretsOf(r), { values: r.values, extra: r.extra, command: r.command, settings: r.settings });
  assert.strictEqual(S.maskRun({ id: 'p', settings: ['-c', '4096'] }).secret, false);
  assert.ok(!('command' in S.maskRun({ id: 's', settings: [] })), 'fields a summary does not have stay out');
});
