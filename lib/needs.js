'use strict';
// What an engine's Windows install needs of the computer itself, looked at before anything is downloaded, so an install
// does not stop halfway (spec section 38; Linux has the same in lib/linux.js). In "install.auto", or in an entry of
// lib/features/updates/sources.js:
//   "driver": 580          the oldest NVIDIA driver its build runs with
//   "needs": ["vc"]        the Microsoft Visual C++ runtime: when it is not there, installing it is the first step
// PyTorch needs that runtime too, so a "python" step with "torch" asks for it by itself. Docker, WSL, winget, git and uv
// are looked at where their steps are planned (lib/features/updates/recipes.js).
const fs = require('fs');
const path = require('path');

const VC_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'];
const VC_ID = 'Microsoft.VCRedist.2015+.x64';
const hasVc = () => VC_DLLS.every(f => fs.existsSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', f)));

function whyNot(name, needs, here) {
  const n = needs || {};
  if (n.driver && here.nvidia && here.driver && here.driver < n.driver) return `${name} needs NVIDIA driver ${n.driver} or newer, and this computer has ${here.driver}. Update the driver, then try again.`;
  return null;
}
// the steps to run before the install's own. here.vc: whether the runtime is there (tests say so themselves)
function steps(name, needs, list, here = {}) {
  const wants = (Array.isArray(needs && needs.needs) && needs.needs.includes('vc')) || (list || []).some(s => s && s.python && s.python.torch);
  if (!wants || (here.vc !== undefined ? here.vc : hasVc())) return [];
  return [{ say: `Install the Microsoft Visual C++ runtime, which ${name} needs and this computer does not have. Windows asks for permission.`, cmd: `winget install -e --id ${VC_ID}`, kind: 'winget', id: VC_ID }];
}
module.exports = { whyNot, steps, hasVc, VC_ID };
