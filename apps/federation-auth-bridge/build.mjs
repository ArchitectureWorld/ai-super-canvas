import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';

await build({
  bundle: true,
  entryPoints: ['src/server.ts'],
  format: 'esm',
  outfile: 'dist/server.mjs',
  platform: 'node',
  target: 'node24',
  sourcemap: false,
  legalComments: 'none',
});

await copyFile('runtime/rename_noreplace.py', 'dist/rename_noreplace.py');
