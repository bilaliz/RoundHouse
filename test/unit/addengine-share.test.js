'use strict';
// "Save a copy to share" (lib/addengine/share.js): a plug-in made by Add an engine, cleaned of this computer's paths,
// its person's name and any address beyond 127.0.0.1, so it can be sent to the engine's project.
const test = require('node:test');
const assert = require('node:assert');
const { clean } = require('../../lib/addengine/share');

test('paths become search rules, a person\'s name and other computers are left out', () => {
  const home = 'C:\\Users\\name', o = { home, user: 'name', runtime: 'C:\\path\\runtime' };
  const m = clean({
    id: 'fast', name: 'Fast', tagline: 'A fast engine.', formats: ['gguf'],
    executable: { candidates: ['C:\\path\\fast\\fast-server.exe', 'C:\\Users\\name\\tools\\fast\\fast-server.exe', 'C:\\path\\runtime\\fast\\fast-server.exe'] },
    command: ['{exe}', 'C:\\path\\fast\\serve.py', '--model', '{model}', '--port', '{port}'],
    help: [['C:\\path\\fast\\serve.py', '--help']], install: { manual: 'It was added from a program that was already on this computer, so RoundHouse had nothing to install.' },
    verified: { on: '2026-12-21', version: '1.0', what: 'started C:\\Users\\name\\models\\x.gguf on port 7801' },
    presets: { recommended: { why: 'None published.', checked: '2026-12-21' }, best: { offload: 'layers' } },
    notes: 'Added by name from C:\\Users\\name\\tools\\fast.',
  }, { ...o, exe: 'C:\\path\\fast\\fast-server.exe' });
  assert.deepStrictEqual(m.executable.candidates, ['fast-server', '~/tools/fast/fast-server.exe']);
  assert.deepStrictEqual(m.command, ['{exe}', '{exe_dir}/serve.py', '--model', '{model}', '--port', '{port}']);
  assert.deepStrictEqual(m.help, [['{exe_dir}/serve.py', '--help']]);
  assert.strictEqual(m.verified.what, 'started x.gguf on port 7801');
  assert.strictEqual(m.notes, 'Added by you from fast.');
  assert.deepStrictEqual(m.presets, { recommended: { why: 'None published.', checked: '2026-12-21' }, best: { offload: 'layers' } }, 'the ready-made presets go along');
  assert.doesNotMatch(JSON.stringify(m), /Users|C:/);
  const svc = clean({ id: 's', kind: 'service', service: { address: { candidates: ['http://127.0.0.1:8000', 'http://192.168.1.20:8000'] } } }, o);
  assert.deepStrictEqual(svc.service.address.candidates, ['http://127.0.0.1:8000']);
});
