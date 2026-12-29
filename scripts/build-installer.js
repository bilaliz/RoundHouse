'use strict';
// Builds the file people download, on the system it is for (.github/workflows/release.yml does all five):
//   node scripts/build-installer.js [--target windows-x64|macos-arm64|macos-x64|linux-x64|linux-arm64] [--node <program>] [--stage-only]
// It goes to dist/out: RoundHouse-<version>-windows-x64-setup.exe, -macos-<arch>.pkg, or -linux-<arch>.run and .deb.
// Node.js is downloaded from nodejs.org at the version in installer/node.json and checked; --node uses a program that is
// already on this computer instead. Windows needs Inno Setup 6 and the C# compiler that is part of Windows; macOS its own
// pkgbuild and productbuild; Linux tar, and dpkg-deb for the .deb.
//
// Signing is not set up. These variables are the hooks for it, and nothing uses them while they are empty:
//   ROUNDHOUSE_WIN_SIGN       a command that signs one file, with {file} in it, for example
//                             signtool sign /fd sha256 /tr http://timestamp.acs.microsoft.com /td sha256 /dlib … /dmdf … {file}
//   ROUNDHOUSE_MAC_APP_ID     "Developer ID Application: …"     signs RoundHouse.app
//   ROUNDHOUSE_MAC_PKG_ID     "Developer ID Installer: …"       signs the .pkg
//   ROUNDHOUSE_MAC_NOTARY     a keychain profile made with "xcrun notarytool store-credentials": has Apple check the .pkg
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { execFileSync, execSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const { VERSION } = require('../lib/version');
const DIST = path.join(ROOT, 'dist'), OUT = path.join(DIST, 'out');

const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
const run = (exe, args, opts = {}) => execFileSync(exe, args, { cwd: ROOT, stdio: 'inherit', ...opts });
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const text = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const fill = (s, vars) => s.replace(/@([A-Z]+)@/g, (all, k) => { if (!(k in vars)) throw new Error(`Nothing for ${all}`); return vars[k]; });
const fresh = d => { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); return d; };

// ---- what goes in: tracked files only, so nothing of a working copy (data, logs, keys) can slip in ----
const LEFT_OUT = /^(test\/|\.github\/|\.githooks\/|scripts\/(?!(sign-in-link|mcp|port)\.js$)|installer\/|community\/|docs\/(?!GUIDE\.md$|ENGINE-SPEC-v2\.md$)|\.git)/;
const included = f => !LEFT_OUT.test(f);
function stage(dir, { kind, arch }) {
  for (const f of execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean).filter(included)) {
    const to = path.join(dir, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(ROOT, f), to);
    if (process.platform !== 'win32') fs.chmodSync(to, /\.(sh|command)$/.test(f) ? 0o755 : 0o644);
  }
  if (kind !== 'windows' && kind !== 'deb') { fs.writeFileSync(path.join(dir, 'uninstall.sh'), text('installer/uninstall.sh'), { mode: 0o755 }); }
  fs.writeFileSync(path.join(dir, 'installed.json'), `${JSON.stringify({ kind, version: VERSION, arch })}\n`);
  run(process.execPath, ['scripts/secret-scan.js', '--dir', dir]);
}

// ---- Node.js ----
async function nodeFor(target) {
  const dir = fresh(path.join(DIST, 'node', target)); const win = target.startsWith('windows');
  const program = path.join(dir, win ? 'node.exe' : 'node');
  const own = arg('--node');
  if (own) {
    const has = execFileSync(own, ['-p', 'process.versions.node'], { encoding: 'utf8' }).trim();
    if (+has.split('.')[0] < 24) throw new Error(`Node.js 24 or later goes into the installer; ${own} is ${has}.`);
    fs.copyFileSync(own, program); const l = path.join(path.dirname(own), 'LICENSE'); if (!fs.existsSync(l)) throw new Error(`Node.js's licence goes into the installer with it, and it is not beside ${own}. Put its LICENSE file there.`); fs.copyFileSync(l, path.join(dir, 'LICENSE'));
  } else {
    const N = JSON.parse(text('installer/node.json')), { file, sha256 } = N.files[target]; const site = `https://nodejs.org/dist/v${N.version}/`;
    const get = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`${u} answered ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
    const published = ((await get(`${site}SHASUMS256.txt`)).toString('utf8').split('\n').find(l => l.endsWith(`  ${file}`)) || '').split(' ')[0];
    if (published !== sha256) throw new Error(`nodejs.org publishes ${published || 'no sum'} for ${file}, and installer/node.json says ${sha256}.`);
    const got = path.join(dir, file); fs.writeFileSync(got, await get(site + file));
    if (sha(got) !== sha256) throw new Error(`${file} does not have the published SHA-256.`);
    console.log(`Node.js ${N.version}: ${file} has the published SHA-256.`);
    const inside = file.replace(/\.(zip|tar\.gz)$/, '');
    // Windows' own tar reads zip files; another one earlier on the PATH may not
    run(win ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', file, '--strip-components', win ? '1' : '1', `${inside}/${win ? 'node.exe' : 'bin/node'}`, `${inside}/LICENSE`], { cwd: dir });
    if (!win) { fs.renameSync(path.join(dir, 'bin', 'node'), program); fs.rmdirSync(path.join(dir, 'bin')); }
    fs.rmSync(got);
  }
  return { program, license: path.join(dir, 'LICENSE') };
}
function putNode(dir, node, win) {
  const to = path.join(dir, 'node', ...(win ? [] : ['bin'])); fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(node.program, path.join(to, win ? 'node.exe' : 'node')); if (!win) fs.chmodSync(path.join(to, 'node'), 0o755);
  if (fs.existsSync(node.license)) fs.copyFileSync(node.license, path.join(dir, 'node', 'LICENSE'));
}

// ---- Windows ----
const winSign = file => { const c = process.env.ROUNDHOUSE_WIN_SIGN; if (c) execSync(c.replace('{file}', () => `"${file}"`), { stdio: 'inherit' }); };
function windows(dir) {
  // compiled here, so the person's computer never compiles anything
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(csc)) throw new Error('The C# compiler that comes with Windows (.NET Framework 4) is not on this computer.');
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true }); const helper = path.join(dir, 'bin', 'sbproc.exe'), exe = path.join(dir, 'RoundHouse.exe');
  run(csc, ['/nologo', '/optimize+', '/target:exe', `/out:${helper}`, path.join('lib', 'win', 'sbproc.cs')]);
  run(csc, ['/nologo', '/optimize+', '/target:winexe', `/win32icon:${path.join('public', 'icon.ico')}`, `/out:${exe}`, path.join('installer', 'launcher.cs')]);
  winSign(helper); winSign(exe);
  fs.writeFileSync(path.join(dir, 'bin', 'sbproc.sha256'), `${sha(helper)}\n`);
  if (process.argv.includes('--stage-only')) return [];
  const E = process.env; const iscc = [E['ProgramFiles(x86)'], E.ProgramFiles, E.LOCALAPPDATA && path.join(E.LOCALAPPDATA, 'Programs')].filter(Boolean).map(d => path.join(d, 'Inno Setup 6', 'ISCC.exe')).find(f => fs.existsSync(f));
  if (!iscc) { console.log(`Staged in ${dir}. Inno Setup 6 is not on this computer, so no installer was made. It is at https://jrsoftware.org/isinfo.php.`); process.exitCode = 2; return []; }
  // in Inno's sign command $f is the file, already in quotes, and $q a quote
  const sign = E.ROUNDHOUSE_WIN_SIGN ? ['/DSignCommand', `/Sroundhouse=${E.ROUNDHOUSE_WIN_SIGN.replace(/"/g, '$q').replace('{file}', () => '$f')}`] : [];
  run(iscc, ['/Qp', `/DStage=${dir}`, `/DOut=${OUT}`, `/DAppVersion=${VERSION}`, ...sign, path.join('installer', 'roundhouse.iss')]);
  return [path.join(OUT, `RoundHouse-${VERSION}-windows-x64-setup.exe`)];
}

// ---- Linux ----
function linux(dir, arch, node) {
  const tgz = path.join(DIST, 'payload.tar.gz'); run('tar', ['--owner=0', '--group=0', '--numeric-owner', '-czf', tgz, '-C', dir, '.']);
  const name = `RoundHouse-${VERSION}-linux-${arch}.run`; const payload = fs.readFileSync(tgz); const head = text('installer/linux/run-header.sh');
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.concat([Buffer.from(fill(head, { VERSION, ARCH: arch, FILE: name, SKIP: head.split('\n').length, BYTES: payload.length, SUM: sha(tgz) })), payload]), { mode: 0o755 });
  fs.rmSync(tgz);
  const made = [file];
  try { execFileSync('dpkg-deb', ['--version'], { stdio: 'ignore' }); } catch { console.log('dpkg-deb is not here, so no .deb was made.'); return made; }
  // the .deb: for everyone on the computer, in /opt. Nobody can be asked about an icon there, so RoundHouse asks at its first start.
  const pkg = fresh(path.join(DIST, 'deb')); const app = path.join(pkg, 'opt', 'roundhouse'); fs.mkdirSync(app, { recursive: true });
  stage(app, { kind: 'deb', arch }); putNode(app, node, false);
  const put = (rel, body, mode = 0o644) => { const f = path.join(pkg, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body, { mode }); fs.chmodSync(f, mode); };
  put('usr/share/applications/roundhouse.desktop', require('../lib/desktopicon').linuxEntry({ words: ['bash', '/opt/roundhouse/roundhouse.sh'], root: '/opt/roundhouse', icon: 'roundhouse' }));
  put('usr/share/icons/hicolor/scalable/apps/roundhouse.svg', text('public/icon.svg'));
  for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) put(`usr/share/icons/hicolor/${n}x${n}/apps/roundhouse.png`, fs.readFileSync(path.join(ROOT, 'installer', 'icons', `roundhouse-${n}.png`)));
  fs.mkdirSync(path.join(pkg, 'usr', 'bin'), { recursive: true }); fs.symlinkSync('/opt/roundhouse/roundhouse.sh', path.join(pkg, 'usr', 'bin', 'roundhouse'));
  put('usr/share/doc/roundhouse/copyright', text('LICENSE'));
  const size = d => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(d, e.name)) : e.isFile() ? fs.statSync(path.join(d, e.name)).size : 0), 0);
  put('DEBIAN/control', ['Package: roundhouse', `Version: ${VERSION}`, 'Section: utils', 'Priority: optional', `Architecture: ${arch === 'x64' ? 'amd64' : 'arm64'}`, 'Maintainer: The RoundHouse authors <noreply@github.com>',
    `Installed-Size: ${Math.ceil(size(pkg) / 1024)}`, 'Depends: bash, libc6 (>= 2.28), libstdc++6', 'Recommends: xdg-utils, curl', 'Homepage: https://github.com/bilaliz/RoundHouse',
    'Description: Run every local AI model on this computer, on any engine that reads it', ' One window and one API address for the models and engines on this computer.', ' Node.js is included.', ''].join('\n'));
  put('DEBIAN/prerm', text('installer/linux/prerm'), 0o755);
  const deb = path.join(OUT, `RoundHouse-${VERSION}-linux-${arch}.deb`); run('dpkg-deb', ['--root-owner-group', '--build', pkg, deb]); fs.rmSync(pkg, { recursive: true });
  return [...made, deb];
}

// ---- macOS ----
function macApp(dir, node, arch) {
  const app = path.join(dir, 'RoundHouse.app'), C = path.join(app, 'Contents'), inside = path.join(C, 'Resources', 'app'); fs.mkdirSync(inside, { recursive: true }); fs.mkdirSync(path.join(C, 'MacOS'));
  stage(inside, { kind: 'mac', arch }); putNode(inside, node, false);
  fs.writeFileSync(path.join(C, 'Info.plist'), require('../lib/desktopicon').macPlist({ version: VERSION, id: 'io.roundhouse.app' })); fs.writeFileSync(path.join(C, 'PkgInfo'), 'APPL????');
  fs.writeFileSync(path.join(C, 'MacOS', 'RoundHouse'), text('installer/mac/launch.sh'), { mode: 0o755 }); fs.copyFileSync(path.join(ROOT, 'public', 'icon.icns'), path.join(C, 'Resources', 'RoundHouse.icns'));
  return app;
}
function mac(dir, arch) {
  const E = process.env, work = fresh(path.join(DIST, 'mac')); const app = path.join(dir, 'RoundHouse.app');
  // the Node.js inside keeps the signature of its makers, which macOS wants on Apple silicon
  if (E.ROUNDHOUSE_MAC_APP_ID) run('codesign', ['--force', '--options', 'runtime', '--timestamp', '--sign', E.ROUNDHOUSE_MAC_APP_ID, app]);
  // not "relocatable": otherwise macOS puts an update wherever it finds another copy of the app
  const parts = path.join(work, 'components.plist');
  fs.writeFileSync(parts, ['<?xml version="1.0" encoding="UTF-8"?>', '<plist version="1.0"><array><dict>', '<key>RootRelativeBundlePath</key><string>RoundHouse.app</string>', '<key>BundleIsRelocatable</key><false/>', '<key>BundleIsVersionChecked</key><false/>',
    '<key>BundleHasStrictIdentifier</key><true/>', '<key>BundleOverwriteAction</key><string>upgrade</string>', '</dict></array></plist>', ''].join('\n'));
  const scripts = n => { const to = fresh(path.join(work, n)); for (const f of fs.readdirSync(path.join(ROOT, 'installer', 'mac', n))) fs.writeFileSync(path.join(to, f), text(`installer/mac/${n}/${f}`), { mode: 0o755 }); return to; };
  run('pkgbuild', ['--root', dir, '--component-plist', parts, '--scripts', scripts('app-scripts'), '--identifier', 'io.roundhouse.app', '--version', VERSION, '--install-location', '/Applications', path.join(work, 'app.pkg')]);
  run('pkgbuild', ['--nopayload', '--scripts', scripts('icon-scripts'), '--identifier', 'io.roundhouse.icon', '--version', VERSION, path.join(work, 'icon.pkg')]);
  const res = fresh(path.join(work, 'resources')); for (const f of fs.readdirSync(path.join(ROOT, 'installer', 'mac', 'resources'))) fs.writeFileSync(path.join(res, f), text(`installer/mac/resources/${f}`));
  fs.writeFileSync(path.join(res, 'LICENSE.txt'), text('LICENSE'));
  const xml = path.join(work, 'distribution.xml'); fs.writeFileSync(xml, fill(text('installer/mac/distribution.xml'), { VERSION, HOST: arch === 'x64' ? 'x86_64' : 'arm64' }));
  const file = path.join(OUT, `RoundHouse-${VERSION}-macos-${arch}.pkg`);
  run('productbuild', ['--distribution', xml, '--package-path', work, '--resources', res, ...(E.ROUNDHOUSE_MAC_PKG_ID ? ['--sign', E.ROUNDHOUSE_MAC_PKG_ID, '--timestamp'] : []), file]);
  if (E.ROUNDHOUSE_MAC_NOTARY) { run('xcrun', ['notarytool', 'submit', file, '--keychain-profile', E.ROUNDHOUSE_MAC_NOTARY, '--wait']); run('xcrun', ['stapler', 'staple', file]); }
  return [file];
}

async function main() {
  const here = `${{ win32: 'windows', darwin: 'macos' }[process.platform] || 'linux'}-${process.arch}`; const target = arg('--target') || here; const [system, arch] = target.split('-');
  if (!JSON.parse(text('installer/node.json')).files[target]) throw new Error(`There is no installer for ${target}.`);
  if (system !== here.split('-')[0]) throw new Error(`Build ${target} on ${system === 'macos' ? 'a Mac' : system}.`);
  fs.mkdirSync(OUT, { recursive: true }); const node = await nodeFor(target); const dir = fresh(path.join(DIST, 'stage'));
  if (system === 'macos') macApp(dir, node, arch); else { stage(dir, { kind: system, arch }); putNode(dir, node, system === 'windows'); }
  const made = system === 'windows' ? windows(dir) : process.argv.includes('--stage-only') ? [] : system === 'linux' ? linux(dir, arch, node) : mac(dir, arch);
  for (const f of made) console.log(`${path.basename(f)}  ${(fs.statSync(f).size / 1048576).toFixed(1)} MB  sha256 ${sha(f)}`);
}

module.exports = { included, fill, text };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
