import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';

const LIFT_SPEC_ID = 'virtual:lift-spec';
const RESOLVED_LIFT_SPEC_ID = `\0${LIFT_SPEC_ID}`;
const NOTICE_FILES = ['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.txt'];

function liftSpecPlugin(): Plugin {
  const specUrl = new URL('./public/lift-spec.md', import.meta.url);
  return {
    name: 'fsboard-lift-spec',
    resolveId(id) {
      if (id === LIFT_SPEC_ID) return RESOLVED_LIFT_SPEC_ID;
    },
    load(id) {
      if (id === RESOLVED_LIFT_SPEC_ID) {
        return `export default ${JSON.stringify(readFileSync(specUrl, 'utf8'))};`;
      }
    },
  };
}

function copyNoticesPlugin(): Plugin {
  const rootDir = fileURLToPath(new URL('.', import.meta.url));
  return {
    name: 'fsboard-copy-notices',
    closeBundle() {
      const outDir = join(rootDir, 'dist');
      if (!existsSync(outDir)) return;
      for (const file of NOTICE_FILES) {
        copyFileSync(join(rootDir, file), join(outDir, file));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), liftSpecPlugin(), copyNoticesPlugin()],
  server: {
    port: 5222,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
  },
});
