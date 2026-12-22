'use strict';
// Every shipped plug-in with a stand-in for its program, for the tests that walk all of them: nothing of the engine
// itself is run and no service is asked. mode: 'installed' (its program prints the help recorded from the real one, or,
// where none is recorded, one listing its featured flags), 'unreadable' (its program fails without a word RoundHouse
// knows), 'incomplete' (a package it needs is missing, spec section 38) or 'absent' (no program). A plug-in added later is walked too, with nothing to add here.
const fs = require('fs'), path = require('path');
const DIR = path.join(__dirname, '..', 'engines');
const HELPS = [path.join(__dirname, 'fixtures', 'help'), path.join(__dirname, 'fixtures', 'addengine', 'help')];
const recorded = id => HELPS.map(d => path.join(d, `${id}.txt`)).find(f => fs.existsSync(f)) || null;
const PRINT = "const fs=require('fs');const [file,...flags]=process.argv.slice(1);console.log(file==='-'?flags.map(f=>'  '+f+' VALUE      what it is for').join('\\n'):fs.readFileSync(file,'utf8'))";
const BREAK = "console.error(\"Traceback (most recent call last):\\nModuleNotFoundError: No module named 'jinja2'\");process.exit(1)";
const ODD = "console.error('it went wrong');process.exit(3)";

function plugins(mode) {
  return fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => {
    const raw = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8').replace(/^\uFEFF/, '')); const m = { ...raw };
    for (const k of ['platforms', 'hardware', 'requires', 'detect', 'version', 'helpStamp', 'cwd', 'engineDir', 'modelSetup', 'imports', 'install', 'signIns', 'check', 'prepare', 'stop', 'env', 'catalog', 'complete', 'linux', 'windows', 'mac']) delete m[k];
    if (m.service) { m.service = { ...m.service, address: { candidates: ['http://127.0.0.1:9'] } }; delete m.service.start; }
    const attach = m.service && m.service.attach === true;
    if (!attach) m.executable = { candidates: mode === 'absent' ? ['/no-such-folder/no-such-engine'] : [process.execPath] };
    const reads = m.kind !== 'service' && !(Array.isArray(raw.help) && !raw.help.length);
    if (reads) m.help = mode === 'unreadable' ? [['-e', ODD]] : mode === 'incomplete' ? [['-e', BREAK]] : [['-e', PRINT, recorded(m.id) || '-', ...(recorded(m.id) ? [] : (m.featured || []).map(x => x.flag))]];
    return Object.assign(m, { name: raw.name });
  });
}
const kindOf = m => (m.service && m.service.attach === true ? 'attach' : m.kind === 'service' ? 'service' : 'process');
module.exports = { plugins, recorded, kindOf };
