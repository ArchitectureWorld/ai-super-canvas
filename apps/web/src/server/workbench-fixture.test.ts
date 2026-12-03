import {mkdtemp,writeFile,rm,chmod} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {expect,it} from 'vitest';import {loadWorkbenchFixtureConfig} from './workbench-fixture';
it('does not activate deterministic runtime without explicit fixture configuration',async()=>{expect(await loadWorkbenchFixtureConfig({})).toBeNull();});
it('fails closed for normal databases, unsafe origins and unprotected principal files',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'workbench-config-'));const path=join(directory,'principal.json');
 try{await writeFile(path,JSON.stringify({familyRef:'family:fixture',personRef:'person:fixture'}),{mode:0o600});const env={WORKBENCH_FIXTURE_PRINCIPAL_FILE:path,DATABASE_URL:'postgres://fixture:fixture@127.0.0.1:5432/canvas_s1_workbench_'+'a'.repeat(32),FAMILY_GATEWAY_ORIGIN:'http://127.0.0.1:30001',CANVAS_PUBLIC_ORIGIN:'http://127.0.0.1:30002',ME_INTEGRATION_ORIGIN:'http://127.0.0.1:30003'};
 expect(await loadWorkbenchFixtureConfig(env)).toEqual({familyRef:'family:fixture',personRef:'person:fixture'});
 await expect(loadWorkbenchFixtureConfig({...env,DATABASE_URL:'postgres://fixture:fixture@127.0.0.1:5432/production'})).rejects.toThrow();
 await expect(loadWorkbenchFixtureConfig({...env,FAMILY_GATEWAY_ORIGIN:'https://production.example'})).rejects.toThrow();
 await chmod(path,0o644);await expect(loadWorkbenchFixtureConfig(env)).rejects.toThrow();await chmod(path,0o600);await writeFile(path,'{}',{mode:0o600});await expect(loadWorkbenchFixtureConfig(env)).rejects.toThrow();
 }finally{await rm(directory,{recursive:true});}
});
