'use strict';
// The person's own ComfyUI: found where Comfy Desktop, comfy-cli or a folder has it, started with its own Python and options,
// and stopped only when RoundHouse started it (lib/comfy/installed.js, engine spec section 30).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');
const I = require('../../lib/comfy/installed');
const WIN = process.platform === 'win32', PY = WIN ? ['Scripts', 'python.exe'] : ['bin', 'python'];

const MAIN = `import sys, json, http.server
a = sys.argv[1:]
if '--again' in a:      # as ComfyUI-Manager does: another process goes on in its place
    import os, subprocess; again = [sys.executable, sys.argv[0]] + [x for x in a if x != '--again']
    if os.name != 'nt': os.execv(sys.executable, again)
    subprocess.Popen(again); sys.exit(0)
if '--break' in a: print('Error: a node is missing'); sys.exit(3)
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        b = json.dumps({'system': {'comfyui_version': '0.48.2', 'argv': a}} if self.path.startswith('/system_stats') else {}).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *x): pass
http.server.ThreadingHTTPServer((a[a.index('--listen') + 1], int(a[a.index('--port') + 1])), H).serve_forever()
`;
function code(dir) { fs.mkdirSync(path.join(dir, 'comfy'), { recursive: true }); fs.writeFileSync(path.join(dir, 'main.py'), MAIN); fs.writeFileSync(path.join(dir, 'nodes.py'), ''); fs.writeFileSync(path.join(dir, 'comfyui_version.py'), '__version__ = "0.48.2"\n'); return dir; }
const pretend = file => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ''); };
function desktop(root, args = '--enable-manager --port 9999 --listen 0.0.0.0') {
  const at = path.join(root, 'apps', 'Comfy UI'), cfg = path.join(root, 'config', 'Comfy Desktop'); code(path.join(at, 'ComfyUI')); fs.mkdirSync(path.join(cfg, 'instance-model-paths'), { recursive: true }); fs.mkdirSync(path.join(root, 'out'));
  fs.writeFileSync(path.join(cfg, 'installations.json'), JSON.stringify([{ id: 'cloud', name: 'Cloud', status: 'installed', remoteUrl: 'https://example.com' }, { id: 'inst-1', name: 'Comfy UI', installPath: at, status: 'installed', launchArgs: args }]));
  fs.writeFileSync(path.join(cfg, 'instance-model-paths', 'inst-1.yaml'), ''); fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ outputDir: path.join(root, 'out'), inputDir: path.join(root, 'gone') })); return path.join(at, 'ComfyUI');
}

test('where a ComfyUI is found, and how it would be started', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-comfy-')), was = process.env.ROUNDHOUSE_COMFY_FIND; process.env.ROUNDHOUSE_COMFY_FIND = root;
  t.after(() => { if (was == null) delete process.env.ROUNDHOUSE_COMFY_FIND; else process.env.ROUNDHOUSE_COMFY_FIND = was; I._forget(); fs.rmSync(root, { recursive: true, force: true }); });
  assert.deepEqual(I.find({ fresh: true }), []);
  const mine = desktop(root); pretend(path.join(mine, '.venv', ...PY));
  const [d] = I.find({ fresh: true }); assert.deepEqual([d.from, d.name, d.dir, d.version], ['Comfy Desktop', 'Comfy UI', mine, '0.48.2']);
  assert.deepEqual(d.args, ['--enable-manager', '--extra-model-paths-config', path.join(root, 'config', 'Comfy Desktop', 'instance-model-paths', 'inst-1.yaml'), '--output-directory', path.join(root, 'out')], 'its own options, never its address, and only folders that are there');
  assert.deepEqual(I.commandOf(d, 8188).args.slice(0, 7), ['-s', path.join(mine, 'main.py'), '--listen', '127.0.0.1', '--port', '8188', '--disable-auto-launch']);
  // portable, from Git without an environment, and RoundHouse's own copy, which is another engine
  const portable = code(path.join(root, 'home', 'ComfyUI_windows_portable', 'ComfyUI')); pretend(path.join(root, 'home', 'ComfyUI_windows_portable', 'python_embeded', 'python.exe'));
  const bare = code(path.join(root, 'home', 'my-comfy')); code(path.join(root, 'home', 'comfyui-own', 'ComfyUI'));
  let l = I.find({ fresh: true }); assert.deepEqual(l.map(c => c.dir), [mine, portable, bare]); assert.match(l[2].why, /No Python environment/); assert.equal(l[1].name, 'ComfyUI_windows_portable');
  // comfy-cli names the same one: listed once; the person's own choice comes first
  fs.mkdirSync(path.join(root, 'cli')); fs.writeFileSync(path.join(root, 'cli', 'config.ini'), `[DEFAULT]\ndefault_workspace = ${mine}\n`); assert.equal(I.find({ fresh: true }).length, 3);
  l = I.find({ fresh: true, chosen: path.dirname(portable) }); assert.equal(l[0].dir, portable); assert.equal(I.find({ fresh: true, chosen: mine })[0].from, 'Comfy Desktop', 'with the options the app keeps');
});

const python = (() => { for (const p of ['python3', 'python']) { try { if (/^Python 3/.test(execFileSync(p, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }))) return p; } catch { /* the next one */ } } return null; })();
test('Start brings it up, and Stop ends it', { timeout: 120000, skip: python ? false : 'no Python here' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-comfy-')); t.after(() => { for (let k = 0; k < 20; k++) try { fs.rmSync(root, { recursive: true, force: true }); break; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); } });
  const at = desktop(root); execFileSync(python, ['-m', 'venv', '--without-pip', path.join(at, '.venv')], { timeout: 60000 });
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const hub = await startHub({ engines: ['comfyui'], config: { engines: { comfyui: { address: url } } }, env: { ROUNDHOUSE_COMFY_FIND: root } }); t.after(() => hub.stop());
  const own = async () => (await hub.api('status')).features.comfyui.own;
  let o = await own(); assert.deepEqual([o.step, o.can, o.mine, o.from], ['idle', true, false, 'Comfy Desktop']);
  await hub.api('comfyui/start', { method: 'POST', body: {} }); await waitFor(async () => (o = await own()).step !== 'starting', 60000, 'ComfyUI'); assert.deepEqual([o.step, o.error, o.mine], ['running', null, true]);
  const s = (await (await fetch(`${url}/system_stats`)).json()).system.argv; assert.ok(s.includes('--enable-manager') && !s.includes('9999') && !s.includes('0.0.0.0'), s.join(' '));
  assert.equal((await hub.api('comfyui/start', { method: 'POST', body: {} })).up, true, 'a second press finds it running');
  // RoundHouse restarts: it is still known as the one it started
  await hub.kill(); await hub.restart(); assert.equal((await own()).mine, true); assert.equal((await hub.api('comfyui/stop', { method: 'POST', body: {} })).stopped, true);
  await assert.rejects(fetch(`${url}/system_stats`)); assert.equal((await hub.api('comfyui/stop', { method: 'POST', body: {} })).stopped, false, 'nothing of its own is left to stop');
  // one that restarts itself while it starts is followed, and can still be stopped
  const list = path.join(root, 'config', 'Comfy Desktop', 'installations.json'), j = JSON.parse(fs.readFileSync(list, 'utf8')), launch = v => { j[1].launchArgs = v; fs.writeFileSync(list, JSON.stringify(j)); };
  launch('--again'); await hub.api('comfyui/start', { method: 'POST', body: {} }); await waitFor(async () => (o = await own()).step !== 'starting', 60000, 'the second process'); assert.deepEqual([o.step, o.error, o.mine], ['running', null, true]);
  assert.equal((await hub.api('comfyui/stop', { method: 'POST', body: {} })).stopped, true); await assert.rejects(fetch(`${url}/system_stats`));
  // another program has the port; and one that ends at once says why
  const other = require('net').createServer(s => s.destroy()).listen(port, '127.0.0.1'); await new Promise(r => other.once('listening', r));
  await assert.rejects(hub.api('comfyui/start', { method: 'POST', body: {} }), /Another program uses port/); await new Promise(r => other.close(r));
  launch('--break');
  await hub.api('comfyui/start', { method: 'POST', body: {} }); await waitFor(async () => (o = await own()).step === 'failed', 30000, 'the reason'); assert.match(o.error, /ended while it was starting.*a node is missing/);
});
