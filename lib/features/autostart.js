// Start with Windows (or Linux, or macOS): a shortcut in the Startup folder (an autostart entry on Linux, a launch agent
// on macOS), a list of models to
// start once RoundHouse is up, and an icon in the notification area with the running models, Stop all and Quit.
// The Startup folder comes from config.autostart.startupDir when set, so a test never touches the real one.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const mac = require('../mac');

const LNK = 'RoundHouse.lnk';
const DESKTOP = 'roundhouse.desktop';

module.exports = ctx => {
  const WIN = ctx.platform.WIN, MAC = ctx.platform.OS === 'mac';
  const HERE = path.join(ctx.ROOT, 'lib', 'features', 'autostart');
  const cfg = () => {
    const c = ctx.config.autostart = ctx.config.autostart && typeof ctx.config.autostart === 'object' ? ctx.config.autostart : {};
    if (!Array.isArray(c.models)) c.models = [];
    if (c.mode !== 'hidden') c.mode = 'window';
    return c;
  };

  // ---- opening at sign-in ----
  const realStartup = () => (WIN
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
    : MAC ? path.join(os.homedir(), 'Library', 'LaunchAgents') : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart'));
  const startupDir = () => (cfg().startupDir ? ctx.platform.expand(cfg().startupDir) : realStartup());
  const entryPath = () => path.join(startupDir(), WIN ? LNK : MAC ? `${mac.AGENT}.plist` : DESKTOP);
  const powershell = () => {
    const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return fs.existsSync(sys) ? sys : 'powershell.exe';
  };
  const ownPort = () => ctx.PORT !== 7777;
  const ownData = () => !!process.env.ROUNDHOUSE_DATA;

  // what the shortcut runs: the same launcher as the desktop shortcut, or a script that starts the server only
  function shortcutPlan(mode) {
    if (mode === 'window') return { target: path.join(ctx.ROOT, 'RoundHouse.cmd'), args: '' };
    const extra = [ownPort() ? `-Port ${ctx.PORT}` : '', ownData() ? `-Data "${ctx.DATA}"` : ''].filter(Boolean).join(' ');
    return { target: powershell(), args: `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${path.join(HERE, 'start-hidden.ps1')}"${extra ? ` ${extra}` : ''}` };
  }
  const ps = (script, env = {}) => new Promise((resolve, reject) => {
    execFile(powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, timeout: 20000, env: { ...process.env, ...env } },
      (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim().split(/\r?\n/)[0] || 'PowerShell did not finish.')) : resolve(String(out))));
  });
  async function writeEntry(mode) {
    const dir = startupDir();
    fs.mkdirSync(dir, { recursive: true });
    if (WIN) {
      const { target, args } = shortcutPlan(mode);
      await ps(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SB_LNK); $s.TargetPath = $env:SB_TARGET; $s.Arguments = $env:SB_ARGS;
        $s.WorkingDirectory = $env:SB_ROOT; $s.IconLocation = $env:SB_ICON; $s.Description = 'Start any local model on any engine'; $s.WindowStyle = 7; $s.Save()`,
      { SB_LNK: entryPath(), SB_TARGET: target, SB_ARGS: args, SB_ROOT: ctx.ROOT, SB_ICON: `${path.join(ctx.ROOT, 'public', 'icon.ico')},0` });
      return;
    }
    // launchd reads the file at the next sign-in, and runs the launcher as this user. Nothing is loaded now: RoundHouse runs already
    if (MAC) {
      fs.writeFileSync(entryPath(), mac.agentPlist({ args: ['/bin/bash', path.join(ctx.ROOT, 'RoundHouse.command'), ...(mode === 'hidden' ? ['--no-window'] : [])], cwd: ctx.ROOT,
        env: { ...(ownPort() ? { ROUNDHOUSE_PORT: ctx.PORT } : {}), ...(ownData() ? { ROUNDHOUSE_DATA: ctx.DATA } : {}) } }));
      return;
    }
    const q = s => `"${String(s).replace(/(["`$\\])/g, '\\$1')}"`;
    const env = [ownPort() ? `ROUNDHOUSE_PORT=${ctx.PORT}` : '', ownData() ? `ROUNDHOUSE_DATA=${q(ctx.DATA)}` : ''].filter(Boolean);
    const exec = `${env.length ? `env ${env.join(' ')} ` : ''}bash ${q(path.join(ctx.ROOT, 'roundhouse.sh'))}${mode === 'hidden' ? ' --no-window' : ''}`;
    fs.writeFileSync(entryPath(), ['[Desktop Entry]', 'Type=Application', 'Name=RoundHouse', 'Comment=Start any local model on any engine', `Exec=${exec}`, `Path=${ctx.ROOT}`,
      `Icon=${path.join(ctx.ROOT, 'public', 'icon.svg')}`, 'Terminal=false', 'X-GNOME-Autostart-enabled=true', ''].join('\n'));
  }
  const removeEntry = () => { try { fs.unlinkSync(entryPath()); } catch (e) { if (e.code !== 'ENOENT') throw e; } };
  const entryOn = () => fs.existsSync(entryPath());

  // ---- the notification-area icon (Windows only) ----
  let tray = null;
  const trayAlive = () => { if (!tray) return false; try { process.kill(tray.pid, 0); return true; } catch { tray = null; return false; } };
  function startTray() {
    if (!WIN || trayAlive()) return;
    const child = spawn(powershell(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden', '-File', path.join(HERE, 'tray.ps1'),
      '-Port', String(ctx.PORT), '-ServerPid', String(process.pid), '-Icon', path.join(ctx.ROOT, 'public', 'icon.ico'), '-Data', ctx.DATA],
    { windowsHide: true, stdio: 'ignore' });   // not detached: PowerShell started without a console closes at once
    child.on('error', e => { console.error(`Tray icon: ${e.message}`); tray = null; });
    child.on('exit', () => { if (tray === child) tray = null; });
    child.unref();
    tray = child;
  }
  function stopTray() {
    if (!tray) return;
    const pid = tray.pid; tray = null;
    try { process.kill(pid); } catch { /* already gone */ }
  }
  process.on('exit', () => { if (tray) { try { process.kill(tray.pid); } catch { /* gone */ } } });

  // ---- models to start when RoundHouse starts ----
  const boot = { phase: 'idle', at: null, results: [] };     // phase: idle | waiting | running | done
  const isLive = i => i.status === 'starting' || i.status === 'ready';
  // presets belong to the presets feature (config.presets); they are only read here
  const presetOf = id => ((ctx.config.presets && Array.isArray(ctx.config.presets.items)) ? ctx.config.presets.items : []).find(x => x.id === id) || null;
  function settingsFor(entry) {
    if (entry.settings === 'preset') { const pr = presetOf(entry.preset); const s = pr || entry; return { values: s.values || {}, extra: s.extra || '' }; }
    if (entry.settings === 'saved') return { values: entry.values || {}, extra: entry.extra || '' };
    const last = ctx.config.launches && ctx.config.launches[`${entry.engine}::${entry.model}`];
    const def = ctx.config.defaults && ctx.config.defaults[entry.engine];
    const s = last || def || { values: {}, extra: '' };
    return { values: s.values || {}, extra: s.extra || '' };
  }
  async function runList(reason) {
    if (boot.phase === 'running' || boot.phase === 'waiting') throw new Error('The list is already being started.');
    const list = cfg().models.slice();
    boot.phase = 'running'; boot.at = Date.now(); boot.reason = reason;
    boot.results = list.map(e => ({ id: e.id, name: e.modelName || e.model, engine: e.engineName || e.engine, state: 'waiting', reason: null }));
    for (let n = 0; n < list.length; n++) {
      const e = list[n], r = boot.results[n];
      if (ctx.runner.list().some(i => isLive(i) && i.model === e.model && i.engine === e.engine)) { r.state = 'skipped'; r.reason = 'Already running'; continue; }
      r.state = 'starting';
      try {
        const { values, extra } = settingsFor(e);
        const inst = await ctx.startModel({ engine: e.engine, model: e.model, values, extra, by: 'autostart', pinned: e.settings === 'preset' || e.settings === 'saved' });
        r.instance = inst.id;
        const ok = await ctx.waitReady(inst.id, 20 * 60000);
        const now = ctx.runner.get(inst.id);
        r.state = ok ? 'ready' : 'failed';
        if (!ok) r.reason = (now && now.reason) || (now && now.status === 'starting' ? 'It was still loading after 20 minutes.' : 'It stopped while loading.');
      } catch (err) { r.state = 'failed'; r.reason = err.message; }
    }
    boot.phase = 'done';
  }

  function entryView(e) {
    const model = ctx.lib().models.find(x => x.id === e.model);
    const m = ctx.manifestOf(e.engine);
    const pr = e.settings === 'preset' ? presetOf(e.preset) : null;
    return { id: e.id, model: e.model, engine: e.engine, settings: e.settings, values: e.values || {}, extra: e.extra || '', presetName: pr ? pr.name : e.presetName || null, presetGone: e.settings === 'preset' && !pr,
      modelName: model ? model.name : e.modelName || 'A model no longer in the library', engineName: m ? m.name : e.engineName || e.engine, missing: !model || !m };
  }
  function view() {
    const c = cfg();
    const plan = WIN ? shortcutPlan(c.mode) : null;
    return {
      os: ctx.platform.OS,
      signIn: { on: entryOn(), mode: c.mode, path: entryPath(), folder: startupDir(), custom: !!c.startupDir, target: plan && plan.target, args: plan && plan.args },
      tray: { available: WIN, on: !!c.tray, running: trayAlive() },
      models: c.models.map(entryView),
      boot,
    };
  }

  return {
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'autostart') return false;
      const c = cfg();
      try {
        if (M === 'GET' && !p[1]) return ctx.send(res, 200, view()), true;
        if (M === 'POST' && p[1] === 'signin') {
          if (body.mode === 'window' || body.mode === 'hidden') c.mode = body.mode;
          const on = body.on == null ? entryOn() : !!body.on;
          if (on) await writeEntry(c.mode); else removeEntry();
          ctx.saveConfig();
          return ctx.send(res, 200, view()), true;
        }
        if (M === 'POST' && p[1] === 'tray') {
          if (!WIN) throw new Error('The notification-area icon is only on Windows.');
          c.tray = !!body.on; ctx.saveConfig();
          if (c.tray) startTray(); else stopTray();
          await new Promise(r => setTimeout(r, 300));
          return ctx.send(res, 200, view()), true;
        }
        if (p[1] === 'models' && !p[2] && M === 'POST') {
          const model = ctx.lib().models.find(x => x.id === body.model); const m = ctx.manifestOf(body.engine);
          if (!model) throw new Error('That model is no longer in the library.');
          if (!m) throw new Error('That engine is not in the list.');
          if (!ctx.engines.runsOn(m, model)) throw new Error(`${m.name} does not run this model.`);
          const settings = ['saved', 'preset'].includes(body.settings) ? body.settings : 'last';
          const entry = { id: crypto.randomBytes(5).toString('hex'), model: model.id, engine: m.id, settings, modelName: model.name, engineName: m.name };
          if (settings === 'preset') {
            const pr = presetOf(body.preset);
            if (!pr) throw new Error('That preset no longer exists.');
            if (pr.engine !== m.id) throw new Error(`That preset is for another engine, not ${m.name}.`);
            Object.assign(entry, { preset: pr.id, presetName: pr.name, values: pr.values || {}, extra: pr.extra || '' });
          }
          if (settings === 'saved') { entry.values = body.values && typeof body.values === 'object' ? body.values : {}; entry.extra = String(body.extra || ''); }
          c.models.push(entry); ctx.saveConfig();
          return ctx.send(res, 200, view()), true;
        }
        if (p[1] === 'models' && p[2]) {
          const at = c.models.findIndex(x => x.id === p[2]);
          if (at < 0) return ctx.fail(res, 404, 'That model is no longer in the list.'), true;
          if (M === 'DELETE') { c.models.splice(at, 1); ctx.saveConfig(); return ctx.send(res, 200, view()), true; }
          if (M === 'POST' && p[3] === 'move') {
            const to = at + (body.by < 0 ? -1 : 1);
            if (to >= 0 && to < c.models.length) { const [e] = c.models.splice(at, 1); c.models.splice(to, 0, e); ctx.saveConfig(); }
            return ctx.send(res, 200, view()), true;
          }
        }
        if (M === 'POST' && p[1] === 'run') {
          if (!c.models.length) throw new Error('The list is empty.');
          runList('now').catch(e => { boot.phase = 'done'; console.error(`Start with RoundHouse: ${e.message}`); });
          return ctx.send(res, 200, view()), true;
        }
        return ctx.fail(res, 404, 'Not found.'), true;
      } catch (e) { return ctx.fail(res, 400, e.message), true; }
    },
    status: () => ({ tray: trayAlive(), boot: { phase: boot.phase, results: boot.results.map(({ name, engine, state, reason }) => ({ name, engine, state, reason })) } }),
    ready: async () => {
      const c = cfg();
      if (WIN && c.tray) startTray();
      // keep the shortcut in step with this copy of RoundHouse (the folder may have moved since it was made)
      if (entryOn()) writeEntry(c.mode).catch(e => console.error(`Start with Windows: ${e.message}`));
      if (c.models.length) {
        boot.phase = 'waiting';
        // a moment for the service engines (Ollama, LM Studio) to be checked, then one at a time, in order
        setTimeout(() => { boot.phase = 'idle'; runList('start').catch(e => { boot.phase = 'done'; console.error(`Start with RoundHouse: ${e.message}`); }); }, 3000);
      }
    },
    quit: async () => { stopTray(); },
  };
};
