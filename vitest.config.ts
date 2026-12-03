import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@ai-super-canvas/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
      '@ai-super-canvas/db': fileURLToPath(new URL('./packages/db/src/index.ts', import.meta.url)),
      '@ai-super-canvas/control-plane': fileURLToPath(new URL('./packages/control-plane/src/index.ts', import.meta.url)),
      '@ai-super-canvas/ai': fileURLToPath(new URL('./packages/ai/src/index.ts', import.meta.url)),
      '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)),
      'server-only': fileURLToPath(new URL('./tests/server-only.ts', import.meta.url)),
    },
  },
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    passWithNoTests: true,
    exclude: [
      'scripts/federation-auth-bridge-runtime.test.mjs',
      'tests/e2e/**',
      '**/*.integration.test.ts',
      '**/node_modules/**',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
    },
  },
});
