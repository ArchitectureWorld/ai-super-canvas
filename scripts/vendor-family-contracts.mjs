import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import ts from 'typescript';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';

const producer = process.argv[2];
if (!producer) throw new Error('Usage: node scripts/vendor-family-contracts.mjs <Family checkout>');
const root = resolve(producer);
const destination = fileURLToPath(new URL('../packages/core/src/integrations/family-vendor/', import.meta.url));
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const producerStatus = git('status', '--porcelain');
if (producerStatus !== '') throw new Error('Refusing uncommitted Family producer contracts');
const manifest = { producer: 'ArchitectureWorld/family-ai-platform', baseCommit: git('rev-parse', 'HEAD'), uncommittedProducer: producerStatus !== '', files: {}, generatedFiles: {}, compilerVersion: ts.version };
await mkdir(destination, { recursive: true });
for (const name of ['integrations.ts', 'federation.ts', 'workAuthorization.ts', 'processSource.ts', 'processScan.ts', 'reviewCommand.ts', 'graphSlice.ts', 'chatWork.ts', 'personalChats.ts', 'projectOverview.ts', 'projectTransfer.ts', 'codeSource.ts', 'documentSource.ts', 'who.ts']) {
  const bytes = await readFile(resolve(root, 'packages/contracts/src', name));
  await writeFile(resolve(destination, name), bytes);
  manifest.files[name] = createHash('sha256').update(bytes).digest('hex');
  // ESM producer sources use .js specifiers. Emit their runtime siblings rather
  // than editing the pinned TypeScript snapshot for the consumer bundler.
  const compiled = ts.transpileModule(bytes.toString('utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    fileName: name,
  }).outputText;
  const runtimeName = name.replace(/\.ts$/, '.js');
  await writeFile(resolve(destination, runtimeName), compiled);
  manifest.generatedFiles[runtimeName] = createHash('sha256').update(compiled).digest('hex');
}
await writeFile(resolve(destination, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
