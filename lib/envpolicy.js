'use strict';
// What an engine (and every program Switchboard runs for one) gets from Switchboard's own environment.
//
// An allowlist, not a denylist: the shell that started Switchboard can hold anything (a GitHub or OpenAI key, a proxy,
// PYTHONPATH, NODE_OPTIONS, a pip index), and none of it is an engine's business unless it is on this list, the
// plug-in asks for it by name ("envPass"), or the user adds it under Settings (config.engineEnv.allow).
// Sign-ins from the Accounts page are added separately, per engine, only where the user allowed them (lib/accounts.js).

// the system itself: where programs, the user's folders and temporary files are, and the language
const SYSTEM = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE',
  'USERNAME', 'USERDOMAIN', 'USER', 'LOGNAME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'PUBLIC', 'ALLUSERSPROFILE', 'COMPUTERNAME', 'HOMEDRIVE', 'HOMEPATH',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL', 'PROCESSOR_REVISION', 'OS', 'DRIVERDATA',
  'LANG', 'LANGUAGE', 'TZ', 'TERM', 'SHELL', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME', 'XDG_DATA_DIRS', 'XDG_CONFIG_DIRS', 'WSL_DISTRO_NAME', 'WSL_INTEROP', 'WSLENV'];
// graphics cards and their toolkits: which card to use, and where CUDA, ROCm, oneAPI and Vulkan are
const GPU = ['CUDA_PATH', 'CUDA_HOME', 'CUDA_VISIBLE_DEVICES', 'CUDA_DEVICE_ORDER', 'CUDA_MODULE_LOADING', 'NVIDIA_VISIBLE_DEVICES',
  'NVIDIA_DRIVER_CAPABILITIES', 'HIP_PATH', 'HIP_VISIBLE_DEVICES', 'ROCR_VISIBLE_DEVICES', 'ROCM_PATH', 'HSA_OVERRIDE_GFX_VERSION',
  'GPU_DEVICE_ORDINAL', 'ONEAPI_ROOT', 'ZE_AFFINITY_MASK', 'ONEAPI_DEVICE_SELECTOR', 'VULKAN_SDK', 'VK_ICD_FILENAMES', 'VK_DRIVER_FILES',
  'GGML_VK_VISIBLE_DEVICES', 'MESA_VK_DEVICE_SELECT', 'OMP_NUM_THREADS'];
const GPU_PREFIX = [/^CUDA_PATH_V\d+_\d+$/i];
// where models and caches are kept, so an engine finds files the user already has (not where they are downloaded from)
const CACHES = ['HF_HOME', 'HF_HUB_CACHE', 'HUGGINGFACE_HUB_CACHE', 'TRANSFORMERS_CACHE', 'HF_HUB_OFFLINE', 'HF_HUB_ENABLE_HF_TRANSFER',
  'HF_XET_HIGH_PERFORMANCE', 'OLLAMA_MODELS', 'LLAMA_CACHE', 'TORCH_HOME', 'MODELSCOPE_CACHE', 'TRITON_CACHE_DIR', 'VLLM_CACHE_ROOT'];
// Linux finds CUDA's libraries through this; on Windows it means nothing
const LINUX_ONLY = ['LD_LIBRARY_PATH'];

const BASE = new Set([...SYSTEM, ...GPU, ...CACHES, ...(process.platform === 'win32' ? [] : LINUX_ONLY)].map(x => x.toUpperCase()));
// never passed, whatever a plug-in or a setting says: they change what code runs inside the engine
const NEVER = /^(NODE_OPTIONS|NODE_PATH|PYTHONSTARTUP|PYTHONINSPECT|LD_PRELOAD|LD_AUDIT|DYLD_.*|COR_ENABLE_PROFILING|COR_PROFILER.*|CORECLR_.*|DOTNET_STARTUP_HOOKS|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|BASH_ENV|ENV|PERL5OPT|RUBYOPT|SWITCHBOARD_.*)$/i;
const NAME = /^[A-Za-z_][A-Za-z0-9_().]*\*?$/;

// a list of names, each exact or ending in * for a prefix ("OLLAMA_*")
function matcher(names) {
  const exact = new Set(), prefixes = [];
  for (const n of Array.isArray(names) ? names : []) {
    const s = String(n).trim(); if (!NAME.test(s)) continue;
    if (s.endsWith('*')) { if (s.length > 3) prefixes.push(s.slice(0, -1).toUpperCase()); } else exact.add(s.toUpperCase());
  }
  return k => exact.has(k) || prefixes.some(p => k.startsWith(p));
}

// The variables from this environment that an engine started from this plug-in may see.
//   manifest.envPass: names (or PREFIX_*) the plug-in needs from the user's environment, such as "OLLAMA_*"
//   allow: names the user added in the settings
function baseEnv(manifest, allow = [], from = process.env) {
  const asked = matcher([...(manifest && Array.isArray(manifest.envPass) ? manifest.envPass : []), ...(Array.isArray(allow) ? allow : [])]);
  const out = {};
  for (const [k, v] of Object.entries(from)) {
    if (v == null) continue;
    const K = k.toUpperCase();
    if (NEVER.test(K)) continue;
    if (BASE.has(K) || GPU_PREFIX.some(re => re.test(K)) || asked(K)) out[k] = v;
  }
  return out;
}

// names the user added in the settings (config.engineEnv.allow), set by the server when the settings load or change
let userAllow = [];
const setUserAllow = list => { userAllow = Array.isArray(list) ? list.map(String).filter(n => NAME.test(n) && !NEVER.test(n.replace(/\*$/, ''))) : []; };
const engineEnv = (manifest, from = process.env) => baseEnv(manifest, userAllow, from);

module.exports = { baseEnv, engineEnv, setUserAllow, NEVER, BASE };
