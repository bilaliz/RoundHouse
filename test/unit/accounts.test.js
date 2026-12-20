'use strict';
require('../setup');
const test = require('node:test');
const assert = require('node:assert');

// a GitHub sign-in found in the environment, the way the gh tool or a CI runner sets one
process.env.GH_TOKEN = 'github_pat_TESTONLY_0123456789abcdef';
delete process.env.GITHUB_TOKEN;
const accounts = require('../../lib/accounts');

test('GitHub is offered as a sign-in that can be checked', () => {
  const g = accounts.list().accounts.find(a => a.id === 'github');
  assert.ok(g, 'GitHub is listed');
  assert.strictEqual(g.canCheck, true);
  assert.deepStrictEqual(g.vars, ['GITHUB_TOKEN', 'GH_TOKEN']);
  assert.strictEqual(g.state, 'found', 'a GH_TOKEN already set is picked up');
});

test('Switchboard sends its GitHub sign-in to GitHub\'s API only', () => {
  assert.match(accounts.githubAuth('https://api.github.com/repos/ggml-org/llama.cpp/releases').authorization, /^Bearer github_pat_/);
  for (const url of ['https://github.com/ggml-org/llama.cpp', 'https://raw.githubusercontent.com/ggml-org/llama.cpp/master/x.py',
    'https://objects.githubusercontent.com/release.zip', 'https://api.github.com.evil.example/user', 'https://huggingface.co/api/whoami-v2', 'not a url'])
    assert.deepStrictEqual(accounts.githubAuth(url), {}, url);
});

test('an engine gets the GitHub sign-in only when it is allowed', () => {
  assert.deepStrictEqual(accounts.env('fake-engine'), {}, 'nothing until allowed');
  accounts.setGrant('github', ['fake-engine']);
  const env = accounts.env('fake-engine');
  assert.strictEqual(env.GITHUB_TOKEN, process.env.GH_TOKEN);
  assert.strictEqual(env.GH_TOKEN, process.env.GH_TOKEN);
  assert.deepStrictEqual(accounts.env('other-engine'), {});
  accounts.setGrant('github', []);
});

test('a key named like the GitHub variables belongs to the GitHub account', async () => {
  await assert.rejects(accounts.save('env:GITHUB_TOKEN', 'abc123'), /belongs to an account above/);
});
