import { build } from 'esbuild';
import { chmod, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = { absWorkingDir: root, bundle: true, target: 'node22', logLevel: 'warning' };

await Promise.all([
  build({ ...options, entryPoints: ['src/mcp/server.ts'], outfile: 'output/mcp/fsboard-mcp.mjs',
    platform: 'node', format: 'esm', external: ['@fable-org/fable-standalone', '@fable-org/fable-metadata'],
    banner: { js: '#!/usr/bin/env node' } }),
  build({ ...options, entryPoints: ['src/mcp/nodeSandbox.ts'], outfile: 'output/mcp/sandbox.mjs',
    platform: 'node', format: 'esm' }),
  build({ ...options, entryPoints: ['src/analysis/sandboxRunner.ts'], outfile: 'output/mcp/runtime.js',
    platform: 'browser', format: 'iife', globalName: 'FsBoardRuntime' }),
]);
await chmod(new URL('../output/mcp/fsboard-mcp.mjs', import.meta.url), 0o755);
for (const file of ['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.txt']) {
  await copyFile(join(root, file), join(root, 'output/mcp', file));
}
