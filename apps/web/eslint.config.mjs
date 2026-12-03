import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
    // Verified byte-for-byte third-party MIT distribution; lint wrapper source instead.
    'public/vendor/vendor-3d-force-graph-1.80.0.min.js',
  ]),
]);
