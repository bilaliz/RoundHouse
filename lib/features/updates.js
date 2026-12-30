// Engine updates and one-click installs. Compares each engine's installed version with its newest GitHub release
// (lib/features/updates/sources.js says where each one comes from), and installs the engines that are a plain program
// or a zip: downloaded to a temporary folder, checked against the published checksum, unpacked into a new folder of
// its own, tried with --version, and only then made the one RoundHouse uses. The copy it replaces is kept, so "Use
// previous version" can switch back; older copies RoundHouse made itself are removed as the "Old engine versions"
// setting says (lib/features/updates/oldcopies.js). Setup programs (.exe/.msi installers) are never run.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { Readable } = require('stream');
const { once } = require('events');
const ALL_SOURCES = require('./updates/sources');
const LX = require('../linux');
const MACH = require('../mac');
const MEDIA = require('../media');
const OCR = require('../oneclick');
const { unpack, isArchive, merge } = require('../unpack');
const pyenv = require('../pyenv');
const proof = require('../proof');
const IC = require('../installcheck');
const NEEDS = require('../needs');
const { githubAuth } = require('../accounts');

const SIX_H = 6 * 3600e3;
const UA = { 'User-Agent': 'RoundHouse (engine updates)' };
const INSTALLS = new Set(['llama', 'basalt', 'single', 'zip']);

// ---- versions: "v0.7.2", "9994 (14d3ba45f)", "strata 0.2.30 (build 0.1.79)", "0.32.0+cu132" -> [numbers] ----
// the sources as one system sees them: on Linux an entry's "linux" block replaces those fields, on macOS its "mac" block,
// and only an entry that has one can be downloaded there ("here")
const sourcesFor = os => Object.fromEntries(Object.entries(ALL_SOURCES).filter(([, src]) => !src.only || src.only === os || src[os]).map(([id, src]) => {
  if (os === 'windows') return [id, src];
  const { linux, mac, ...rest } = src; const own = os === 'mac' ? mac : linux; return [id, own ? { ...rest, update: undefined, ...own, here: true } : { ...rest, here: false }]; }));
const nums = s => ((String(s || '').match(/\d+(?:\.\d+)*/) || [''])[0]).split('.').filter(Boolean).map(Number);
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; };
// an engine with no releases, followed by its branch's commits ("how": "commits"): a version is a commit, shown short,
// and a newer one is any other commit at the top of the branch
const COMMITS = src => src.how === 'commits';
const showTag = (src, tag) => (COMMITS(src) ? String(tag).slice(0, 7) : src.showTag ? src.showTag(tag) : src.keepTag ? tag : tag.replace(/^v/i, ''));
const showHave = (src, v) => { if (COMMITS(src)) { const h = (String(v || '').match(/\b[0-9a-f]{7,40}\b/) || [])[0]; return h ? h.slice(0, 7) : null; } const n = nums(v); if (!n.length) return null; return src.keepTag ? `b${n[0]}` : n.join('.'); };
const isNewer = (src, tag, have) => (COMMITS(src) ? !!(tag && have && !String(tag).startsWith(String((String(have).match(/\b[0-9a-f]{7,40}\b/) || [''])[0]) || '-')) : cmp(nums(tag), nums(have)) > 0);
const feedOf = src => (COMMITS(src) ? `${src.repo}#${src.branch || 'main'}` : src.repo);

const unxml = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
// An Atom feed of GitHub releases (a tag each) or of a branch's commits (a commit each): [{ tag, title, updated, url }]
function parseAtom(xml) {
  const out = [];
  for (const [, e] of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const href = unxml((e.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '');
    const tag = decodeURIComponent((href.match(/\/releases\/tag\/([^/?#]+)$/) || href.match(/\/commit\/([0-9a-f]{40})$/) || [])[1] || '');
    if (tag) out.push({ tag, title: unxml((e.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || tag).trim(), updated: (e.match(/<updated>([^<]+)/) || [])[1] || null, url: href });
  }
  return out;
}

module.exports = ctx => {
  const { platform } = ctx;
  const MAC = !platform.WIN && platform.OS === 'mac', LINUX = !platform.WIN && !MAC, UNIX = LINUX || MAC; const SOURCES = sourcesFor(platform.WIN ? 'windows' : LINUX ? 'linux' : 'mac');
  const lin = ctx.linux || {};                              // tests: { arch, glibc, distro, mac: { macos }, … } instead of this computer's
  const DIR = path.join(ctx.DATA, 'updates');
  // the copy proves that it runs (lib/installcheck.js); tests with stand-in engines give their own
  const prove = ctx.prove || ((m, exe) => IC.prove(m, exe));
  const RELEASES = path.join(DIR, 'releases.json'), ASSETS = path.join(DIR, 'assets.json');
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeJson = (f, v) => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(`${f}.tmp`, JSON.stringify(v)); fs.renameSync(`${f}.tmp`, f); };
  const releases = readJson(RELEASES, {});                  // repo -> { at, entries: [{ tag, title, updated, url }], error }
  const assetCache = readJson(ASSETS, {});                  // "repo@tag" -> { at, url, assets: [{ name, size, digest, url }] }
  const settings = () => { if (!ctx.config.updates || typeof ctx.config.updates !== 'object') ctx.config.updates = {}; return ctx.config.updates; };
  const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });

  // ---- releases: GitHub's releases.atom feed (not the rate-limited API), one fetch per project per 6 hours ----
  async function atom(repo) {
    const [name, branch] = repo.split('#');
    const r = await fetch(branch ? `https://github.com/${name}/commits/${encodeURIComponent(branch)}.atom` : `https://github.com/${repo}/releases.atom`, { headers: UA, signal: AbortSignal.timeout(20000) });
    if (r.status === 404) throw new Error('The project was not found on GitHub.');
    if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
    return parseAtom(await r.text());
  }
  const wanted = () => Object.entries(SOURCES).filter(([id, s]) => s.repo && ctx.manifestOf(id));
  let checking = null, lastFetched = 0;
  function check({ retryFailed = false } = {}) {
    if (checking) return checking;
    checking = (async () => {
      const repos = [...new Set(wanted().filter(([, s]) => s.how !== 'none' && s.how !== 'link').map(([, s]) => feedOf(s)))];
      const due = repos.filter(repo => { const c = releases[repo]; return !c || Date.now() - c.at > SIX_H || (retryFailed && c.error && Date.now() - c.at > 60000); }).slice(0, 30);
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (next < due.length) {
          const repo = due[next++];
          try { releases[repo] = { at: Date.now(), entries: await atom(repo) }; }
          catch (e) { releases[repo] = { at: Date.now(), entries: (releases[repo] && releases[repo].entries) || [], error: e.name === 'TimeoutError' ? 'GitHub did not answer in time.' : e.message }; }
        }
      }));
      if (due.length) { writeJson(RELEASES, releases); lastFetched = Date.now(); }
      return due.length;
    })().finally(() => { checking = null; });
    return checking;
  }
  // every tag that counts, newest first
  // (a branch's commits come newest first, as the feed lists them)
  const tagsOf = src => { const c = releases[feedOf(src)]; return !c ? [] : COMMITS(src) ? c.entries.filter(e => src.tag.test(e.tag)) : c.entries.filter(e => src.tag.test(e.tag)).sort((a, b) => cmp(nums(b.tag), nums(a.tag))); };

  // GitHub's API, only to list a release's files when installing: a few calls per install, cached for 6 hours
  async function gh(p) {
    const url = `https://api.github.com/${p}`;
    const r = await fetch(url, { headers: { ...UA, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...githubAuth(url) }, signal: AbortSignal.timeout(20000) });
    if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
      const at = new Date(+r.headers.get('x-ratelimit-reset') * 1000);
      throw fail(`GitHub's hourly limit of lookups is used up. Sign in to GitHub on the Accounts page to raise it, or try again after ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`, 429);
    }
    if (r.status === 404) return null;
    if (!r.ok) throw fail(`GitHub answered ${r.status}.`, 502);
    return r.json();
  }
  async function release(repo, tag, need) {
    const key = `${repo}@${tag}`; const c = assetCache[key];
    // a release whose files are still being uploaded is asked again after a quarter of an hour
    if (c && Date.now() - c.at < (need && !need(c.assets) ? 15 * 60000 : SIX_H)) return c;
    const j = await gh(`repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
    const v = { at: Date.now(), tag, url: j ? j.html_url : `https://github.com/${repo}/releases/tag/${tag}`,
      assets: j ? j.assets.map(a => ({ name: a.name, size: a.size, digest: a.digest || null, url: a.browser_download_url })) : [] };
    assetCache[key] = v;
    for (const k of Object.keys(assetCache)) if (Date.now() - assetCache[k].at > 7 * 864e5) delete assetCache[k];
    writeJson(ASSETS, assetCache); return v;
  }
  // the newest 30 releases with their files, in one call (used when the newest releases have no files yet)
  async function releaseList(repo) {
    const key = `${repo}@*`; const c = assetCache[key];
    if (c && Date.now() - c.at < SIX_H) return c.list;
    const j = await gh(`repos/${repo}/releases?per_page=30`) || [];
    const list = j.filter(r => !r.draft).map(r => ({ at: Date.now(), tag: r.tag_name, url: r.html_url, assets: r.assets.map(a => ({ name: a.name, size: a.size, digest: a.digest || null, url: a.browser_download_url })) }));
    assetCache[key] = { at: Date.now(), list }; writeJson(ASSETS, assetCache); return list;
  }

  // ---- what is installed, and its version ----
  const vcache = new Map();                                 // engine id -> { key, v, env, pending }
  const keyOf = exe => { try { return `${fs.realpathSync(exe)}|${fs.statSync(exe).mtimeMs}`; } catch { return String(exe); } };
  async function readVersion(src, m, exe) {
    const run = ctx.engines.run;
    if (src.versionOf === 'llama') {                        // "version: 9994 (14d3ba45f)" or, newer, "version: 1.1.1-dev (build 13171, commit 88405c1af)"
      const r = await run(exe, ['--version'], path.dirname(exe), 20000);
      const n = (r.text.match(/\bbuild (\d+)\b/) || r.text.match(/version:\s*(\d+)\s*\(/) || [])[1];
      return { v: n ? `${n}` : await ctx.engines.version(m, exe) };
    }
    if (src.versionOf === 'vllm-windows') {
      const py = path.join(path.dirname(exe), 'python.exe');
      const r = await run(py, ['-c', "import importlib.metadata as m; print(m.version('vllm'))"], path.dirname(exe), 30000);
      return { v: r.code === 0 ? r.stdout.trim() : null };
    }
    if (src.versionOf === 'vllm-wsl') {
      const script = 'for v in "$(command -v vllm)" ~/.venv/bin/vllm ~/vllm/.venv/bin/vllm ~/venvs/vllm/bin/vllm ~/venvs/*/bin/vllm ~/.local/share/uv/tools/vllm/bin/vllm ~/miniconda3/envs/*/bin/vllm ~/miniforge3/envs/*/bin/vllm ~/anaconda3/envs/*/bin/vllm; do case "$v" in */venvs/sophon/*|*/venvs/vllm-omni/*) continue;; esac; '
        + 'if [ -x "$v" ]; then d=$(dirname "$v"); echo "ENV=$(dirname "$d")"; "$d/python" -c "import importlib.metadata as m; print(m.version(\'vllm\'))"; exit 0; fi; done; exit 1';
      const r = await run(exe, ['-e', 'bash', '-lc', script], undefined, 45000);
      const envDir = (r.stdout.match(/^ENV=(.+)$/m) || [])[1] || null;
      const v = r.stdout.split(/\r?\n/).map(s => s.trim()).filter(s => /^\d+\.\d+/.test(s)).pop() || null;
      return { v, env: envDir && envDir.trim() };
    }
    if (src.versionOf === 'git-wsl') {                      // a copy built from its source inside WSL: the commit its folder is at
      const dirs = (src.dirs || ['~/' + src.repo.split('/')[1]]).join(' ');
      const r = await run(exe, ['-e', 'bash', '-lc', `for d in ${dirs}; do [ -d "$d/.git" ] && exec git -C "$d" rev-parse HEAD; done; exit 1`], undefined, 45000);
      return { v: (r.stdout.match(/\b[0-9a-f]{40}\b/) || [])[0] || null };
    }
    if (src.versionOf === 'copy') return { v: (OC.copyOf(m.id, exe) || {}).version || null };   // what RoundHouse wrote down when it made this copy
    if (src.versionOf === 'infernix') {                     // infernix-serve has no --version; the launcher beside it says "infernix-launcher windows-2026.12.11"
      const launcher = path.join(path.dirname(exe), platform.WIN ? 'infernix-launcher.exe' : 'infernix-launcher');
      if (!fs.existsSync(launcher)) return { v: null };
      const r = await run(launcher, ['--version'], path.dirname(exe), 20000);
      const t = (r.text.match(/\b(?:windows-|v)?(\d{4}\.\d{1,2}\.\d{1,2}|\d+\.\d+(?:\.\d+)?)\b/) || [])[1];
      return { v: t || null };
    }
    return { v: await ctx.engines.version(m, exe) };
  }
  function versionOf(id, src, m, exe) {
    const key = keyOf(exe); const c = vcache.get(id);
    if (c && c.key === key && (c.pending || Date.now() - c.at < SIX_H)) return c.pending || Promise.resolve(c);
    const pending = readVersion(src, m, exe).catch(() => ({ v: null })).then(r => { const done = { key, at: Date.now(), ...r }; vcache.set(id, done); return done; });
    vcache.set(id, { key, pending, v: c && c.key === key ? c.v : null }); return pending;
  }
  const busy = id => ctx.runner.list().some(i => i.engine === id && (i.status === 'starting' || i.status === 'ready'));
  const canInstallHere = src => (platform.WIN || !!src.here) && INSTALLS.has(src.how);
  // For engines RoundHouse installs itself, an update counts only when a release with a download for this computer
  // exists: "b13259 is out" is not offered while only b13171 has a Windows file. Worked out with plan(), kept 6 hours.
  const installable = {};                                     // id -> { at, tag } | { at, none: true, newestTag }
  // run after a check (never inside one: plan() waits for the check), one at a time
  let resolving = null;
  function resolveInstallable() { if (!resolving) resolving = resolveNow().catch(() => {}).finally(() => { resolving = null; }); return resolving; }
  async function resolveNow() {
    for (const [id, src] of wanted()) {
      if (!canInstallHere(src)) continue;
      const m = ctx.manifestOf(id); if (!m) continue;
      const t = tagsOf(src)[0]; if (!t) continue;
      const c = installable[id]; if (c && c.newestTag === t.tag && Date.now() - c.at < SIX_H) continue;
      try { const p = await plan(id); installable[id] = { at: Date.now(), tag: p.tag, newestTag: t.tag }; }
      catch (e) { installable[id] = { at: Date.now(), none: true, newestTag: t.tag, status: e.status || null }; }
    }
  }

  // One engine as the window sees it. Only reads caches: nothing here waits for the network.
  async function view(id, src, m, wait) {
    const ins = await ctx.installed(m, wait ? 3000 : 300);
    const out = { id, name: m.name, how: src.how, installed: !!ins.found, ...(ins.incomplete ? { incomplete: true } : {}), exe: ins.found ? ins.exe : null, note: src.note || null, link: src.link || null,
      have: null, latest: null, newer: false, notes: null, releases: src.repo ? `https://github.com/${src.repo}/releases` : null, error: null, checkedAt: null, hint: null,
      canInstall: false, previous: null, job: jobView(currentJob(id)) };
    if (src.repo) {
      const c = releases[feedOf(src)]; out.checkedAt = c ? c.at : null; out.error = c && c.error ? c.error : null;
      if (COMMITS(src)) out.releases = `https://github.com/${src.repo}/commits/${src.branch || 'main'}`;
      const t = tagsOf(src)[0]; if (t) { out.latest = showTag(src, t.tag); out.tag = t.tag; out.notes = t.url; out.published = t.updated; }
      else if (c && !c.error && src.how !== 'none' && src.how !== 'link') out.error = COMMITS(src) ? 'No commit was found on GitHub.' : 'No release was found on GitHub.';
    }
    if (ins.found) {
      const p = versionOf(id, src, m, ins.exe);
      const r = wait ? await Promise.race([p, new Promise(res => setTimeout(() => res(vcache.get(id)), wait))]) : vcache.get(id);
      out.rawVersion = r && r.v ? r.v : null;
      // a program that cannot say its version, installed by RoundHouse into runtime\<id>\<version> (or \<build>, such as whisper.cpp's b5907): the folder says it
      if (!out.rawVersion && r && !r.pending) { const dir = path.basename(path.dirname(ins.exe)); if (/^[vb]?\d[\w.-]*$/.test(dir) && tagsOf(src).some(t => showTag(src, t.tag) === dir.replace(/^v/, "") || t.tag === dir)) out.rawVersion = dir; } out.have = showHave(src, out.rawVersion);
      if (src.versionOf === 'vllm-wsl' && r && r.env) out.hint = `uv pip install --python ${r.env}/bin/python -U vllm --torch-backend=auto`;
      if (out.have && out.tag) out.newer = isNewer(src, out.tag, out.rawVersion);
      const ii = canInstallHere(src) && installable[id];
      if (ii && ii.newestTag === out.tag) {
        if (ii.tag) { out.tag = ii.tag; out.latest = showTag(src, ii.tag); out.newer = out.have ? cmp(nums(ii.tag), nums(out.rawVersion)) > 0 : src.versionOf !== 'copy'; if (ii.tag !== ii.newestTag) out.waiting = showTag(src, ii.newestTag); }
        else if (ii.status === 404 || ii.status === 409) { out.newer = false; out.waiting = showTag(src, ii.newestTag); }
      }
      out.reading = !r || !!r.pending;
    }
    out.canInstall = canInstallHere(src) && !!out.tag && (!ins.found || out.newer);
    if (ins.found && src.own && !isWithin(runtimeDir(), ins.exe)) { out.canInstall = false; out.note = src.own; }
    // installed, a newer release, and RoundHouse cannot download it itself: the update steps in sources.js do it
    if (ins.found && out.newer && !out.canInstall && stepsUpdate(src, id)) { out.canInstall = true; out.via = 'update'; out.note = src.update.note || null; out.hint = null; }
    // not installed, and no download for this computer: the plug-in's own install steps, when it has them
    if (!ins.found && !out.canInstall && R.recipeOf(m)) { out.canInstall = true; out.via = 'recipe'; }
    // there, but not complete: Repair is what helps, not a second install over it
    if (ins.incomplete) out.canInstall = false;
    // "Set up a model" on its card: only for a setup that chooses its model itself (a window), not one run for a model the
    // person picks on the model ("Set up this model", spec section 32)
    if (ins.found && R.recipeOf(m) && Array.isArray(R.recipeOf(m).models) && R.recipeOf(m).models.some(st => st && !st.rescan && !R.needsModel(st))) out.modelSetup = true;
    OC.prune(id);                                             // a copy that is gone is never offered
    const h = (settings().history || {})[id];
    if (ins.found && h && h.length) out.previous = { version: h[0].version, exe: h[0].exe, newer: !!(h[0].version && out.rawVersion && cmp(nums(h[0].version), nums(out.rawVersion)) > 0) };
    return out;
  }
  async function summary(wait = 0) {
    const recipeOnly = ctx.engines.load().filter(m => !m.broken && !SOURCES[m.id] && R.recipeOf(m)).map(m => [m.id, { how: 'recipe' }]);
    const list = await Promise.all(wanted().concat(Object.entries(SOURCES).filter(([id, s]) => !s.repo && ctx.manifestOf(id)), recipeOnly).map(([id, s]) => view(id, s, ctx.manifestOf(id), wait)));
    const at = list.map(e => e.checkedAt).filter(Boolean);    // (not every feed kept: one of an engine that is gone is never asked again)
    return { engines: Object.fromEntries(list.map(e => [e.id, e])), count: list.filter(e => e.installed && e.newer).length, checking: !!checking,
      checkedAt: at.length ? Math.min(...at) : null, auto: settings().auto !== false, runtimeDir: runtimeDir(), runtimeDirSet: !!settings().runtimeDir, canInstall: true, oldVersions: OC.choice() };
  }

  // ---- where a new copy goes ----
  const runtimeDir = () => settings().runtimeDir || path.resolve(ctx.ROOT, '..', 'runtime');
  MEDIA.setRuntime(runtimeDir);
  function targetFor(id, src, version, current) {
    const name = src.dirName ? src.dirName(version) : version;
    // Basalt keeps its versions side by side (basalt\v0.7.2\bin\basalt.exe): the new one goes beside the current one
    if (!settings().runtimeDir && src.how === 'basalt' && current) return path.join(path.dirname(path.dirname(path.dirname(current))), name);
    return path.join(runtimeDir(), src.folder || id, name);
  }
  let driverMajor = null;
  const driver = () => (driverMajor != null ? Promise.resolve(driverMajor) : new Promise(res => execFile('nvidia-smi', ['--query-gpu=driver_version', '--format=csv,noheader'], { windowsHide: true, timeout: 5000 },
    (err, out) => { driverMajor = err ? 0 : parseInt(String(out), 10) || 0; res(driverMajor); })));

  // llama.cpp: the build that matches the installed copy (CUDA, Vulkan or CPU), looked up in its folder
  function llamaFlavour(dir) {
    let files = []; try { files = fs.readdirSync(dir).map(f => f.toLowerCase()); } catch { return null; }
    if (MAC) return { kind: 'metal' };
    if (LINUX) {
      const has = k => files.some(f => f.startsWith(`libggml-${k}`) && /\.so(\.|$)/.test(f)); const rt = files.map(f => (f.match(/^libcudart\.so\.(\d+)/) || [])[1]).find(Boolean);
      return has('cuda') ? { kind: 'cuda', major: rt ? +rt : null } : has('vulkan') ? { kind: 'vulkan' } : has('hip') ? { kind: 'hip' } : has('sycl') ? { kind: 'sycl' } : { kind: 'cpu' };
    }
    const cuda = files.find(f => /^cudart64_(\d+)\.dll$/.test(f));
    if (files.includes('ggml-cuda.dll')) return { kind: 'cuda', major: cuda ? +cuda.match(/_(\d+)\.dll$/)[1] : null };
    if (files.includes('ggml-vulkan.dll')) return { kind: 'vulkan' };
    if (files.some(f => f.startsWith('ggml-hip'))) return { kind: 'hip' };
    if (files.includes('ggml-sycl.dll')) return { kind: 'sycl' };
    return { kind: 'cpu' };
  }

  // ---- the plan: exactly what an install would download, check and change ----
  // again: { exe, root, tags }, to download the release a copy came from once more (Repair)
  async function plan(id, again = null) {
    const src = SOURCES[id]; const m = ctx.manifestOf(id);
    if (!src || !m) throw fail('RoundHouse does not know where this engine is published.', 404);
    if (!canInstallHere(src)) throw fail(src.how === 'installer' ? `${m.name} is published only as a setup program, which RoundHouse does not run. Use How to get it.` : `RoundHouse cannot install ${m.name} by itself.`);
    await check();
    const ins = again ? null : await ctx.installed(m, 5000); const current = again ? again.exe : ins.found ? ins.exe : null;
    const haveV = current ? (await versionOf(id, src, m, current)).v : null;
    const tags = again ? again.tags : tagsOf(src);
    if (!tags.length) throw fail(releases[src.repo] && releases[src.repo].error ? `The release list could not be read: ${releases[src.repo].error}` : `No release of ${m.name} was found on GitHub.`, 502);
    const gpus = await ctx.gpus(); const nvidia = gpus.some(g => g.vendor !== 'apple'); const env = { nvidia, driver: nvidia ? await (lin.driver || driver)() : 0 };
    if (MAC) {
      Object.assign(env, { arch: lin.arch || MACH.arch(), macos: lin.mac && lin.mac.macos !== undefined ? lin.mac.macos : MACH.version(), current });
      if (current && src.own && !isWithin(runtimeDir(), current)) throw fail(src.own, 409);
      const why = MACH.whyNot(m.name, src, env) || (src.why && src.why(env)); if (why) throw fail(why, 409);
    }
    if (LINUX) {
      const all = await (async () => { try { return ((ctx.hardware ? await ctx.hardware() : await require('../hardware').get()).gpus || []); } catch { return []; } })();
      Object.assign(env, { arch: lin.arch || process.arch, glibc: lin.glibc !== undefined ? lin.glibc : LX.glibc(), distro: lin.distro ? await lin.distro() : LX.osRelease(), card: all.find(g => g.vendor === 'nvidia') || null, otherGpu: all.some(g => g.vendor !== 'nvidia'), amd: all.some(g => g.vendor === 'amd'), current });
      if (current && !again && src.own && !isWithin(runtimeDir(), current)) throw fail(src.own, 409);
      const why = LX.whyNot(m.name, src, env) || (src.why && src.why(env)); if (why) throw fail(why, 409);
    } else if (platform.WIN) { const why = NEEDS.whyNot(m.name, src, env); if (why) throw fail(why, 409); }
    const notes = []; let exeName = src.exe; let pick, carry = null;
    if (src.how === 'llama') {
      let fl = (current && llamaFlavour(path.dirname(current))) || (MAC ? { kind: 'metal' } : env.nvidia ? { kind: 'cuda', major: null } : { kind: LINUX && env.otherGpu ? 'vulkan' : 'cpu' });
      if (again && fl.kind === 'cpu' && fs.readdirSync(path.dirname(current)).some(f => /cudart|ggml-cuda/i.test(f))) fl = { kind: 'cuda', major: null };   // the very file that says CUDA is what is missing
      if (fl.kind === 'hip' || fl.kind === 'sycl') throw fail(`The installed llama.cpp is a ${fl.kind.toUpperCase()} build. RoundHouse installs only CUDA, Vulkan and CPU builds.`);
      if (MAC) { const re = new RegExp(`^llama-b\\d+-bin-macos-${env.arch}\\.tar\\.gz$`); pick = assets => assets.filter(x => re.test(x.name)).slice(0, 1); }
      else if (LINUX) {
        // names: llama-b13584-bin-ubuntu-cuda-13.5-x64.tar.gz with cudart-llama-…, -vulkan-x64, -x64; arm64 has CUDA 13 only
        const major = env.driver >= 580 ? 13 : 12;
        if (fl.kind === 'cuda' && major === 12 && env.arch === 'arm64') { fl = { kind: 'vulkan' }; notes.push('For this processor (arm64) llama.cpp publishes a CUDA 13 build only, which needs NVIDIA driver 580 or newer, so this is the Vulkan build.'); }
        const mid = fl.kind === 'cuda' ? `cuda-${major}\\.\\d+-` : fl.kind === 'vulkan' ? 'vulkan-' : '';
        const re = new RegExp(`^llama-b\\d+-bin-ubuntu-${mid}${env.arch}\\.tar\\.gz$`), rt = new RegExp(`^cudart-llama-b\\d+-bin-ubuntu-${mid}${env.arch}\\.tar\\.gz$`);
        pick = assets => { const a = assets.find(x => re.test(x.name)); if (!a) return []; if (fl.kind !== 'cuda') return [a]; const b = assets.find(x => rt.test(x.name)); return b ? [a, b] : []; };
        if (fl.kind === 'cuda') {
          if (fl.major && fl.major !== major) notes.push(`Your current copy uses CUDA ${fl.major}. The new one uses CUDA ${major}, which your NVIDIA driver (${env.driver}) supports.`);
          notes.push(`The CUDA ${major} runtime is downloaded with it, as llama.cpp's instructions say.`);
        }
      } else if (fl.kind === 'cuda') {
        const major = env.driver >= 580 ? 13 : 12;       // CUDA 13 builds need NVIDIA driver 580 or newer
        const re = new RegExp(`^llama-b\\d+-bin-win-cuda-${major}\\.\\d+-x64\\.zip$`), rt = new RegExp(`^cudart-llama-bin-win-cuda-${major}\\.\\d+-x64\\.zip$`);
        const dllsHere = current && !again && ['cudart64', 'cublas64', 'cublasLt64'].every(b => fs.existsSync(path.join(path.dirname(current), `${b}_${major}.dll`)));
        pick = assets => { const a = assets.find(x => re.test(x.name)); if (!a) return []; if (dllsHere) return [a]; const b = assets.find(x => rt.test(x.name)); return b ? [a, b] : []; };
        if (fl.major && fl.major !== major) notes.push(`Your current copy uses CUDA ${fl.major}. The new one uses CUDA ${major}${env.driver ? `, which your NVIDIA driver (${env.driver}) supports` : ''}.`);
        if (dllsHere) { carry = { from: path.dirname(current), files: ['cudart64', 'cublas64', 'cublasLt64'].map(b => `${b}_${major}.dll`) }; notes.push(`The CUDA ${major} libraries are copied from your current copy instead of downloaded again.`); }
        else notes.push(`The CUDA ${major} runtime is downloaded with it, as llama.cpp's instructions say.`);
      } else {
        const re = new RegExp(`^llama-b\\d+-bin-win-${fl.kind}-x64\\.zip$`); pick = assets => assets.filter(x => re.test(x.name)).slice(0, 1);
      }
      notes.unshift(MAC ? (env.arch === 'arm64' ? 'The build for Apple silicon, which uses its graphics part through Metal.' : 'The build for Intel Macs.') : `The ${fl.kind === 'cuda' ? 'CUDA' : fl.kind === 'vulkan' ? 'Vulkan' : 'CPU'} build, the same kind as ${current ? 'your current copy' : 'this computer can use'}.`);
    } else if (src.asset) pick = assets => src.asset(assets, env);
    else {                                                  // KoboldCpp: the same file as the installed one (CUDA, no CUDA, or old PC)
      pick = assets => {
        const exes = assets.filter(a => /\.exe$/i.test(a.name));
        let a = current && exes.find(x => x.name.toLowerCase() === path.basename(current).toLowerCase());
        if (!a && current) { let size = 0; try { size = fs.statSync(current).size; } catch { /* gone */ } a = exes.find(x => x.size === size); }
        if (!a) a = exes.find(x => x.name.toLowerCase() === (env.nvidia ? 'koboldcpp.exe' : 'koboldcpp-nocuda.exe'));
        return a ? [a] : [];
      };
    }
    let rel = null, files = [];
    for (const t of tags.slice(0, 1)) {
      rel = await release(src.repo, t.tag, a => pick(a).length > 0); files = pick(rel.assets);
      if (files.length) break;
    }
    if (!files.length && !again) {                          // the newest releases have no files yet: the newest one that has
      const list = await releaseList(src.repo);
      const best = list.filter(r => src.tag.test(r.tag) && pick(r.assets).length).sort((a, b) => cmp(nums(b.tag), nums(a.tag)))[0];
      if (best) { rel = best; files = pick(best.assets); notes.push(`The newest ${src.how === 'llama' ? 'build' : 'release'}, ${showTag(src, tags[0].tag)}, has no download for this computer yet, so this is ${showTag(src, best.tag)}, the newest one that has.`); }
    }
    if (!files.length) throw fail(`The newest ${m.name} release (${showTag(src, tags[0].tag)}) has no download for this computer yet.`, 404);
    if (current && !again && cmp(nums(rel.tag), nums(haveV)) <= 0 && src.how === 'llama') throw fail(`The newest llama.cpp build with a download for this computer (${rel.tag}) is not newer than yours.`, 409);
    if (src.how === 'single' && (!src.asset || !exeName)) exeName = files[0].name;
    if (files.some(f => /\.msi$|setup\.exe$|installer/i.test(f.name))) throw fail('That download is a setup program, which RoundHouse does not run.');
    const version = showTag(src, rel.tag);
    const target = again ? again.root : targetFor(id, src, version, current);
    const sums = rel.assets.filter(a => /^sha256sums(\.txt)?$/i.test(a.name) || files.some(f => a.name === `${f.name}.sha256`));
    const out = files.map(f => ({ name: f.name, size: f.size, url: f.url, sha256: f.digest && /^sha256:/.test(f.digest) ? f.digest.slice(7) : null,
      sums: (sums.find(s => s.name === `${f.name}.sha256`) || sums[0] || {}).url || null }));
    const checked = out.every(f => f.sha256 || f.sums);
    if (src.how === 'basalt') notes.push('Your settings files (basalt_config.json, api_keys.json) and the CUDA libraries in the current bin folder are copied across when the release does not include them.');
    if (src.notes) notes.push(...[].concat(src.notes));
    // what it needs of Windows itself (the Visual C++ runtime), when it is not there: installed first
    const needs = platform.WIN && !again ? NEEDS.steps(m.name, src, [], { vc: windows.vc() })[0] : null;
    if (needs) notes.unshift(`First: ${needs.say}`);
    // the libraries it needs from the distribution ("packages", lib/linux.js): installed first, as root, or by the person
    let packages = needs || null, terminal = null;
    if (LINUX && src.packages) {
      const s = await LX({ onPath: lin.onPath || platform.onPath, who: lin.who, has: lin.has, distro: lin.distro }).packages(m.name, src.packages);
      if (s && s.why) throw fail(s.why, 409);
      if (s && s.terminal) terminal = { say: s.say, cmd: s.terminal }; else if (s) { packages = { kind: 'packages', ...s }; notes.unshift(`First: ${s.say} (${s.cmd})`); }
    }
    // on macOS it is Apple's Command Line Tools, only on Apple silicon (llamafile's loader), and Apple's own window installs them
    if (MAC && src.packages && env.arch === 'arm64') {
      const s = MACH.packages(m.name, src.packages, lin.mac && lin.mac.tools !== undefined ? { tools: lin.mac.tools } : {});
      if (s && s.why) throw fail(s.why, 409);
      if (s) { packages = { kind: 'mac-tools', ...s }; notes.unshift(`First: ${s.say}`); }
    }
    if (UNIX && src.uv && !await (lin.uv || R.uvExe)()) notes.push('Its Python packages are installed with uv, which is not on this computer: its own installer (https://astral.sh/uv/install.sh) puts it in ~/.local/bin first.');
    // FFmpeg, for an engine that calls it and a computer that does not have it (lib/media.js)
    const media = again ? [] : MEDIA.steps(m, { os: LINUX ? 'linux' : MAC ? 'mac' : 'windows', arch: env.arch, runtime: runtimeDir(), onPath: lin.onPath || platform.onPath });
    for (const s of media) if (s.kind === 'fetch') notes.push(s.say);
    const verb = current ? 'update' : 'install';
    return { ...(packages ? { packages } : {}), ...(media.length ? { media } : {}), ...(terminal ? { terminal } : {}), engine: id, name: m.name, verb, tag: rel.tag, version, have: current ? showHave(src, haveV) : null, haveRaw: haveV, release: rel.url, files: out,
      total: out.reduce((a, f) => a + f.size, 0), target, exeName, current, carry, notes, checked, running: busy(id), targetExists: fs.existsSync(target), after: OC.planSay(id, current),
      checksum: checked ? 'Checked against the SHA-256 checksum published with the release on GitHub.' : 'This release publishes no checksum, so the download cannot be checked against one.' };
  }

  // ---- jobs ----
  const jobs = new Map(); let seq = 0;
  const currentJob = id => [...jobs.values()].reverse().find(j => j.engine === id && (!j.endedAt || Date.now() - j.endedAt < 10 * 60000));
  const jobView = j => (j ? { id: j.id, engine: j.engine, name: j.name, version: j.version, step: j.step, file: j.file, fileIndex: j.fileIndex, files: j.files, bytesDone: j.bytesDone,
    bytesTotal: j.bytesTotal, speed: j.speed || 0, message: j.message || null, error: j.error || null, result: j.result || null, startedAt: j.startedAt, endedAt: j.endedAt || null, kind: j.kind, dry: !!j.dry, lines: j.lines ? j.lines.slice(-6) : undefined, stepIndex: j.stepIndex, steps: j.steps, say: j.say || null, waiting: !!j.waiting, canShow: !!(j.waiting && j.windowPid), purpose: j.purpose || null, resumed: !!j.resumed, model: j.model || null, modelName: j.modelName || null } : null);
  const active = j => j && !j.endedAt;
  function newJob(id, name, kind, extra = {}) {
    const j = { id: String(++seq), engine: id, name, kind, step: 'starting', bytesDone: 0, bytesTotal: 0, startedAt: Date.now(), abort: new AbortController(), ...extra };
    jobs.set(j.id, j); for (const k of [...jobs.keys()]) if (jobs.size > 30) jobs.delete(k); return j;
  }
  const end = (j, step, extra = {}) => { Object.assign(j, extra, { step, endedAt: Date.now() }); };

  async function download(f, dest, j) {
    const r = await fetch(f.url, { headers: UA, redirect: 'follow', signal: j.abort.signal });
    if (!r.ok || !r.body) throw new Error(`The download of ${f.name} failed: ${f.https ? new URL(f.url).host : 'GitHub'} answered ${r.status}.`);
    if (f.https && r.redirected && !/^https:/i.test(r.url)) throw new Error(`${f.url} sent RoundHouse on to an address that is not https, so nothing was run.`);
    const hash = crypto.createHash('sha256'); const out = fs.createWriteStream(dest);
    let mark = { at: Date.now(), bytes: j.bytesDone };
    try {
      for await (const chunk of Readable.fromWeb(r.body)) {
        hash.update(chunk); j.bytesDone += chunk.length;
        if (Date.now() - mark.at > 1000) { j.speed = (j.bytesDone - mark.bytes) / ((Date.now() - mark.at) / 1000); mark = { at: Date.now(), bytes: j.bytesDone }; }
        if (!out.write(chunk)) await once(out, 'drain');
      }
    } finally { await new Promise(res => out.end(res)); }
    return hash.digest('hex');
  }
  async function expected(f) {
    if (f.sha256) return f.sha256.toLowerCase();
    if (!f.sums) return null;
    const r = await fetch(f.sums, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('The published checksum could not be read.');
    const text = await r.text();
    const line = text.split(/\r?\n/).find(l => l.includes(f.name)) || (text.trim().split(/\s+/).length <= 2 ? text : '');
    const hex = (line.match(/\b[a-f0-9]{64}\b/i) || [])[0];
    if (!hex) throw new Error(`The published checksums do not list ${f.name}.`);
    return hex.toLowerCase();
  }
  const tarExe = () => (platform.WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'unzip');
  const unzip = (zip, dir, j) => new Promise((res, rej) => {
    const args = platform.WIN ? ['-xf', zip, '-C', dir] : ['-q', '-o', zip, '-d', dir];
    const child = execFile(tarExe(), args, { windowsHide: true, timeout: 20 * 60000, maxBuffer: 8 << 20 }, (err, out, errOut) => (err ? rej(new Error(`The zip could not be unpacked: ${String(errOut || err.message).trim().split('\n').pop()}`)) : res()));
    j.abort.signal.addEventListener('abort', () => child.kill(), { once: true });
  });
  function findFile(dir, name, depth = 4) {
    let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    // on Linux and macOS a program may be a link to its versioned name (python3 -> python3.13)
    const isFile = d => d.isFile() || (UNIX && d.isSymbolicLink() && (() => { try { return fs.statSync(path.join(dir, d.name)).isFile(); } catch { return false; } })());
    const hit = list.find(d => isFile(d) && d.name.toLowerCase() === name.toLowerCase()); if (hit) return path.join(dir, hit.name);
    if (depth > 0) for (const d of list) if (d.isDirectory()) { const f = findFile(path.join(dir, d.name), name, depth - 1); if (f) return f; }
    return null;
  }
  // A new copy is accepted only if it answers --version (or, without a version command, --help).
  async function tryIt(m, exe) {
    if (Array.isArray(m.version)) { const v = await ctx.engines.version(m, exe); if (v) return v; }
    const r = await ctx.engines.run(exe, ['--help'], path.dirname(exe), 30000);
    return r.failed || !r.text.trim() ? null : '';
  }
  // keep: why the copy it replaces must never be removed by itself ('lacking': it has files the new one does not;
  // 'settings': it holds the user's settings, which the new one did not take over)
  function switchTo(id, exe, haveVersion, { keep = null } = {}) {
    const E = ctx.config.engines; const s = settings();
    const m = ctx.manifestOf(id); const configured = !!(E[id] && E[id].exe);
    const now = m && ctx.engines.resolveExe(m, E[id] || {});
    s.history = s.history || {};
    if (now && !ctx.platform.samePath(now, exe)) s.history[id] = [{ exe: configured ? E[id].exe : now, configured, version: haveVersion || null, at: Date.now(), ...(keep ? { keep } : {}) }, ...(s.history[id] || []).filter(h => !ctx.platform.samePath(h.exe, exe))].slice(0, 5);
    E[id] = { ...(E[id] || {}), exe }; ctx.saveConfig();
    ctx.engines.forgetDetect(id, exe); ctx.services.forgetAddress(id); vcache.delete(id);
  }

  // what this Windows has: the Visual C++ runtime and winget (tests say so themselves)
  const windows = { vc: NEEDS.hasVc, winget: () => platform.onPath('winget'), ...(ctx.windows || {}) };
  const R = require('./updates/recipes')({ ctx, platform, fail, gh, download, expected, end, DIR, runtimeDir, switchTo, linux: lin, windows, prove, note: (id, exe) => RP.note(id, exe) });
  const isWithin = (dir, p) => { const d = platform.pathKey(path.resolve(dir)), x = platform.pathKey(path.resolve(p)); return x === d || x.startsWith(d + path.sep); };
  const cleanupFeature = () => ctx.features().find(f => f.name === 'cleanup');
  // where an update of an engine puts its versions: the folders that hold them, and where the program sits inside one
  // (a plug-in's update layout, <version>\venv\Scripts\vllm.exe), for the Clean up page's list of old copies
  function layoutOf(id) {
    const src = SOURCES[id]; if (!src) return null;
    const parents = [], exeRels = [];
    if (canInstallHere(src) || INSTALLS.has(src.how)) parents.push(path.join(runtimeDir(), src.folder || id));
    if (src.how === 'basalt') { const cur = ((ctx.config.engines || {})[id] || {}).exe; if (cur) parents.push(path.dirname(path.dirname(path.dirname(path.resolve(platform.expand(cur)))))); }
    const u = src.update;
    if (u && typeof u.exe === 'string' && typeof u.dir === 'string' && /\/\{version\}$/.test(u.dir) && u.exe.startsWith(`${u.dir}/`)) {
      parents.push(path.resolve(u.dir.replace(/\/\{version\}$/, '').replace('{runtime}', runtimeDir())));
      exeRels.push(u.exe.slice(u.dir.length + 1));
    }
    return { parents, exeRels };
  }
  const OC = require('./updates/oldcopies')({ ctx, platform, settings, runtimeDir, proof, layoutOf,
    remover: dir => { const c = cleanupFeature(); return c && c.removeSafely ? c.removeSafely(dir) : { ok: false, why: 'Clean up is not loaded' }; },
    processTable: async () => { if (MAC) return MACH.programs(); const c = cleanupFeature(); return c && c.processes ? c.processes() : null; },
    // a start can be tied to one copy only for an engine RoundHouse starts as a program of its own
    tied: id => { const m = ctx.manifestOf(id); return !!(m && m.kind !== 'service'); },
    jobActive: id => active(currentJob(id)), nameOf: id => { const m = ctx.manifestOf(id); return m ? m.name : id; },
    verOf: (id, v) => (SOURCES[id] ? showHave(SOURCES[id], v) || v : v) });
  // ---- Repair (lib/features/updates/repair.js) ----
  // the release a copy came from: its folder is named after it ("b13584", "0.7.2")
  function againOf(id, exe) {
    const src = SOURCES[id]; const base = path.join(runtimeDir(), src.folder || id); const name = path.relative(base, path.resolve(exe)).split(path.sep)[0];
    if (!isWithin(base, exe) || !name || name.startsWith('..') || path.join(base, name) === path.resolve(exe)) throw fail('RoundHouse cannot tell which release this copy came from. Install the newest one instead.', 409);
    const hit = tagsOf(src).find(t => showTag(src, t.tag) === name || t.tag === name || (src.dirName && src.dirName(showTag(src, t.tag)) === name));
    return { exe, root: path.join(base, name), name, tags: hit ? [hit] : null };
  }
  const RP = require('./updates/repair')({ ctx, platform, R, OC, FILE: path.join(DIR, 'installed.json'), fail, runtimeDir, isWithin, newJob, end, jobView, active, currentJob, busy, prove, windows, download: {
    can: id => !!(SOURCES[id] && canInstallHere(SOURCES[id])),
    async plan(id, exe) {
      await check(); const a = againOf(id, exe);
      // older than the releases the feed still lists: asked for by the names a tag can have
      for (const tag of a.tags ? [] : [a.name, `v${a.name}`]) { if (!SOURCES[id].tag.test(tag)) continue; const r = await release(SOURCES[id].repo, tag); if (r.assets.length) { a.tags = [{ tag }]; break; } }
      if (!a.tags) throw fail(`The release this copy came from (${a.name}) is not on GitHub any more. Move ${a.root} away, then install the newest one.`, 404);
      return plan(id, a);
    },
    async run(j, p, m, putBack) {
      const tmp = path.join(DIR, 'tmp', `${p.engine}-${j.id}`), staging = path.join(tmp, 'fresh');
      const { root } = await unpackRelease(j, p, tmp, staging);
      if (busy(m.id)) throw new Error(`A model was started on ${m.name} meanwhile. Stop it, then repair again.`);
      j.step = 'running'; const n = putBack(root, p.target); j.message = `Put back ${n} file${n === 1 ? '' : 's'}.`;
      if (OC.readMarker && fs.existsSync(path.join(p.target, OC.MARKER))) await OC.seal(p.target, p.engine, p.version);
    } } });
  // after a switch to a new copy: what the setting removes now, for the job's result and its message
  async function oldAfterSwitch(id) {
    try { const r = await OC.apply(id, { inJob: true }); const say = OC.say(r); return { old: { removed: r.removed, freed: r.freed, waiting: r.waiting, busy: r.busy, partial: r.partial, kept: r.kept }, ...(say ? { oldSay: say } : {}) }; }
    catch (e) { return { oldSay: `Old copies were not looked at, so none was removed: ${e.message}` }; }
  }
  // Basalt: the user's settings files in the copy it replaces that the new copy does not have as they are (a release that
  // ships its own basalt_config.json keeps it, and the user's stays only in the old copy)
  function settingsLeftBehind(oldRoot, newRoot) {
    let names = []; try { names = fs.readdirSync(oldRoot).filter(n => /^(basalt_config|api_keys)[\w.-]*\.json$/i.test(n)); } catch { return false; }
    return names.some(n => { try { return !fs.readFileSync(path.join(oldRoot, n)).equals(fs.readFileSync(path.join(newRoot, n))); } catch { return true; } });
  }
  // an engine that is not installed and has install steps in its plug-in, which a GitHub download cannot do instead
  const byRecipe = async (id, m) => { if (!R.recipeOf(m)) return false; const src = SOURCES[id]; if (!src || !canInstallHere(src)) return true;
    if ((await ctx.installed(m, 3000)).found) return false;
    try { await plan(id); return false; } catch { return true; } };
  // ---- one-click updates for engines RoundHouse cannot download itself (sources.js "update") ----
  const stepsUpdate = (src, id) => !!(src && src.update && Array.isArray(src.update.steps) && (platform.WIN || src.update.steps.every(st => OCR.KINDS_ON[LINUX ? 'linux' : 'mac'].has(OCR.kindOf(st))))
    && (src.update.needs !== 'env' || ((vcache.get(id) || {}).env)));
  async function updatable(id, m) {
    const src = SOURCES[id]; if (!src || !src.update || canInstallHere(src)) return false;
    const ins = await ctx.installed(m, 3000); if (!ins.found) return false;
    const v = await view(id, src, m, 3000); return !!(v.newer && v.via === 'update');
  }
  async function updatePlan(id, m) {
    const src = SOURCES[id]; const u = src.update;
    const ins = await ctx.installed(m, 3000); const c = vcache.get(id) || {};
    const t = tagsOf(src)[0]; if (!t) throw fail(`No release of ${m.name} was found on GitHub.`, 404);
    const version = showTag(src, t.tag); const vars = { version, tag: t.tag, current: ins.exe, env: c.env || null };
    if (u.asset) {
      const rel = await release(src.repo, t.tag); const re = new RegExp(u.asset, 'i'); const a = rel.assets.find(x => re.test(x.name));
      if (!a) throw fail(`${m.name} ${version} has no download for this computer yet.`, 404);
      Object.assign(vars, { asset: a.url, assetName: a.name });
    }
    const p = await R.plan(m, 'install', { list: u.steps, vars, verb: 'update', exe: u.exe || null, copyDir: (u.exe && u.dir) || null, notes: u.note ? [u.note] : [] });
    if (p.exe && ctx.platform.samePath(p.exe, ins.exe)) throw fail(`${m.name} ${version} is already the copy in use.`, 409);
    // an update in place has no old copy: nothing is removed and nothing is promised
    return { ...p, update: true, version, have: showHave(src, c.v) || null, haveRaw: c.v || null, current: ins.exe, release: t.url || null, running: busy(id), inPlace: !p.exe, after: p.exe ? OC.planSay(id, ins.exe) : null };
  }
  // the steps, then the same checks as a downloaded update; a new copy is switched to only when it passes them
  async function runUpdate(j, p, m) {
    try {
      // the new copy's own folder, made here with its marker before the steps fill it, so even a copy whose steps
      // failed halfway is known as RoundHouse's (only a folder that is not there yet, and that holds the new program)
      if (p.exe && p.copyDir && !fs.existsSync(p.copyDir) && isWithin(p.copyDir, p.exe)) { fs.mkdirSync(p.copyDir, { recursive: true }); OC.mark(p.copyDir, m.id, p.version); }
      const warnings = await R.runSteps(j, p);
      j.step = 'testing'; j.say = null; j.message = 'Checking the new version…';
      let exe = p.current;
      if (p.exe) {
        if (!fs.existsSync(p.exe)) throw new Error(`The update steps finished, but ${p.exe} is not there, so RoundHouse kept using the current copy.`);
        if (await tryIt(m, p.exe) == null) throw new Error(`The new copy of ${m.name} did not start when asked for its version, so RoundHouse kept using the current one. ${(s => (s ? `${s} ` : ''))(await MACH.signature(p.exe, m.name))}It is in ${path.dirname(p.exe)}.`);
        const lack = ctx.engines.missing(m, p.exe);
        if (lack) throw new Error(`The new copy of ${m.name} is not complete, so RoundHouse kept using the current one. ${lack.why}`);
        if (m.detect) { const d = await ctx.engines.detect(m, p.exe, true); if (!d.ok) throw new Error(`The new copy of ${m.name} did not pass its check, so RoundHouse kept using the current one. ${ctx.engines.detectProblem(m, d) || ''} It is in ${path.dirname(p.exe)}.`.replace(/\s+/g, ' ').trim()); }
        j.message = 'Checking that the new version is complete. A first run can take a few minutes…';
        const v = await prove(m, p.exe); warnings.push(...v.warnings);
        if (!v.ok) throw new Error(`The new copy of ${m.name} did not pass its check, so RoundHouse ${ctx.engines.resolveExe(m, (ctx.config.engines || {})[m.id] || {}) ? 'kept using the current one' : 'does not use it'}. ${v.why} It is in ${path.dirname(p.exe)}.`);
        // the files the new copy holds now, so the setting may remove it one day only if nothing was added to it
        if (p.copyDir) await OC.seal(p.copyDir, m.id, p.version);
        if (busy(m.id)) throw new Error(`A model was started on ${m.name} meanwhile. The new copy is ready in ${path.dirname(p.exe)}. Stop the model and update again to switch.`);
        j.step = 'switching'; switchTo(m.id, p.exe, p.haveRaw); exe = p.exe;
        j.old = await oldAfterSwitch(m.id);
      } else {
        ctx.engines.forgetDetect(m.id); IC.forget(m.id); vcache.delete(m.id);
        const ins = await ctx.installed(m, 120000);
        if (!ins.found) throw new Error(`The update finished, but ${m.name} does not pass its check now. ${ins.problem || ''}`.trim());
        const v = await prove(m, ins.exe); warnings.push(...v.warnings);
        if (!v.ok) throw new Error(`The update finished, but ${m.name} does not pass its check now. ${v.why} Press Repair on its card, or try again.`);
        exe = ins.exe;
      }
      vcache.delete(m.id);
      const now = await versionOf(m.id, SOURCES[m.id], m, exe).catch(() => ({}));
      end(j, 'done', { result: { exe, version: p.version, reported: now && now.v ? now.v : null, warnings, ...(j.old || {}) } });
    } catch (e) {
      const cancelled = j.abort.signal.aborted || e.message === 'cancelled';
      end(j, cancelled ? 'cancelled' : 'failed', { error: cancelled ? null : e.message });
    } finally { fs.rmSync(path.join(DIR, 'tmp', `${m.id}-${j.id}`), { recursive: true, force: true }); }
  }

  const ALL = require('./updates/all')({ ctx, summary: w => summary(w), planFor: id => planFor(id), install: (id, o) => install(id, o), currentJob, active, busy, fail });
  async function planFor(id) {
    const m = ctx.manifestOf(id); if (!m) throw fail('Unknown engine.', 404);
    if (await updatable(id, m)) return updatePlan(id, m);
    if (await byRecipe(id, m)) { if ((await ctx.installed(m, 3000)).found) throw fail(`${m.name} is already installed.`, 409); return R.plan(m); }
    return plan(id);
  }

  async function install(id, { dry = false } = {}) {
    const src = SOURCES[id]; const m = ctx.manifestOf(id);
    if (!m) throw fail('Unknown engine.', 404);
    if (active(currentJob(id))) throw fail(`${m.name} is already being installed.`, 409);
    if (!dry) { const ins = await ctx.installed(m, 3000); if (ins.incomplete) throw fail(`${m.name} is installed already, but not complete. Press Repair on its card.`, 409); }
    // Strata brings its own updater; its one-click install is only for a computer without it
    if (src && src.how === 'strata' && (await ctx.installed(m, 3000)).found) return strata(m, dry);
    if (await updatable(id, m)) {
      const p = await updatePlan(id, m);
      if (p.running) throw fail(`A model is running on ${m.name}. Stop it first, then update ${m.name}.`, 409);
      if (dry) return { dry: true, plan: p, steps: p.steps.map(x => x.say) };
      const j = newJob(id, m.name, 'recipe', { steps: p.steps.length, stepIndex: 0, lines: [], version: p.version, purpose: 'update' });
      runUpdate(j, p, m).catch(e => end(j, 'failed', { error: e.message }));
      return { job: jobView(j) };
    }
    if (await byRecipe(id, m)) {
      const p = await planFor(id);
      if (p.terminal && !dry) throw fail(`${p.terminal.say} Run this once in a terminal, then press Install again: ${p.terminal.cmd}`, 409);
      if (dry) return { dry: true, plan: p, steps: p.steps.map(x => x.say) };
      // an install into a copy of its own (install.auto "copy"): checked, marked and switched to like an update
      if (p.copyDir && p.exe) {
        const j = newJob(id, m.name, 'recipe', { steps: p.steps.length, stepIndex: 0, lines: [], version: p.version, purpose: 'install' });
        runUpdate(j, p, m).catch(e => end(j, 'failed', { error: e.message }));
        return { job: jobView(j) };
      }
      const j = newJob(id, m.name, 'recipe', { steps: p.steps.length, stepIndex: 0, lines: [] });
      R.run(j, p, m).catch(e => end(j, 'failed', { error: e.message }));
      return { job: jobView(j) };
    }
    if (!src) throw fail('Unknown engine.', 404);
    if (src.how === 'strata') return strata(m, dry);
    const p = await plan(id);
    if (p.terminal && !dry) throw fail(`${p.terminal.say} Run this once in a terminal, then press Install again: ${p.terminal.cmd}`, 409);
    if (p.running) throw fail(`A model is running on ${m.name}. Stop it first, then ${p.verb} ${m.name}.`, 409);
    if (dry) {
      return { dry: true, plan: p, steps: [
        p.targetExists ? `${p.target} is already there, so nothing is downloaded: it would be tried and used.` : `Download ${p.files.map(f => `${f.name} (${(f.size / 1e6).toFixed(0)} MB)`).join(' and ')} from ${src.repo} to a temporary folder.`,
        p.checked ? 'Check each file against the SHA-256 checksum published on GitHub.' : 'There is no published checksum to check against.',
        `Unpack into ${p.target}${p.carry ? `, with ${p.carry.files.join(', ')} copied from ${p.carry.from}` : ''}.`,
        `Run ${p.exeName} --version to make sure it starts.`,
        p.current ? `Switch ${m.name} from ${p.current} to the new copy. ${p.after || 'The old copy stays where it is.'}` : `Set ${m.name}'s location to the new copy.`] };
    }
    const j = newJob(id, m.name, 'install', { version: p.version, bytesTotal: p.targetExists ? 0 : p.total, files: p.files.length, fileIndex: 0 });
    runInstall(j, p, m, src).catch(e => end(j, 'failed', { error: e.message }));
    return { job: jobView(j) };
  }

  // The folder the new copy was unpacked to, and the matching folder of the copy it replaces: where the program sits at
  // the same place inside both (Basalt's bin\basalt.exe), else each program's own folder.
  function rootsOf(p, newExe) {
    const rel = path.relative(p.target, newExe), cur = path.resolve(p.current);
    const same = cur.toLowerCase().endsWith((path.sep + rel).toLowerCase());
    return { old: same ? cur.slice(0, cur.length - rel.length - 1) : path.dirname(cur), now: same ? p.target : path.dirname(newExe) };
  }
  // After an install, before the switch: what the copy it replaces has next to it that the new one lacks (a Python
  // environment, DLLs, settings, a models folder), and what the engine's own check ("check" in the plug-in) says on the
  // new copy compared with the old one. Each finding is one plain sentence; none of them stops the switch.
  const NOT_NEEDED = /\.(log|tmp|bak|old|orig|partial)$|\.bak[-.\d]|\.pre-|^~|^(\.git|\.cache|__pycache__|logs?|tmp|temp)$/i;
  const lastLine = t => String(t || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || 'no output';
  async function afterInstall(m, p, newExe) {
    const warnings = []; let lacking = false;
    if (p.current && fs.existsSync(p.current)) {
      const { old, now } = rootsOf(p, newExe);
      const list = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
      // a versioned DLL the new copy has in another version (cudart64_12.dll -> cudart64_13.dll) counts as there
      const base = n => n.toLowerCase().replace(/_\d+(\.dll)$/, '$1');
      const have = new Set(list(now).flatMap(d => [d.name.toLowerCase(), base(d.name)]));
      // a program kept in a general folder (Downloads): only its DLLs can be its own
      const shared = [os.homedir(), path.join(os.homedir(), 'Downloads'), path.join(os.homedir(), 'Desktop')].some(d => platform.samePath(d, old)) || list(old).length > 80;
      // a release that moved its package list to pyproject.toml (Basalt 0.8.0) no longer needs requirements.txt
      const replaced = n => /^requirements\.txt$/i.test(n) && (have.has('pyproject.toml') || have.has('uv.lock'));
      const lack = list(old).filter(d => !replaced(d.name) && !have.has(d.name.toLowerCase()) && !have.has(base(d.name)) && !NOT_NEEDED.test(d.name) && !platform.samePath(path.join(old, d.name), p.current) && (!shared || /\.dll$/i.test(d.name)))
        .map(d => `${d.name}${d.isDirectory() || d.isSymbolicLink() ? ' (folder)' : ''}`);
      const progOld = path.dirname(path.resolve(p.current)), progNew = path.dirname(newExe);
      if (!platform.samePath(progOld, old)) {
        const hasDll = new Set(list(progNew).flatMap(d => [d.name.toLowerCase(), base(d.name)]));
        for (const d of list(progOld)) if (/\.dll$/i.test(d.name) && !hasDll.has(d.name.toLowerCase()) && !hasDll.has(base(d.name))) lack.push(path.join(path.relative(old, progOld), d.name));
      }
      if (lack.length) {
        const one = lack.length === 1; lacking = true;
        warnings.push(`The copy it replaces has ${one ? 'this' : 'these'} next to it, which the new one does not: ${lack.slice(0, 12).join(', ')}${lack.length > 12 ? ` and ${lack.length - 12} more` : ''}. If ${m.name} needs ${one ? 'it' : 'them'}, copy ${one ? 'it' : 'them'} from ${old} to ${now}. RoundHouse keeps that copy, whatever Old engine versions says, until you remove it under Clean up.`);
      }
    }
    if (m.check && Array.isArray(m.check.command) && m.check.command.length) {
      const E = ctx.engines;
      const words = m.check.command.slice(1).filter(a => !/\{exe/.test(a)).join(' ');
      const runCheck = exe => { const [prog, ...args] = m.check.command.map(a => E.fill(a, E.exeVars(exe))); return E.run(E.programOf(prog), args, path.dirname(exe), Math.max(5, +m.check.timeoutSec || 60) * 1000, E.helperEnv(m, exe)); };
      const norm = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\d+(?:[.,]\d+)*/g, '#').replace(/\s+/g, ' ').trim();
      const fresh = await runCheck(newExe);
      if (fresh.code !== 0) warnings.push(`Its own check (${words}) did not pass on the new copy: ${lastLine(fresh.text)}`);
      else if (p.current && fs.existsSync(p.current)) {
        const before = await runCheck(p.current);
        const seen = new Set(fresh.text.split(/\r?\n/).map(norm));
        const lost = before.code === 0 ? before.text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !seen.has(norm(s))).slice(0, 4) : [];
        if (lost.length) warnings.push(`Its own check (${words}) said this about the copy it replaces, and does not say it about the new one: ${lost.join(' / ')}`);
      }
    }
    return { warnings, lacking };
  }

  // A release's files downloaded, checked against their checksums and unpacked into staging: { root, found }, the folder
  // that is the copy and the program in it. For an install, and for a Repair of the same release.
  async function unpackRelease(j, p, tmp, staging) {
    fs.mkdirSync(tmp, { recursive: true });
    for (const [i, f] of p.files.entries()) {
      if (j.abort.signal.aborted) throw new Error('cancelled');
      Object.assign(j, { step: 'downloading', file: f.name, fileIndex: i });
      const got = await download(f, path.join(tmp, f.name), j);
      j.step = 'verifying';
      const want = await expected(f);
      if (want && want !== got) throw new Error(`${f.name} does not match its published checksum, so it was not used. Try again later.`);
      j.verified = (j.verified || 0) + (want ? 1 : 0);
    }
    j.step = 'unpacking';
    fs.rmSync(staging, { recursive: true, force: true }); fs.mkdirSync(staging, { recursive: true });
    for (const f of p.files) {
      const file = path.join(tmp, f.name);
      if (UNIX && isArchive(f.name)) {                 // each in a folder of its own, then together: an archive that holds one folder is what is in it
        const part = path.join(staging, '.part'); await unpack(file, part, { signal: j.abort.signal });
        const in1 = fs.readdirSync(part, { withFileTypes: true }); const only = in1.length === 1 && in1[0].isDirectory() ? path.join(part, in1[0].name) : part;
        merge(only, staging); fs.rmSync(part, { recursive: true, force: true });
      } else if (/\.zip$/i.test(f.name)) await unzip(file, staging, j);
      else fs.copyFileSync(file, path.join(staging, p.exeName));
    }
    if (j.abort.signal.aborted) throw new Error('cancelled');
    // a zip that holds one folder: that folder is the copy
    const top = fs.readdirSync(staging, { withFileTypes: true });
    const root = !UNIX && top.length === 1 && top[0].isDirectory() ? path.join(staging, top[0].name) : staging;
    const found = findFile(root, p.exeName);
    if (!found) throw new Error(`The download does not contain ${p.exeName}, so nothing was changed.`);
    if (UNIX) fs.chmodSync(found, 0o755);
    return { root, found };
  }

  async function runInstall(j, p, m, src) {
    const tmp = path.join(DIR, 'tmp', `${p.engine}-${j.id}`);
    const staging = `${p.target}.partial`;
    let made = false;
    try {
      let newExe;
      if (p.packages) { j.step = 'running'; j.say = p.packages.say; await R.step(j, p.packages); j.say = null; }
      for (const s of p.media || []) { Object.assign(j, { step: 'running', say: s.say }); await R.step(j, s); }
      if (p.media) Object.assign(j, { say: null, message: null, bytesDone: 0 });
      if (p.targetExists) newExe = findFile(p.target, p.exeName);
      if (p.targetExists && !newExe) throw new Error(`${p.target} is already there but does not hold ${p.exeName}. Move it away and try again.`);
      if (!newExe) {
        made = true;
        const { root, found } = await unpackRelease(j, p, tmp, staging);
        if (p.carry) for (const f of p.carry.files) fs.copyFileSync(path.join(p.carry.from, f), path.join(path.dirname(found), f));
        // the marker that says RoundHouse made this copy, so the "Old engine versions" setting may remove it one day
        OC.mark(root, p.engine, p.version, path.basename(p.target));
        if (src.how === 'basalt' && p.current) {          // what the old copy has that the release does not: CUDA libraries and the user's settings
          const oldBin = path.dirname(p.current), oldRoot = path.dirname(oldBin), newBin = path.dirname(found), newRoot = path.dirname(newBin);
          for (const f of fs.readdirSync(oldBin)) if (/\.dll$/i.test(f) && !fs.existsSync(path.join(newBin, f))) fs.copyFileSync(path.join(oldBin, f), path.join(newBin, f));
          for (const f of fs.readdirSync(oldRoot)) if (/^(basalt_config|api_keys)[\w.-]*\.json$/i.test(f) && !fs.existsSync(path.join(newRoot, f))) fs.copyFileSync(path.join(oldRoot, f), path.join(newRoot, f));
        }
        fs.mkdirSync(path.dirname(p.target), { recursive: true });
        fs.renameSync(root, p.target);
        if (root !== staging) fs.rmSync(staging, { recursive: true, force: true });
        newExe = path.join(p.target, path.relative(root, found));
      }
      j.step = 'testing';
      const v = await tryIt(m, newExe);
      if (v == null) throw new Error(`The new copy of ${m.name} did not start when asked for its version, so RoundHouse kept using the current one. ${await MACH.signature(newExe, m.name) || ''}`.trim());
      // the plug-in's own checks, on the new copy: what it needs beside the program ("requires") and its "detect" command.
      // A missing Python environment (.venv) is not in any release download (Basalt runs its server from <version>\.venv):
      // it is made here from what the release pins, with the same Python as the copy it replaces, on every try, so a
      // retry over an already unpacked copy repairs it too.
      let lack = ctx.engines.missing(m, newExe);
      const venvDir = lack && pyenv.venvRootOf(lack.path);
      if (venvDir && pyenv.canSetUp(venvDir)) {
        j.step = 'python'; j.message = 'Setting up its Python packages…';
        const roots = p.current ? rootsOf(p, newExe) : null;
        if (UNIX && src.uv && !await R.uvExe()) { await R.step(j, R.uvStep()); j.step = 'python'; }
        try { const r = await pyenv.setUp(venvDir, { ...(UNIX ? { uv: await R.uvExe() } : {}), oldRoot: roots && roots.old, log: line => { j.lines = (j.lines || []).concat(String(line).split('\n')).slice(-40); } }); j.python = r.how; }
        catch (e) { throw new Error(`${m.name} ${p.version} is unpacked in ${p.target}, but its Python packages could not be installed: ${e.message} RoundHouse kept using the current copy.`); }
        lack = ctx.engines.missing(m, newExe);
      }
      if (lack) throw new Error(`The new copy of ${m.name} is not complete, so RoundHouse kept using the current one. ${lack.why} The new copy is in ${p.target}.`);
      if (m.detect) {
        const d = await ctx.engines.detect(m, newExe, true);
        if (!d.ok) throw new Error(`The new copy of ${m.name} did not pass its check, so RoundHouse kept using the current one. ${ctx.engines.detectProblem(m, d) || ''} The new copy is in ${p.target}.`.replace(/\s+/g, ' '));
      }
      // and the program itself runs, with what its own list of packages names (spec section 38)
      j.message = 'Checking that it is complete…';
      const whole = await prove(m, newExe);
      if (!whole.ok) throw new Error(`The new copy of ${m.name} did not pass its check, so RoundHouse ${p.current ? 'kept using the current one' : 'does not use it'}. ${whole.why} The new copy is in ${p.target}.`);
      const { warnings, lacking } = await afterInstall(m, p, newExe); warnings.push(...whole.warnings);
      // the files the new copy holds now (an earlier try that made the folder marked it), so the setting may remove it
      // one day only if nothing was added to it since
      j.message = 'Noting what the new copy holds…';
      await OC.seal(p.target, p.engine, p.version);
      // the copy it replaces stays for good when it has what the new one lacks, or Basalt settings it did not take over
      const keep = lacking ? 'lacking' : src.how === 'basalt' && p.current && settingsLeftBehind(path.dirname(path.dirname(path.resolve(p.current))), path.dirname(path.dirname(newExe))) ? 'settings' : null;
      if (busy(p.engine)) throw new Error(`A model was started on ${m.name} meanwhile. The new copy is ready in ${p.target}. Stop the model and install again to switch.`);
      j.step = 'switching';
      switchTo(p.engine, newExe, p.current ? p.haveRaw || p.have : null, { keep });
      // only now, with the new copy checked and in use: the old copies the setting says to remove
      const old = await oldAfterSwitch(p.engine);
      end(j, 'done', { result: { exe: newExe, version: p.version, reported: v || null, target: p.target, verified: j.verified || 0, files: p.files.length, bytes: j.bytesDone, warnings, ...old } });
      made = false;
    } catch (e) {
      const cancelled = j.abort.signal.aborted || e.message === 'cancelled' || e.name === 'AbortError';
      end(j, cancelled ? 'cancelled' : 'failed', { error: cancelled ? null : e.message });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      if (made) { fs.rmSync(staging, { recursive: true, force: true }); }
    }
  }

  // Strata updates itself (`strata update`). The dry run is its own read-only `update --check`.
  async function strata(m, dry) {
    const ins = await ctx.installed(m, 5000);
    if (!ins.found) throw fail('Strata is not installed.');
    const script = path.join(path.dirname(ins.exe), '..', 'strata.py');
    if (dry) {
      const r = await ctx.engines.run(ins.exe, [script, 'update', '--check', '--output', 'json'], path.dirname(ins.exe), 120000);
      let j = null; try { j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); } catch { /* not JSON */ }
      if (!j) throw fail(`Strata's update check did not answer: ${r.text.trim().split('\n').pop() || r.error}`, 502);
      const parts = [j.control && ['Strata Control', j.control], ...(j.shape_engines || []).map(s => [`The ${s.title} engine`, s]), j.engine && j.engine.status !== 'not-used' && ['The Strata engine', { ...j.engine, installed: j.engine.installed, offered: j.engine.offered && j.engine.offered.version }]].filter(Boolean);
      const steps = parts.map(([n, s]) => (s.status === 'current' ? `${n} ${s.installed} is up to date.` : `${n}: ${s.installed || 'not installed'} would become ${s.offered}${s.download_bytes ? ` (${(s.download_bytes / 1e6).toFixed(0)} MB)` : ''}.`));
      const changes = parts.filter(([, s]) => s.status !== 'current').length;
      return { dry: true, changes, steps: steps.length ? steps : ['Strata says there is nothing to update.'], strata: j };
    }
    if (busy(m.id)) throw fail('A model is running on Strata. Stop it first, then update Strata.', 409);
    const j = newJob(m.id, m.name, 'strata', { lines: [] });
    j.step = 'updating'; j.message = 'Strata is updating itself…';
    const child = spawn(ins.exe, [script, 'update', '--yes', '--output', 'jsonl'], { cwd: path.dirname(ins.exe), windowsHide: true });
    let buf = '';
    const take = chunk => { buf += chunk; const ls = buf.split(/\r?\n/); buf = ls.pop();
      for (const l of ls.map(s => s.trim()).filter(Boolean)) {
        let o = null; try { o = JSON.parse(l); } catch { /* plain text */ }
        const text = o ? (o.message || o.text || o.status || o.event || '') : l;
        if (o && +o.total > 0 && o.done != null) { j.bytesTotal = +o.total; j.bytesDone = +o.done; }
        if (text) { j.message = String(text).slice(0, 200); j.lines.push(j.message); if (j.lines.length > 200) j.lines.shift(); }
      } };
    child.stdout.on('data', c => take(c.toString('utf8'))); child.stderr.on('data', c => take(c.toString('utf8')));
    j.abort.signal.addEventListener('abort', () => platform.killTree ? platform.killTree(child.pid) : child.kill(), { once: true });
    child.on('error', e => end(j, 'failed', { error: e.message }));
    child.on('close', async code => {
      vcache.delete(m.id); ctx.engines.forgetDetect(m.id); IC.forget(m.id);
      if (j.abort.signal.aborted) return end(j, 'cancelled');
      if (code !== 0) return end(j, 'failed', { error: j.message || `Strata's updater stopped with code ${code}.` });
      j.step = 'testing';
      const warnings = await afterInstall(m, { current: null }, ins.exe).then(r => r.warnings).catch(() => []);     // its own check, on the updated copy
      const said = j.message; j.message = 'Checking that it is complete…';
      const v = await prove(m, ins.exe).catch(e => ({ ok: false, why: e.message, warnings: [] })); warnings.push(...v.warnings);
      if (!v.ok) return end(j, 'failed', { error: `Strata's updater finished, but Strata does not pass its check now. ${v.why} Run the update again, or Repair on its card.` });
      end(j, 'done', { message: said, result: { message: said, warnings } });
    });
    return { job: jobView(j) };
  }

  async function usePrevious(id) {
    const m = ctx.manifestOf(id); const s = settings(); const list = (s.history || {})[id] || [];
    if (!m || !list.length) throw fail('There is no previous version to go back to.', 404);
    if (busy(id)) throw fail(`A model is running on ${m.name}. Stop it first, then switch versions.`, 409);
    if (active(currentJob(id))) throw fail(`${m.name} is being installed right now.`, 409);
    const h = list[0];
    if (!fs.existsSync(ctx.platform.expand(h.exe))) { s.history[id] = list.slice(1); ctx.saveConfig(); throw fail(`The previous copy is no longer at ${h.exe}.`, 410); }
    // the copy to go back to proves itself first; one that is no longer complete is not switched to
    const old = ctx.platform.expand(h.exe); let warning = null;
    const lack = ctx.engines.missing ? ctx.engines.missing(m, old) : null; if (lack) throw fail(`The previous copy of ${m.name} is not complete any more, so RoundHouse kept using the current one. ${lack.why}`, 409);
    if (ctx.prove || ctx.engines.run) {
      const r = ctx.prove ? null : await IC.check(m, old, { force: true, wake: true }); const v = r ? IC.verdict(m, old, r) : { block: false };
      if (v.block) throw fail(`The previous copy of ${m.name} is not complete any more, so RoundHouse kept using the current one. ${v.problem}`, 409);
      warning = v.warning || null;
    }
    const E = ctx.config.engines; const nowExe = ctx.engines.resolveExe(m, E[id] || {}); const nowConfigured = !!(E[id] && E[id].exe);
    const nowV = (vcache.get(id) || {}).v || null;
    s.history[id] = [{ exe: nowConfigured ? E[id].exe : nowExe, configured: nowConfigured, version: nowV, at: Date.now() }, ...list.slice(1)].slice(0, 5);
    if (h.configured) E[id] = { ...(E[id] || {}), exe: h.exe };
    else if (E[id]) { delete E[id].exe; if (!Object.keys(E[id]).length) delete E[id]; }
    ctx.saveConfig(); ctx.engines.forgetDetect(id); ctx.services.forgetAddress(id); vcache.delete(id);
    return { engine: id, exe: h.exe, version: h.version, ...(warning ? { warning } : {}) };
  }

  let timer = null, oldTimer = null;
  const autoCheck = () => { if (settings().auto !== false) check().then(() => resolveInstallable()).then(() => Promise.all(wanted().map(async ([id, s]) => { const m = ctx.manifestOf(id); const ins = await ctx.installed(m, 3000); if (ins.found) await versionOf(id, s, m, ins.exe); }))).catch(() => {}); };

  return {
    // for other features (enginescan): start an install, see its job, ask whether one is possible, where installs go
    install: id => install(id),
    job: id => { const j = currentJob(id); return j ? jobView(j) : null; },
    canInstall: async id => { try { return !!(await planFor(id)); } catch { return false; } },
    runtimeDir: () => runtimeDir(),
    // Repair on an engine's card (server.js, POST /api/engines/:id/repair)
    repair: (id, o) => RP.repair(id, o),
    // for Add an engine (lib/features/addengine.js): the plan of a plug-in's install steps before it is saved, and those
    // steps run as an install job (seen with job(id), cancelled like any other); what to do with the result is its own
    recipePlan: m => R.plan(m, 'install'),
    runRecipe: (m, p) => {
      if (active(currentJob(m.id))) throw fail(`${m.name} is already being installed.`, 409);
      const j = newJob(m.id, m.name, 'recipe', { steps: p.steps.length, stepIndex: 0, lines: [], purpose: 'add' });
      R.runSteps(j, p).then(warnings => end(j, 'done', { result: { warnings }, message: `The install steps for ${m.name} finished.` }),
        e => { const c = j.abort.signal.aborted || e.message === 'cancelled'; end(j, c ? 'cancelled' : 'failed', { error: c ? null : e.message }); })
        .finally(() => fs.rmSync(path.join(DIR, 'tmp', `${j.engine}-${j.id}`), { recursive: true, force: true }));
      return jobView(j);
    },
    // for the Clean up feature: older copies RoundHouse did not mark, a copy it removed, and the later tries
    oldCopies: { list: () => OC.older(), forget: (id, dir) => OC.forget(id, dir), retry: () => OC.retry(), removeChosen: f => OC.removeChosen(f) },
    async api({ p, M, body, res, url }) {
      if (p[0] !== 'updates') return false;
      const send = (code, o) => { ctx.send(res, code, o); return true; };
      try {
        if (!p[1] && M === 'GET') return send(200, await summary(1500));
        if (p[1] === 'check' && M === 'POST') { const n = await check({ retryFailed: true }); await resolveInstallable(); return send(200, { ...(await summary(4000)), fetched: n }); }
        // Update all (lib/features/updates/all.js): what it would do, begin, no further one, the result read
        if (p[1] === 'all' && M === 'GET') return send(200, await ALL.list());
        if (p[1] === 'all' && !p[2] && M === 'POST') return send(200, { all: await ALL.start({ stop: !!body.stop }) });
        if (p[1] === 'all' && p[2] === 'halt' && M === 'POST') return send(200, { all: ALL.halt() });
        if (p[1] === 'all' && p[2] === 'clear' && M === 'POST') { ALL.clear(); return send(200, { all: ALL.view() }); }
        if (p[1] === 'plan' && M === 'POST') return send(200, await planFor(String(body.engine || '')));
        // the buttons are off meanwhile; this is for another window, or an app that uses this address
        if (['install', 'previous'].includes(p[1]) && M === 'POST' && !body.dry && ALL.locked()) {
          const m = ctx.manifestOf(String(body.engine || '')); if (m && (await ctx.installed(m, 3000)).found) return send(409, { error: `Update all is running. Wait until it is done, then change ${m.name}.` });
        }
        if (p[1] === 'install' && M === 'POST') return send(200, await install(String(body.engine || ''), { dry: !!body.dry }));
        if (p[1] === 'models' && M === 'POST') {
          const id = String(body.engine || ''); const m = ctx.manifestOf(id); if (!m) return send(404, { error: 'Unknown engine.' });
          // started from a model ("Set up this model"): it must be one this engine runs; the job keeps it, so what the
          // setup wrote is checked against that model (spec section 23). Without one: from the engine's card.
          let model = null;
          if (body.model != null && body.model !== '') {
            model = (ctx.lib().models || []).find(x => x.id === String(body.model));
            if (!model) return send(400, { error: 'That model is no longer in the library. Rescan and try again.' });
            if (!ctx.engines.runsOn(m, model)) return send(400, { error: `${m.name} does not run ${model.name}.` });
          }
          if (active(currentJob(id))) return send(409, { error: `${m.name} is busy with an install already.` });
          // the copy of the engine that starts models is the one its setup runs in and is checked in
          const inUse = ctx.engines.resolveExe(m, (ctx.config.engines || {})[m.id] || {});
          const pl = await R.plan(m, 'models', { inUse, model }); if (body.dry) return send(200, { dry: true, plan: pl, model: model ? model.id : null });
          const j = newJob(id, m.name, 'recipe', { steps: pl.steps.length, stepIndex: 0, lines: [], purpose: 'models', model: model ? model.id : null, modelName: model ? model.name : null });
          R.run(j, pl, m).catch(e => end(j, 'failed', { error: e.message }));
          return send(200, { job: jobView(j) });
        }
        if (p[1] === 'previous' && M === 'POST') return send(200, await usePrevious(String(body.engine || '')));
        // Old engine versions: the choice, the space old copies take now, and "Remove them now"
        if (p[1] === 'old' && !p[2] && M === 'GET') return send(200, { choice: OC.choice(), usage: await OC.usage(!!(url && url.searchParams.get('fresh'))), pending: OC.pending() });
        if (p[1] === 'old' && p[2] === 'remove' && M === 'POST') { const r = await OC.applyAll(); return send(200, { ...r, say: OC.say(r) || 'Nothing to remove: no old copy RoundHouse installed is due to go.', usage: await OC.usage(true) }); }
        if (p[1] === 'jobs' && !p[2] && M === 'GET') return send(200, { jobs: [...jobs.values()].map(jobView) });
        if (p[1] === 'jobs' && p[2] && p[3] === 'show' && M === 'POST') { const j = jobs.get(p[2]); if (!j || !j.windowPid) return send(404, { error: 'That setup window is not open any more.' }); return send(200, { shown: await R.showWindow(j.windowPid) }); }
        if (p[1] === 'jobs' && p[2] && p[3] === 'cancel' && M === 'POST') { const j = jobs.get(p[2]); if (!j) return send(404, { error: 'No such install.' }); if (!j.endedAt) j.abort.abort(); return send(200, { job: jobView(j) }); }
        if (p[1] === 'settings' && M === 'POST') {
          const s = settings();
          if ('auto' in body) s.auto = !!body.auto;
          if ('oldVersions' in body) OC.setChoice(String(body.oldVersions));
          if ('runtimeDir' in body) {
            const raw = body.runtimeDir ? platform.expand(String(body.runtimeDir).trim().replace(/^"(.*)"$/, '$1')) : '';
            if (raw && !path.isAbsolute(raw)) return send(400, { error: 'Give the full path of a folder.' });
            if (raw) s.runtimeDir = path.resolve(raw); else delete s.runtimeDir;
          }
          ctx.saveConfig(); return send(200, await summary(0));
        }
      } catch (e) { return send(e.status || 500, { error: e.message }); }
      return send(404, { error: 'Not found.' });
    },
    status() {
      const list = [...jobs.values()].filter(j => !j.endedAt || Date.now() - j.endedAt < 10 * 60000).map(jobView);
      let count = 0;
      for (const [id, s] of wanted()) { const c = vcache.get(id); const t = tagsOf(s)[0]; if (!(c && c.v && t)) continue; const ii = canInstallHere(s) && installable[id]; const tag = ii && ii.newestTag === t.tag ? ii.tag : t.tag; if (tag && isNewer(s, tag, c.v)) count++; }   // only versions with a download for this computer count
      return { count, checking: !!checking, jobs: list, fetched: lastFetched, all: ALL.view() };
    },
    async ready() {
      fs.rmSync(path.join(DIR, 'tmp'), { recursive: true, force: true });
      // setup windows left open when RoundHouse was restarted: wait for each again, then do the steps that were left
      // (and for those closed meanwhile, the steps go on too: what came of the setup is said, not dropped)
      for (const w of [...R.closed(), ...R.pending()]) {
        const m = ctx.manifestOf(w.engine); if (!m || active(currentJob(w.engine))) continue;
        const pl = { steps: [{ ...w.step, pid: w.pid, since: w.since }, ...(w.rest || [])], exe: w.exe || null };
        const model = w.model ? (ctx.lib().models || []).find(x => x.id === w.model) : null;
        const j = newJob(w.engine, m.name, 'recipe', { steps: pl.steps.length, stepIndex: 0, lines: [], purpose: w.purpose || null, resumed: true, model: w.model || null, modelName: model ? model.name : null });
        R.run(j, pl, m).catch(e => end(j, 'failed', { error: e.message }));
      }
      setTimeout(autoCheck, 15000).unref();
      timer = setInterval(autoCheck, 3600e3); timer.unref();
      // under "none", the copy an update replaced goes once the new copy has started a model: looked at every minute
      let looking = false;
      oldTimer = setInterval(async () => {
        if (looking) return; looking = true;
        try { const r = await OC.retry({ onlyWaiting: true }); if (r) console.log(`Old engine versions: ${OC.say(r)}`); } catch { /* next minute */ } finally { looking = false; }
      }, 60000); oldTimer.unref();
    },
    async quit() { clearInterval(oldTimer); R.letGo(); for (const j of jobs.values()) if (!j.endedAt) j.abort.abort(); },
  };
};
// the pure pieces, for the tests
module.exports.pure = { sourcesFor, nums, cmp, showTag, showHave, isNewer, feedOf, parseAtom };
