// "Add an engine", way 3: a project on GitHub. From what api.github.com says about a project (its releases and its
// README), by fixed rules: which download suits this computer (system, processor, and CUDA, Vulkan or CPU in the file
// name), or else exactly why there is none (source only, a setup program, Docker only, a Python package for another
// system), and the one-click install that gets it, built from the install steps RoundHouse already has
// (lib/features/updates/recipes.js: "fetch", "python", "docker"). Nothing here downloads or runs anything.
'use strict';

// "owner/name", "github.com/owner/name", "https://github.com/owner/name/releases" -> "owner/name". Only github.com.
function parseRepo(text) {
  let s = String(text || '').trim().replace(/\.git$/, '');
  if (!s) throw new Error('Type the project as owner/name, or paste its GitHub link.');
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:[/?#].*)?$/i) || s.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) throw new Error(/^https?:\/\//i.test(s) ? 'RoundHouse reads projects on github.com only. Paste a github.com link, or type owner/name.' : `"${s.slice(0, 80)}" is not a GitHub project. Type it as owner/name, such as ggml-org/llama.cpp.`);
  if (['.', '..'].includes(m[1]) || ['.', '..'].includes(m[2])) throw new Error('That is not a GitHub project.');
  return `${m[1]}/${m[2]}`;
}

const ARCHIVE = /\.(zip|tar\.gz|tgz|tar\.xz|txz|tar\.bz2|tar)$/i;
const INSTALLER = /\.(msi|msix|dmg|pkg|deb|rpm|appinstaller)$|(setup|installer|install)[-_.]?[\w.-]*\.exe$/i;
const SKIP = /\.(sha256|sha512|sha1|md5|sig|asc|txt|json|yml|yaml|sbom|spdx|pem|pub|cert)$|sha256sums|checksums?/i;
// what a file name says about where it runs
const OS = [['mac', /xcframework|\.dmg$/i], ['windows', /(^|[^a-z])(win(dows)?(32|64)?|msvc|mingw)([^a-z]|$)|\.exe$/i], ['linux', /linux|ubuntu|manylinux|musllinux|debian|fedora|\bgnu\b|appimage/i], ['mac', /(^|[^a-z])(mac(os)?|darwin|osx|apple)([^a-z]|$)/i], ['android', /android|termux/i]];
const ARCH = [['arm64', /arm64|aarch64/i], ['x64', /x64|x86[-_]64|amd64|win64/i], ['x86', /(^|[^\w])(x86|i[3-6]86|win32)(?![-_]?64)/i], ['other', /s390x|ppc64|riscv|loongarch/i]];
const ACCEL = [['cpu', /no-?cuda/i], ['cuda', /cuda|cu1\d{1,2}\b|cu\d{3}|cublas|nvidia/i], ['rocm', /rocm|hip(?!ster)/i], ['vulkan', /vulkan/i], ['sycl', /sycl|oneapi/i], ['openvino', /openvino/i], ['opencl', /opencl|adreno/i], ['metal', /metal/i], ['cpu', /cpu|nocuda|no-cuda|noavx|avx2?(?![-_]?512)/i]];
const first = (list, name) => (list.find(([, re]) => re.test(name)) || [null])[0];
const cudaOf = name => { const m = name.match(/cuda[-_]?(\d{2})\.?(\d)?|cu(\d{2})(\d)\b/i); return m ? +(m[1] ? `${m[1]}.${m[2] || 0}` : `${m[3]}.${m[4]}`) : null; };

// One asset, as this computer sees it. sys: { os, arch, gpu: 'nvidia' | 'amd' | 'intel' | null, cuda: highest CUDA the
// driver takes (12.4), or null }
function judge(a, sys, repo) {
  const name = String(a.name || '');
  const out = { name, size: a.size || 0, url: a.browser_download_url || null, sha256: a.digest && /^sha256:/.test(a.digest) ? a.digest.slice(7) : null, why: [] };
  if (SKIP.test(name)) return { ...out, kind: 'other', ok: false, why: ['a checksum or text file'] };
  if (/\.whl$/i.test(name)) return { ...out, kind: 'wheel', ok: false, os: /win/i.test(name) ? 'windows' : /macos|darwin/i.test(name) ? 'mac' : /linux/i.test(name) ? 'linux' : null, why: ['a Python package file'] };
  if (/^cudart[-_]/i.test(name)) return { ...out, kind: 'runtime', ok: false, os: first(OS, name), arch: first(ARCH, name), accel: 'cuda', cuda: cudaOf(name), why: ['the CUDA runtime files that go beside a CUDA build'] };
  const kind = INSTALLER.test(name) ? 'installer' : ARCHIVE.test(name) ? 'archive' : /\.exe$|\.appimage$|^[^.]+$|[-_](linux|macos|darwin)[\w-]*$/i.test(name) ? 'program' : 'other';
  const os = first(OS, name); const arch = first(ARCH, name); const accel = first(ACCEL, name); const cuda = cudaOf(name);
  const source = kind === 'archive' && !os && !arch && !accel && new RegExp(`^${String(repo || '').split('/').pop().replace(/[^\w]/g, '.')}[-_.]?v?\\d`, 'i').test(name);
  Object.assign(out, { kind: source ? 'source' : kind, os, arch, accel, cuda });
  if (kind === 'other' || source) return { ...out, ok: false, why: [source ? 'the source code' : 'not a program or an archive'] };
  if (os && os !== sys.os) return { ...out, ok: false, why: [`for ${os === 'mac' ? 'macOS' : os[0].toUpperCase() + os.slice(1)}`] };
  if (!os && kind === 'program' && sys.os === 'windows') return { ...out, ok: false, why: ['not a Windows program'] };
  if (arch && arch !== sys.arch) return { ...out, ok: false, why: [`for ${arch} processors`] };
  if (kind === 'installer') return { ...out, ok: false, why: ['a setup program, which RoundHouse does not run for you'] };
  // the graphics: the build that uses this computer's card best, then one that runs anywhere
  let score = 50;
  if (accel === 'cuda') { if (sys.gpu !== 'nvidia') return { ...out, ok: false, why: ['needs an NVIDIA graphics card'] }; score += 40; if (cuda && sys.cuda && cuda > sys.cuda) { score -= 45; out.why.push(`needs CUDA ${cuda}; the driver here takes up to ${sys.cuda}`); } else if (cuda) score += cuda; }
  else if (accel === 'rocm') { if (sys.gpu !== 'amd') return { ...out, ok: false, why: ['needs an AMD graphics card'] }; score += 40; }
  else if (accel === 'sycl' || accel === 'openvino') { if (sys.gpu !== 'intel') return { ...out, ok: false, why: ['for Intel graphics'] }; score += accel === 'sycl' ? 35 : 30; }
  else if (accel === 'opencl') { score -= 20; out.why.push('for Adreno and other OpenCL graphics'); }
  else if (accel === 'metal') { if (sys.os !== 'mac') return { ...out, ok: false, why: ['for Apple graphics'] }; score += 40; }
  else if (accel === 'vulkan') score += sys.gpu ? 25 : 5;
  else if (accel === 'cpu') score += sys.gpu ? 0 : 10;
  else score += sys.gpu === 'nvidia' ? 20 : 8;                 // nothing said: often the full build (koboldcpp.exe is its CUDA one)
  if (/oldpc|legacy|noavx|compat/i.test(name)) { score -= 25; out.why.push('for older processors'); }
  if (/debug|symbols|pdb|test/i.test(name)) { score -= 40; out.why.push('a debug build'); }
  if (/(^|[-_])(ui|web|webui|frontend|docs?)([-_.]|$)/i.test(name)) return { ...out, ok: false, why: ['not the program: a web page or documents'] };
  if (/server|serve/i.test(name)) score += 5;
  const what = [os && (os === 'windows' ? 'Windows' : os === 'linux' ? 'Linux' : 'macOS'), arch, accel === 'cuda' ? `CUDA${cuda ? ` ${cuda}` : ''}` : accel ? { rocm: 'ROCm', vulkan: 'Vulkan', sycl: 'SYCL', openvino: 'OpenVINO', opencl: 'OpenCL', metal: 'Metal', cpu: 'CPU only' }[accel] : null].filter(Boolean);
  return { ...out, ok: score > 0, score, says: what.join(', ') || 'no system named', why: out.why };
}

// "llama-b13583-bin-win-cuda-13.5-x64.zip" from release b13583 -> ^llama-b\d+-bin-win-cuda-13\.5-x64\.zip$, so the
// install takes the same file of a newer release
function assetPattern(name, tag) {
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const t = String(tag || ''); const bare = t.replace(/^v/i, '');
  let re = esc(name);
  const ver = /^b\d+$/.test(t) ? { from: t, to: 'b\\d+' } : /^\d+(\.\d+)+$/.test(bare) ? { from: bare, to: '\\d+(?:\\.\\d+)*' } : null;
  if (ver && name.includes(ver.from)) re = name.split(ver.from).map(esc).join(ver.to);
  return `^${re}$`;
}
const tagPattern = tag => (/^b\d+$/.test(tag) ? '^b\\d+$' : /^v\d/.test(tag) ? '^v\\d+(\\.\\d+)*$' : /^\d/.test(tag) ? '^\\d+(\\.\\d+)*$' : `^${String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

// "pip install vllm", "uv pip install -U 'sglang[all]'", "python -m pip install exllamav3": the package, from a line of the README
function pipOf(readme) {
  for (const raw of String(readme || '').split(/\r?\n/)) {
    const l = raw.replace(/^\s*[$>#]\s*/, '').trim();
    const m = l.match(/^(?:uv\s+)?(?:python3?\s+-m\s+)?pip3?\s+install\s+((?:-{1,2}[\w-]+(?:[= ]\S+)?\s+)*)["']?([A-Za-z0-9][\w.-]*(?:\[[\w,.-]+\])?)["']?(\s|$)/i);
    if (!m) continue;
    const name = m[2]; if (/^(-r|requirements|\.|git\+|https?:)/i.test(name) || /\.(txt|whl|tar\.gz)$/i.test(name)) continue;
    return { package: name, line: l.slice(0, 200) };
  }
  return null;
}
// "docker run --gpus all -p 8080:80 -v $volume:/data ghcr.io/huggingface/text-generation-inference:3.3.5 --model-id $model":
// the image, the first word that is not an option or its value
const TAKES = new Set(['-p', '--publish', '-v', '--volume', '-e', '--env', '--env-file', '--name', '--gpus', '--shm-size', '--device', '--network', '--net', '--entrypoint', '-w', '--workdir', '--ipc', '--ulimit', '--mount', '--runtime', '--platform', '-u', '--user', '--label', '-l', '--cpus', '-m', '--memory', '--restart', '--add-host', '--security-opt', '--cap-add', '--group-add', '--pull', '--hostname', '-h', '--log-driver', '--tmpfs', '--privileged=false']);
function dockerOf(readme) {
  const text = String(readme || '').replace(/\\\r?\n\s*/g, ' ');
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.replace(/^\s*[$>#]\s*/, '').trim();
    const m = l.match(/^docker\s+(run|pull)\s+(.*)$/); if (!m) continue;
    const words = m[2].split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const w = words[i]; if (!w) continue;
      if (w.startsWith('-')) { if (TAKES.has(w) && !w.includes('=')) i++; continue; }
      if (/\$|[<>{}]/.test(w)) break;
      if (/^([a-z0-9.-]+(:\d+)?\/)?[a-z0-9][\w.-]*(\/[a-z0-9][\w.-]*)*(:[\w.-]+)?(@sha256:[a-f0-9]{64})?$/.test(w) && /[/:]/.test(w)) return { image: w, line: l.slice(0, 240) };
      break;
    }
  }
  return null;
}

// The whole reading. releases: the newest few (any order); latest: /releases/latest (null when it has none)
function analyse({ repo, about = null, latest = null, releases = [], readme = '', sys }) {
  const all = [...(latest ? [latest] : []), ...releases].filter((r, i, a) => r && !r.draft && a.findIndex(x => x.tag_name === r.tag_name) === i)
    .sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || '')));
  const views = all.map(r => ({ r, assets: (r.assets || []).map(a => judge(a, sys, repo)) }));
  const usable = v => v.assets.filter(a => a.ok && (a.kind === 'archive' || a.kind === 'program'));
  // the newest full release with a download here; else the newest pre-release with one, said so
  const full = views.find(v => !v.r.prerelease && usable(v).length);
  const pre = !full ? views.find(v => v.r.prerelease && usable(v).length) : null;
  const pick = full || pre;
  const pip = pipOf(readme); const docker = dockerOf(readme);
  const base = { repo, description: about && about.description ? String(about.description).slice(0, 200) : null, pip, docker,
    release: null, candidates: [], picked: null, newest: views[0] ? { tag: views[0].r.tag_name, at: views[0].r.published_at, pre: !!views[0].r.prerelease, assets: views[0].assets.length } : null };
  if (pick) {
    const cands = usable(pick).sort((a, b) => b.score - a.score);
    const runtime = pick.assets.filter(a => a.kind === 'runtime' && (!a.os || a.os === sys.os) && (!a.arch || a.arch === sys.arch));
    return { ...base, kind: 'release', release: { tag: pick.r.tag_name, at: pick.r.published_at, pre: !!pick.r.prerelease, url: pick.r.html_url || null },
      candidates: cands.map(a => ({ name: a.name, size: a.size, says: a.says, why: a.why, kind: a.kind, sha256: !!a.sha256 })), picked: cands[0].name,
      others: pick.assets.filter(a => !cands.includes(a)).map(a => ({ name: a.name, why: a.why.join('; ') || a.kind })),
      runtime: runtime.map(a => ({ name: a.name, cuda: a.cuda, size: a.size })),
      note: pre ? `Its newest full release${full === undefined && views.find(v => !v.r.prerelease) ? ` (${views.find(v => !v.r.prerelease).r.tag_name})` : ''} has no download for this computer; its builds are published as pre-releases, so RoundHouse uses the newest one (${pick.r.tag_name}).` : null };
  }
  // no download for this computer: say exactly why, and what still works
  const here = views.flatMap(v => v.assets);
  const sysName = sys.os === 'windows' ? 'Windows' : sys.os === 'mac' ? 'macOS' : 'Linux';
  let kind, why;
  if (!views.length) { kind = 'source'; why = 'It has no releases: it publishes its source code only.'; }
  else if (here.some(a => a.kind === 'installer' && (!a.os || a.os === sys.os))) { kind = 'installer'; const a = here.find(x => x.kind === 'installer' && (!x.os || x.os === sys.os)); why = `Its release for ${sysName} is a setup program (${a.name}), which RoundHouse does not run for you.`; }
  else if (here.some(a => a.kind === 'wheel')) { kind = 'wheels'; const oses = [...new Set(here.filter(a => a.kind === 'wheel').map(a => a.os).filter(Boolean))]; why = oses.length && !oses.includes(sys.os) ? `Its release has Python packages for ${oses.map(o => (o === 'mac' ? 'macOS' : o[0].toUpperCase() + o.slice(1))).join(' and ')} only, not for ${sysName}.` : 'Its release has Python packages only.'; }
  else if (here.length && here.every(a => a.kind === 'source' || a.kind === 'other')) { kind = 'source'; why = 'Its releases hold its source code only.'; }
  else if (!here.length) { kind = docker ? 'docker' : 'source'; why = docker ? 'Its releases hold no files: it is published as a Docker image.' : 'Its releases hold no files: it publishes its source code only.'; }
  else { kind = 'elsewhere'; why = `Its newest release (${views[0].r.tag_name}) has no download for ${sysName} on this processor.`; }
  const offers = [];
  if (pip && (kind !== 'wheels' || !/not for/.test(why))) offers.push('pip');
  if (docker) offers.push('docker');
  return { ...base, kind, why, offers, others: here.slice(0, 40).map(a => ({ name: a.name, why: a.why.join('; ') || a.kind })) };
}

// The one-click install, in the plug-in's own "install.auto" form (spec section 1, recipes.js): the picked file from
// the newest release (or pre-release) whose tag looks like this one, unpacked or put into RoundHouse's own runtime
// folder; with the CUDA runtime files beside a CUDA build when the release has them. A Python package goes into its own
// environment there; a Docker image is downloaded.
function recipe(a, { use = 'release', picked } = {}) {
  if (use === 'pip' && a.pip) return { steps: [{ python: { version: '3.12', packages: [a.pip.package] } }] };
  if (use === 'docker' && a.docker) return { steps: [{ docker: 'pull', image: a.docker.image }] };
  if (a.kind !== 'release') throw new Error('There is no download for this computer to install.');
  const name = picked || a.picked; const c = a.candidates.find(x => x.name === name);
  if (!c) throw new Error('Choose one of the downloads listed.');
  const fetch = { repo: a.repo, asset: assetPattern(c.name, a.release.tag), into: '{dir}', ...(a.release.pre ? { tag: tagPattern(a.release.tag) } : {}) };
  const steps = [{ fetch }];
  // a CUDA build whose release also ships the CUDA runtime files for that CUDA version: those go beside it
  const cuda = (c.says.match(/CUDA ([\d.]+)/) || [])[1];
  const rt = cuda && (a.runtime || []).find(r => String(r.cuda) === cuda);
  if (rt) steps.push({ fetch: { repo: a.repo, asset: assetPattern(rt.name, a.release.tag), into: '{dir}', ...(a.release.pre ? { tag: tagPattern(a.release.tag) } : {}) }, say: `Download ${rt.name} (${Math.round(rt.size / 1e6)} MB), the CUDA ${cuda} runtime files this build needs beside it, and unpack them into the same folder.` });
  return { steps };
}

// After the install: the programs in the folder, the most likely server first (its name says server or serve, or is
// the project's own); command-line tools, benchmarks and converters last
function programs(files, repo, sysOs) {
  const base = String(repo || '').split('/').pop().toLowerCase().replace(/[^a-z0-9]/g, '');
  const isProg = f => (sysOs === 'windows' ? /\.exe$/i.test(f) : !/\.(so|dylib|a|o|py|txt|json|md|h|dll|sh)(\.\d+)*$/i.test(f) && !/\.[a-z]{2,4}$/i.test(f));
  return files.filter(isProg).map(f => {
    const n = f.replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.exe$/, '');
    let s = 0;
    if (/server|serve/.test(n)) s += 3;
    if (n.replace(/[^a-z0-9]/g, '').startsWith(base) || base.startsWith(n.replace(/[^a-z0-9]/g, ''))) s += 2;
    if (/bench|quantiz|convert|test|tokeniz|gguf-|perplex|imatrix|export|split|merge|uninstall|update|vulkan-shaders|rpc/.test(n)) s -= 4;
    if (/cli$|^cli/.test(n)) s -= 1;
    return { file: f, score: s };
  }).sort((x, y) => y.score - x.score || x.file.length - y.file.length);
}

module.exports = { parseRepo, judge, analyse, recipe, assetPattern, tagPattern, pipOf, dockerOf, programs, cudaOf };
