// Turns src/site.html into src/site.js (a module the Worker imports). Run before deploying: node build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const html = readFileSync(new URL('./src/site.html', import.meta.url), 'utf8');
writeFileSync(new URL('./src/site.js', import.meta.url), `// made by build.mjs from site.html; edit that file instead\nexport default ${JSON.stringify(html)};\n`);
console.log(`site.js written (${html.length} characters)`);
