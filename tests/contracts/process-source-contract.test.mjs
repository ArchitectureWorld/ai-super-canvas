import {URL} from 'node:url';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { canvasProcessSnapshotSchema } from '../../packages/core/src/index.ts';
import { canvasProcessSnapshotSchema as runtimeSchema } from '../../packages/core/src/integrations/family-vendor/processSource.js';

it('consumes the pinned Family snapshot schema and generated ESM runtime', async () => {
  const root = new URL('../../packages/core/src/integrations/family-vendor/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
  expect(manifest.uncommittedProducer).toBe(false);
  for (const [name, hash] of Object.entries({ ...manifest.files, ...manifest.generatedFiles })) {
    expect(createHash('sha256').update(await readFile(new URL(name, root))).digest('hex')).toBe(hash);
  }
  const invalid = { protocolVersion: 1, ownerRef: 'person:forged' };
  expect(canvasProcessSnapshotSchema.safeParse(invalid).success).toBe(false);
  expect(runtimeSchema.safeParse(invalid).success).toBe(false);
});
it.each(['packages/contracts/src/processScan.ts','notes.txt'])('refuses an uncommitted Family producer file %s before writing consumer files',async dirtyPath=>{
 const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join,dirname}=await import('node:path');const {execFileSync,spawnSync}=await import('node:child_process');const temporary=await mkdtemp(join(tmpdir(),'canvas-dirty-producer-'));
 try{execFileSync('git',['init','-q',temporary]);execFileSync('git',['-C',temporary,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','fixture']);await mkdir(dirname(join(temporary,dirtyPath)),{recursive:true});await writeFile(join(temporary,dirtyPath),'dirty fixture');const result=spawnSync(process.execPath,['scripts/vendor-family-contracts.mjs',temporary],{encoding:'utf8'});expect(result.status).toBe(1);expect(result.stderr).toMatch(/Refusing uncommitted Family producer contracts/);}finally{await rm(temporary,{recursive:true,force:true});}
});
