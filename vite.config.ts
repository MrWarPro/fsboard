import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';

const LIFT_SPEC_ID = 'virtual:lift-spec';
const RESOLVED_LIFT_SPEC_ID = `\0${LIFT_SPEC_ID}`;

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

export default defineConfig({
  plugins: [react(), liftSpecPlugin()],
  server: {
    port: 5222,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
  },
});
