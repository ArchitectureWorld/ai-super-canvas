import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/migrations/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/core/src/integrations/family-vendor/federation.ts', 'packages/core/src/integrations/family-vendor/federation.js'],
    // Byte-for-byte producer contract intentionally rejects ASCII controls.
    rules: { 'no-control-regex': 'off' },
  },
  {
    files: ['packages/core/src/integrations/family-vendor/processScan.ts', 'packages/core/src/integrations/family-vendor/processScan.js'],
    // Pinned producer destructures fields to omit them from a rest object.
    rules: { '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }] },
  },
  {
    files: ['packages/core/src/integrations/family-vendor/projectTransfer.ts', 'packages/core/src/integrations/family-vendor/projectTransfer.js', 'packages/core/src/integrations/family-vendor/documentSource.ts', 'packages/core/src/integrations/family-vendor/documentSource.js'],
    // The pinned producer uses the standard Node/browser UTF-8 encoder.
    languageOptions: { globals: { TextEncoder: 'readonly' } },
  },
  {
    files: ['packages/**/*.ts', '*.config.ts'],
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports' },
      ],
    },
  },
);
