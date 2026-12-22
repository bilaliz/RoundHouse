'use strict';
// The model repositories RoundHouse knows are public: Hugging Face showed their files, or gave one, to a request without a
// sign-in (lib/hub.js tells). Kept in data/open-repos.json and never sent. It decides whether a shared row may name a
// model (lib/features/community.js): a private repository can have a well-known publisher too, and its name alone says
// something. A repository read only with a sign-in is not in the list, and neither is one another app downloaded.
const fs = require('fs');
const path = require('path');
const platform = require('./platform');

const FILE = path.join(platform.DATA, 'open-repos.json');
const REPO = /^[\w-][\w.-]{0,63}\/[\w-][\w.-]{0,95}$/;
const KEEP = 2000;

let at = -1, list = {};
function read() {
  let m = 0; try { m = fs.statSync(FILE).mtimeMs; } catch { /* none yet */ }
  if (m !== at) { at = m; try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); list = j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { list = {}; } }
  return list;
}
const has = repo => Object.hasOwn(read(), String(repo).toLowerCase());
function note(repo) {
  if (!REPO.test(String(repo)) || has(repo)) return;
  const all = Object.entries({ ...read(), [String(repo).toLowerCase()]: Date.now() }).sort((a, b) => b[1] - a[1]).slice(0, KEEP);
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(Object.fromEntries(all))); fs.renameSync(`${FILE}.tmp`, FILE); at = -1; }
  catch (e) { console.error(`The list of public repositories could not be saved: ${e.message}`); }
}
// Where a model of the library was downloaded from: the Hugging Face cache says it (lib/models.js), and so does the folder
// of RoundHouse's own downloads, <model folder>/roundhouse/<owner>/<repo>/. Never a name written inside the file.
function repoOf(model) {
  if (!model) return null;
  if (typeof model.repo === 'string' && REPO.test(model.repo)) return model.repo;
  if (!model.file || !model.root) return null;
  const [top, owner, name] = path.relative(model.root, model.file).split(/[\\/]/);
  return top === 'roundhouse' && owner && name && REPO.test(`${owner}/${name}`) ? `${owner}/${name}` : null;
}

module.exports = { note, has, repoOf, FILE };
