// Makes the two generated modules of the Worker: node build.mjs (run after a change in src, to lib/sharelists.js or
// to an engine's name). test/unit/collector.test.js fails when they are out of date.
//   src/lists.js   what may be named in public: the engines RoundHouse ships, known publishers, the card name rules
//   src/site.js    the two pages, each with the hashes that let its own script and styles run and nothing else
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const at = p => new URL(p, import.meta.url);
// a browser reads every line end as \n, so the hashes are made from that, whatever the checkout wrote
const read = p => readFileSync(at(p), 'utf8').replace(/\r\n/g, '\n');
const hashes = (html, tag) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map(m => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ') || "'none'";
const page = html => ({ html, csp: `default-src 'none'; script-src ${hashes(html, 'script')}; style-src ${hashes(html, 'style')}; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });

export function outputs() {
  const { KNOWN_PUBLISHERS, FAMILY, NOT_RELEASED, CARD_WORD } = createRequire(import.meta.url)('../lib/sharelists.js');
  const engines = {}, formats = new Set(['mlx']);
  for (const f of readdirSync(at('../engines/')).filter(x => x.endsWith('.json')).sort()) {
    const j = JSON.parse(read(`../engines/${f}`));
    engines[j.id] = j.name; for (const x of j.formats || []) formats.add(x);
  }
  const head = from => `// made by build.mjs from ${from}; edit that instead\n`;
  const lists = `${head('engines/*.json and lib/sharelists.js')}export const ENGINES = ${JSON.stringify(engines, null, 1)};\nexport const FORMATS = new Set(${JSON.stringify([...formats].sort())});\n`
      + `export const KNOWN_PUBLISHERS = new Set(${JSON.stringify([...KNOWN_PUBLISHERS].sort())});\nexport const FAMILY = ${FAMILY};\nexport const NOT_RELEASED = ${NOT_RELEASED};\nexport const CARD_WORD = ${CARD_WORD};\n`;
  // figures kept from before a change to the lists or to how they are made are not used again
  const build = createHash('sha256').update(lists + read('src/rules.js') + ['store', 'figures', 'view'].map(f => read(`src/${f}.js`)).join('')).digest('hex').slice(0, 12);
  return {
    'src/lists.js': lists,
    'src/site.js': `${head('site.html and privacy.html')}export const SITE = ${JSON.stringify(page(read('src/site.html')))};\nexport const PRIVACY = ${JSON.stringify(page(read('src/privacy.html')))};\nexport const BUILD = '${build}';\n`,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) for (const [file, text] of Object.entries(outputs())) { writeFileSync(at(file), text); console.log(`${file} written (${text.length} characters)`); }
