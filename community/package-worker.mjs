// Packs the Worker for "cf deploy --prebuilt": node package-worker.mjs. The Worker is plain modules with nothing to bundle,
// so no build tool is needed: Cloudflare's own writer (it comes with the cf package) lays out .cloudflare/output from
// cloudflare.config.ts, and the modules are copied in as they are. Needs "npm ci" once; sends nothing.
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { loadAndParseConfig } from '@cloudflare/config';
import { BUILD_OUTPUT_ROOT, BUILD_OUTPUT_VERSION, cleanBuildOutputDir, writeRootConfig, writeWorkerConfig } from '@cloudflare/build-output-utils';

const root = import.meta.dirname, when = { isPreview: false, mode: undefined };
const { result } = await loadAndParseConfig(path.join(root, 'cloudflare.config.ts'), when);
if (!result.success) throw new Error(`cloudflare.config.ts: ${JSON.stringify(result.error || result)}`);
await cleanBuildOutputDir(root);
await writeRootConfig(root, result.data.settings, when);
await writeWorkerConfig({ root, config: result.data.worker, manifest: { type: 'partial', mainModule: 'index.js', modules: {} } });
const bundle = path.join(root, BUILD_OUTPUT_ROOT, BUILD_OUTPUT_VERSION, 'workers', 'default', 'bundle');
await mkdir(bundle, { recursive: true });
const files = (await readdir(path.join(root, 'src'))).filter(f => f.endsWith('.js'));
for (const f of files) await copyFile(path.join(root, 'src', f), path.join(bundle, f));
console.log(`packed ${files.length} modules`);
