'use strict';
// What this computer is, for telling which engines can run here: the system (windows, linux, mac), the processor type
// (x64, arm64), every graphics card by maker (nvidia, amd, intel, apple), and whether WSL and Docker are there.
// Read once at start and again every 10 minutes; nothing here starts WSL or a container.
//
// A plug-in says what it needs in "hardware" (spec section 22):
//   "hardware": { "gpu": ["nvidia", "amd"], "arch": ["x64"], "minVramGb": 8, "note": "CUDA 12.4 or newer" }
// gpu: at least one card from one of these makers.  arch: one of these processor types.  minCompute: the oldest NVIDIA
// generation (compute capability, 12 = RTX 50).  minVramGb: graphics memory.  Leaving a key out means any.
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const platform = require('./platform');
const mac = require('./mac');

const VENDOR_IDS = { '0x10de': 'nvidia', '0x1002': 'amd', '0x1022': 'amd', '0x8086': 'intel', '0x106b': 'apple' };
const MAKERS = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel', apple: 'Apple' };
const VIRTUAL = /basic (display|render)|virtual|remote|parsec|displaylink|citrix|vmware|hyper-v|idd|spacedesk|meta|oculus/i;
const vendorOf = s => (/nvidia|geforce|quadro|rtx|tesla/i.test(s) ? 'nvidia' : /amd|radeon|advanced micro|ati\b/i.test(s) ? 'amd' : /intel|arc\b|iris|uhd/i.test(s) ? 'intel' : /apple/i.test(s) ? 'apple' : null);

const run = (file, args, ms = 8000) => new Promise(resolve => execFile(file, args, { windowsHide: true, timeout: ms, maxBuffer: 4 << 20 }, (err, out) => resolve(err ? null : String(out))));

async function nvidia() {
  const smi = platform.onPath('nvidia-smi') || (platform.WSL && fs.existsSync('/usr/lib/wsl/lib/nvidia-smi') ? '/usr/lib/wsl/lib/nvidia-smi' : null);
  if (!smi) return [];
  const out = await run(smi, ['--query-gpu=name,memory.total,compute_cap,driver_version', '--format=csv,noheader,nounits']);
  if (!out) return [];
  return out.trim().split(/\r?\n/).map(l => { const [name, mem, cc, drv] = l.split(',').map(s => s.trim()); return { vendor: 'nvidia', name, vramMb: +mem || 0, compute: cc && cc !== '[N/A]' ? cc : null, driver: drv && drv !== '[N/A]' ? drv : null }; }).filter(g => g.name);
}
// A card built into the processor: its memory is the computer's own, shared.
const INTEGRATED = /^(intel(\(r\))? (graphics|iris|uhd|hd graphics)|.*radeon(\(tm\))? (graphics|\d{3,4}m|8060s|8050s|8040s)\b|.*radeon vega)/i;
// Windows' usual list (Win32_VideoController.AdapterRAM) stops at 4 GB. The driver's own figure in the registry
// (HardwareInformation.qwMemorySize) is the real one; for a built-in card it is the shared memory it may use.
const WIN_CARDS = [
  "$cls = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'",
  "$reg = @(Get-ChildItem $cls -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\\d{4}$' } | ForEach-Object { $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue; $m = $p.'HardwareInformation.qwMemorySize'; if ($null -eq $m) { $m = $p.'HardwareInformation.MemorySize' }; if ($m -is [byte[]]) { $m = if ($m.Length -ge 8) { [BitConverter]::ToUInt64($m, 0) } else { [BitConverter]::ToUInt32($m, 0) } }; [pscustomobject]@{ desc = $p.DriverDesc; mem = [double]$m; ver = $p.DriverVersion } })",
  '$vc = @(Get-CimInstance Win32_VideoController | Select-Object Name,AdapterCompatibility,AdapterRAM,DriverVersion)',
  '@{ vc = $vc; reg = $reg } | ConvertTo-Json -Compress -Depth 3',
].join('; ');
function windowsList(j) {
  const vc = Array.isArray(j.vc) ? j.vc : j.vc ? [j.vc] : []; const reg = Array.isArray(j.reg) ? j.reg : j.reg ? [j.reg] : [];
  return vc.filter(c => c && c.Name && !VIRTUAL.test(c.Name)).map(c => {
    const r = reg.find(x => x && x.desc === c.Name && x.mem > 0);
    const mb = r ? Math.round(r.mem / 1048576) : c.AdapterRAM > 0 ? Math.round(c.AdapterRAM / 1048576) : 0;
    return { vendor: vendorOf(`${c.AdapterCompatibility} ${c.Name}`), name: c.Name, vramMb: mb, driver: c.DriverVersion || (r && r.ver) || null,
      ...(INTEGRATED.test(c.Name) ? { unified: true } : {}), ...(!r && mb ? { capped: true } : {}) };
  });
}
async function windowsCards() {
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_CARDS], 15000);
  if (!out) return null;                                   // the list could not be read: "unknown", not "no card"
  try { return windowsList(JSON.parse(out)); } catch { return null; }
}
// An AMD card on Linux. A built-in one (Strix Halo, 780M) has a small part of the memory set aside in the BIOS (often
// 512 MB, the "carve-out") and can use much more of the system's memory through GTT: what it can really hold is both.
function linuxCard(vendor, vram, gtt, driver) {
  const card = { vendor, name: `${MAKERS[vendor]} graphics`, vramMb: vram, ...(driver ? { driver } : {}) };
  if (vendor === 'amd' && gtt > vram && vram < 4096) {
    Object.assign(card, { vramMb: vram + gtt, carveOutMb: vram, gttMb: gtt, unified: true });
    if (vram <= 2048) card.setupNote = `Only ${vram} MB is set aside for graphics in the BIOS. Models can still use ${Math.round(gtt / 1024)} GB of shared memory, but a larger setting (often called UMA frame buffer size) can make loading more reliable.`;
  }
  return card;
}
function linuxCards() {
  const out = [];
  let cards = []; try { cards = fs.readdirSync('/sys/class/drm').filter(n => /^card\d+$/.test(n)); } catch { return platform.WSL ? out : null; }
  for (const c of cards) {
    let id = ''; try { id = fs.readFileSync(`/sys/class/drm/${c}/device/vendor`, 'utf8').trim().toLowerCase(); } catch { continue; }
    const vendor = VENDOR_IDS[id]; if (!vendor) continue;
    const mb = f => { try { return Math.round(+fs.readFileSync(`/sys/class/drm/${c}/device/${f}`, 'utf8') / 1048576); } catch { return 0; } };   // AMD cards only
    let driver = null; try { driver = fs.readFileSync('/sys/module/amdgpu/version', 'utf8').trim() || null; } catch { /* built into the kernel */ }
    out.push(linuxCard(vendor, mb('mem_info_vram_total'), mb('mem_info_gtt_total'), vendor === 'amd' ? driver : null));
  }
  return out;
}
// Apple silicon has one memory for everything, and lets its graphics use a part of it (lib/mac.js gpuShareMb): that part is
// what a model has. An Intel Mac's cards come from system_profiler.
const appleCard = (name, totalMb, limitMb) => ({ vendor: 'apple', name: String(name || '').trim() || 'Apple silicon', vramMb: mac.gpuShareMb(totalMb, limitMb), unified: true });
const macList = j => (j.SPDisplaysDataType || []).filter(d => d && d.sppci_model).map(d => { const v = d.spdisplays_vram || d.spdisplays_vram_shared || ''; const shared = !d.spdisplays_vram && !!d.spdisplays_vram_shared;
  return { vendor: vendorOf(`${d.spdisplays_vendor} ${d.sppci_model}`), name: d.sppci_model, vramMb: parseInt(v, 10) * (/GB/i.test(v) ? 1024 : 1) || 0, ...(shared ? { unified: true } : {}) }; });
async function macCards() {
  if (mac.arch() === 'arm64') return [appleCard((os.cpus()[0] || {}).model, Math.round(os.totalmem() / 1048576), await mac.wiredLimit())];
  const out = await run('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], 15000);
  if (!out) return null;
  try { return macList(JSON.parse(out)); } catch { return []; }
}

// The processor's real cores, which are fewer than its threads where a core runs two, and how many of them are the fast
// ones where the processor mixes fast and slow cores: { physical, fast? }. What the system does not say is left out.
const coresFrom = (physical, fast) => (physical > 0 ? { physical, ...(fast > 0 && fast < physical ? { fast } : {}) } : {});
// Windows: one line for each core, its efficiency class; the highest class is the fastest
function windowsCores(text) {
  const all = String(text || '').trim().split(/\s+/).filter(x => /^\d+$/.test(x)).map(Number); const top = Math.max(...all);
  return coresFrom(all.length, all.filter(c => c === top).length);
}
// "0-3,8" as numbers
const cpuSet = s => String(s || '').trim().split(',').filter(Boolean).flatMap(p => { const [a, b = a] = p.split('-').map(Number); return a >= 0 && b >= a && b < 4096 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : []; });
// Linux: threads of one core name the same siblings; Intel's mixed processors list the threads of their fast cores apart
function linuxCores(root = '/sys/devices') {
  const text = f => { try { return fs.readFileSync(`${root}/${f}`, 'utf8').trim(); } catch { return ''; } };
  let cpus = []; try { cpus = fs.readdirSync(`${root}/system/cpu`).filter(n => /^cpu\d+$/.test(n)); } catch { return {}; }
  const core = new Map(); for (const c of cpus) { const s = text(`system/cpu/${c}/topology/core_cpus_list`) || text(`system/cpu/${c}/topology/thread_siblings_list`); if (s) core.set(+c.slice(3), s); }
  const count = list => new Set(list.map(n => core.get(n)).filter(Boolean)).size;
  return coresFrom(count([...core.keys()]), text('cpu_atom/cpus') ? count(cpuSet(text('cpu_core/cpus'))) : 0);
}
const macCores = (physical, fast) => coresFrom(parseInt(physical, 10) || 0, parseInt(fast, 10) || 0);
// Asked until it is known, then never again: it does not change while RoundHouse runs. A system that takes long to say is
// not waited for, and one too busy to say is asked again with the next reading.
let coresAsked = null;
function cores() {
  if (!coresAsked) coresAsked = (async () => {
    if (platform.OS === 'windows') return windowsCores(await platform.coreList());
    if (platform.OS === 'mac') return macCores(...await Promise.all(['hw.physicalcpu', 'hw.perflevel0.physicalcpu'].map(k => run('/usr/sbin/sysctl', ['-n', k], 5000))));
    return linuxCores();
  })().catch(() => ({})).then(c => { if (!c.physical) coresAsked = null; return c; });
  let t; return Promise.race([coresAsked, new Promise(r => { t = setTimeout(() => r({}), 8000); t.unref(); })]).finally(() => clearTimeout(t));
}

let cache = null, busy = null;
async function read() {
  const sys = platform.OS;
  const [real, nv, others] = await Promise.all([cores(), nvidia(), sys === 'windows' ? windowsCards() : sys === 'mac' ? macCards() : Promise.resolve(linuxCards())]);
  // nvidia-smi knows the real memory (Windows reports at most 4 GB); other makers come from the system's own list
  const listed = others || [];
  const gpus = [...nv, ...listed.filter(c => c.vendor && c.vendor !== 'nvidia')];
  if (!nv.length) gpus.push(...listed.filter(c => c.vendor === 'nvidia'));
  const gpuKnown = nv.length > 0 || others !== null;          // when nothing could be read, no engine is greyed for its card
  const wsl = sys === 'windows' ? !!platform.onPath('wsl') : platform.WSL;
  return {
    os: sys, arch: mac.arch(), ...(sys === 'mac' ? { macos: mac.version() } : {}),
    cpu: { name: ((os.cpus()[0] || {}).model || '').replace(/\s+/g, ' ').trim(), cores: os.cpus().length, ...real },   // cores: its threads; physical: its real cores
    ramMb: Math.round(os.totalmem() / 1048576), gpus, gpuKnown,
    makers: [...new Set(gpus.map(g => g.vendor).filter(Boolean))],
    wsl, inWsl: platform.WSL, docker: !!platform.onPath('docker'),
    readAt: Date.now(),
  };
}
// ROUNDHOUSE_HARDWARE: a JSON file whose keys replace what was read, to see the app as another computer would
// (for example {"gpus":[{"vendor":"amd","name":"Radeon 780M","vramMb":512}],"arch":"arm64"}).
function pretend(h) {
  const f = process.env.ROUNDHOUSE_HARDWARE; if (!f) return h;
  try { const o = JSON.parse(fs.readFileSync(platform.expand(f), 'utf8')); const out = { ...h, ...o, pretend: true }; out.makers = [...new Set((out.gpus || []).map(g => g.vendor).filter(Boolean))]; return out; } catch { return h; }
}
function get() {
  if (cache && Date.now() - cache.readAt < (cache.pretend || (cache.cpu && cache.cpu.physical) ? 600000 : 30000)) return Promise.resolve(cache);
  if (!busy) busy = read().then(h => { cache = pretend(h); return cache; }).finally(() => { busy = null; });
  return cache ? Promise.resolve(cache) : busy;                    // an old answer now; the new one is read in the background
}
const now = () => cache;

// Whether a plug-in can run on this computer: { ok, why, needs, warn }.
// Only hard facts grey an engine out: no graphics card from a maker it needs, or another processor type. Everything
// softer (an older NVIDIA generation than it was built for, less graphics memory) is a warning, unless the plug-in marks
// it "strict". And what happened beats any guess: an engine that has run a model on this computer (proof) always fits.
function fit(m, hw = cache, proof = null) {
  const need = m && m.hardware && typeof m.hardware === 'object' ? m.hardware : null;
  if (!need || !hw) return { ok: true, why: null, needs: null, warn: null };
  const hard = [], soft = [];
  const gpu = Array.isArray(need.gpu) ? need.gpu.map(x => String(x).toLowerCase()) : need.gpu ? [String(need.gpu).toLowerCase()] : [];
  const arch = Array.isArray(need.arch) ? need.arch.map(String) : need.arch ? [String(need.arch)] : [];
  const or = list => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`);
  const needs = [gpu.length ? `${or(gpu.map(g => MAKERS[g] || g))} graphics card` : null, arch.length ? `${or(arch)} processor` : null].filter(Boolean).join(', ');
  if (arch.length && !arch.includes(hw.arch)) hard.push(`It needs an ${or(arch)} processor; this one is ${hw.arch}.`);
  if (gpu.length && hw.gpuKnown !== false) {
    const have = hw.gpus.filter(g => gpu.includes(g.vendor));
    const cards = hw.gpus.length ? hw.gpus.map(g => g.name).join(', ') : 'no graphics card that it can use';
    if (!have.length) hard.push(`It needs an ${or(gpu.map(g => MAKERS[g] || g))} graphics card. This computer has ${cards}.`);
    else {
      const cc = have.filter(g => g.compute).map(g => parseFloat(g.compute));
      if (need.minCompute && gpu.includes('nvidia') && cc.length && Math.max(...cc) < need.minCompute)
        (need.strict ? hard : soft).push(`It is made for newer NVIDIA cards (compute capability ${need.minCompute} or higher); ${have.map(g => `${g.name} is ${g.compute}`).join(', ')}.`);
      const vram = Math.max(0, ...have.map(g => g.vramMb || 0));
      if (need.minVramGb && vram && vram < need.minVramGb * 1024 * 0.95) (need.strict ? hard : soft).push(`It expects at least ${need.minVramGb} GB of graphics memory; this card has ${Math.round(vram / 1024)} GB.`);
    }
  }
  if (proof && proof.proven && hard.length) return { ok: true, why: null, needs: needs || null, warn: null, note: need.note || null, proven: true };
  return { ok: !hard.length, why: hard.join(' ') || null, needs: needs || null, warn: soft.join(' ') || null, note: need.note || null, proven: !!(proof && proof.proven) };
}

// What a shared result says of the computer it was made on: its graphics cards and its memory, nothing else.
const noted = (gpus, ramBytes = require('os').totalmem()) => ({ gpus: (gpus || []).map(g => ({ name: g.name, totalMb: g.totalMb })), ramMb: Math.round(ramBytes / 1048576) });

module.exports = { noted, cores, _test: { windowsList, linuxCard, appleCard, macList, windowsCores, linuxCores, macCores }, get, now, fit, MAKERS };
