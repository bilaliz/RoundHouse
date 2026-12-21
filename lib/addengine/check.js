// A plug-in made by "Add an engine" passes the same checks as a shipped one before it is saved: the loader's own
// (lib/engines.js normalize: every section it reads), the ones Save applies (an id, {model} and {port} in a process
// engine's command, a service's load or driver, at least one format), and the one-click rule (lib/oneclick.js): every
// plug-in written here installs in one click or says exactly why it cannot.
'use strict';
const E = require('../engines');

function check(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('The plug-in is empty.');
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(m.id || '')) throw new Error('The engine needs a short id made of lowercase letters, numbers and dashes.');
  const copy = JSON.parse(JSON.stringify(m));
  const n = E._normalize(copy, `${m.id}.json`);              // throws with the loader's own reason
  if (!n) throw new Error('The plug-in is not for this system.');
  if (n.kind === 'service') {
    if (!n.service || !(n.service.load || n.service.driver)) throw new Error('A service engine needs a "service" section with a load action.');
  } else {
    if (!n.command.some(c => /\{model/.test(c))) throw new Error('The start command needs {model} where the model goes.');
    if (!n.command.some(c => String(c).includes('{port}'))) throw new Error('The start command needs {port} so RoundHouse can reach the engine.');
    if (n.command.some(c => typeof c !== 'string')) throw new Error('Every part of the start command must be text.');
  }
  if (!n.formats.length) throw new Error('Say which model formats this engine runs, such as gguf.');
  // the one-click rule (lib/oneclick.js): on every system it is offered on, install steps RoundHouse can run there, an
  // exact reason ("install.manual"), or the shared sentence for Linux and macOS; never "none"
  const OC = require('../oneclick');
  for (const [os, st] of Object.entries(OC.statusAll(m))) {
    if (st.how === 'none') throw new Error(st.problem ? `Its ${st.problem}` : `It has no one-click install on ${os}, and no reason ("install": { "manual": "…" }).`);
  }
  return n;
}

module.exports = { check };
