import {prepareManualDemo,finishManualDemo,writeDemoRepository,type DemoReply} from './workbench-manual-demo.ts';
import {stopOwnedChild,fixtureEnvironment,runSetupStage,acquireSetupResource,initializingRecord} from './workbench-manual-lifecycle.ts';
import {CodeSourceRepository} from '../packages/db/src/repositories/code-source-repository.ts';
import {cleanupTemporaryFixture} from './workbench-fixture-cleanup.ts';
import {createServer as createHttpServer} from 'node:http';
import assert from 'node:assert/strict';import {spawn,execFileSync,type ChildProcess} from 'node:child_process';import {createServer} from 'node:net';import {mkdtempSync,writeFileSync,rmSync,createWriteStream,readFileSync,lstatSync,existsSync,mkdirSync} from 'node:fs';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {buildGatewayApp} from '../../family-ai-platform/apps/gateway/src/app.ts';
import postgres from '../packages/db/node_modules/postgres/src/index.js';import {drizzle} from '../packages/db/node_modules/drizzle-orm/postgres-js/index.js';import {migrate} from '../packages/db/node_modules/drizzle-orm/postgres-js/migrator.js';

const mode=process.argv[2];
if(mode==='--stop'){
 const file=process.argv[3];if(!file||!/^\/dev\/shm\/canvas-manual-[A-Za-z0-9]+\/control.json$/.test(file))throw new Error('Invalid temporary fixture control file');
 const info=lstatSync(file),parent=lstatSync(join(file,'..'));if(info.isSymbolicLink()||parent.isSymbolicLink()||(info.mode&0o777)!==0o600||info.uid!==process.getuid?.())throw new Error('Private control file required');
 const control=JSON.parse(readFileSync(file,'utf8'));const origin=new URL(control.stopOrigin);if(origin.hostname!=='127.0.0.1'||origin.protocol!=='http:'||!/^\d+$/.test(origin.port)||!/^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/.test(control.token))throw new Error('Invalid loopback control');
 const response=await fetch(new URL('/stop',origin),{method:'POST',headers:{authorization:'Bearer '+control.token},signal:AbortSignal.timeout(5000)});if(response.status!==202)throw new Error('Fixture stop rejected');process.stdout.write('Temporary fixture stop requested\n');process.exit(0);
}
if(mode!=='--manual'&&mode!=='--smoke')throw new Error('Explicit --manual or --smoke is required');
const singleRepository=process.argv[4]==='--single-repository';if(process.argv[4]&&!singleRepository)throw new Error('Unknown fixture collection mode');
const seconds=Number(process.argv[3]??(mode==='--manual'?900:3));if(!Number.isInteger(seconds)||seconds<(mode==='--manual'?60:3)||seconds>(mode==='--manual'?3600:30))throw new Error('Temporary TTL outside allowed bounds');

const root=process.cwd();const node24=process.env.PROVENANCE_NODE24!;const python=process.env.PROVENANCE_PYTHON!;
if(process.env.PROVENANCE_FIXTURE_MODE!=='three-service-http'||root!=='/home/youran/Documents/Codex/2026-10-08/task')throw new Error('Fixture guard failed');
const runId=randomUUID().replaceAll('-','');const outputDirectory=join(root,'planning/manual-demo-work',runId);mkdirSync(outputDirectory,{recursive:true,mode:0o700});const env={...fixtureEnvironment(process.env),PROVENANCE_CANVAS_DATABASE:'canvas_s1_workbench_'+runId,PROVENANCE_ME_DATABASE:'me_scope_three_http_'+runId};
const dbAction=(action:string)=>{const started=performance.now();process.stdout.write(JSON.stringify({event:'database-action-start',action})+'\n');try{const value=execFileSync(python,['planning/workbench-databases.py',action],{env,encoding:'utf8',timeout:15000});process.stdout.write(JSON.stringify({event:'database-action-finished',action,elapsedMs:Math.round(performance.now()-started)})+'\n');return value;}catch(error){process.stdout.write(JSON.stringify({event:'database-action-failed',action,elapsedMs:Math.round(performance.now()-started),code:(error as NodeJS.ErrnoException).code??'UNKNOWN'})+'\n');throw error;}};
async function port(){const socket=createServer();await new Promise<void>(resolve=>socket.listen(0,'127.0.0.1',resolve));const value=(socket.address() as {port:number}).port;await new Promise<void>(resolve=>socket.close(()=>resolve()));return value;}
const canvasPort=await port(),mePort=await port();const canvasOrigin=`http://127.0.0.1:${canvasPort}`;const meOrigin=`http://127.0.0.1:${mePort}`;const directory=mkdtempSync('/dev/shm/canvas-manual-');
const setupAbort=new AbortController();const setupTimer=setTimeout(()=>setupAbort.abort(new Error('Fixture setup deadline')),90000);const setupSignal=setupAbort.signal;
let closeReason='';let requestClose!:()=>void;const closed=new Promise<void>(resolve=>requestClose=resolve);let controlServer:ReturnType<typeof createHttpServer>|undefined;let ttl:ReturnType<typeof setTimeout>|undefined;const close=(reason:string)=>{if(!closeReason){closeReason=reason;setupAbort.abort(new Error('Fixture closing'));requestClose();}};process.once('SIGINT',()=>close('SIGINT'));process.once('SIGTERM',()=>close('SIGTERM'));
let family:Awaited<ReturnType<typeof buildGatewayApp>>|undefined;let next:ChildProcess|undefined;let me:ChildProcess|undefined;let sql:ReturnType<typeof postgres>|undefined;let created=false;
const logs:Array<ReturnType<typeof createWriteStream>>=[];const stage='manual fixture setup';
function childLog(child:ChildProcess,name:string){const log=createWriteStream(join(outputDirectory,name),{flags:'wx',mode:0o600});logs.push(log);child.stdout?.pipe(log,{end:false});child.stderr?.pipe(log,{end:false});}
function sourceState(){return Object.fromEntries(['family-ai-platform','AI-Super-Canvas','me-system'].map(repo=>{if(repo==='me-system')return [repo,{commit:'8b3980a75e03ba5d191bb8da0c6fa5eaf02fd4a2',uncommitted:false,archivedSnapshot:true}];const git=(...args:string[])=>execFileSync('git',['-C',join(root,'worktrees',repo==='AI-Super-Canvas'?'canvas-me-navigation':repo),...args],{encoding:'utf8'}).trim();return [repo,{commit:git('rev-parse','HEAD'),uncommitted:git('status','--porcelain')!==''}];}));}
const sourceAtStart=sourceState();writeFileSync(join(outputDirectory,'owned-runtime.json'),JSON.stringify({ownerPid:process.pid,runId,directory,canvasDatabase:env.PROVENANCE_CANVAS_DATABASE,meDatabase:env.PROVENANCE_ME_DATABASE}),{mode:0o600});
process.stdout.write(JSON.stringify(initializingRecord(process.pid,runId,outputDirectory))+'\n');
try{
 const cbm=execFileSync('/home/youran/.local/bin/codebase-memory-mcp',['--version'],{env,encoding:'utf8',timeout:5000});assert.match(cbm,/0\.9\.0/,'Pinned CBM 0.9.0 required');
 setupSignal.throwIfAborted();created=true;dbAction('setup');setupSignal.throwIfAborted();
 const databaseUrl=`postgres://canvas_s1_migrator:canvas-migrator-password@127.0.0.1:32768/${env.PROVENANCE_CANVAS_DATABASE}`;
 const migrator=postgres(databaseUrl,{connect_timeout:5});try{await runSetupStage(setupSignal,()=>migrate(drizzle(migrator),{migrationsFolder:'worktrees/canvas-me-navigation/packages/db/migrations'}),()=>migrator.end({timeout:0}));}finally{await migrator.end({timeout:0});}setupSignal.throwIfAborted();sql=postgres(databaseUrl);
 family=await acquireSetupResource(setupSignal,()=>buildGatewayApp({databaseOpenRequest:{intent:'test-create-or-existing',simulate:'migrate-create-or-existing'},databasePath:join(directory,'family.sqlite'),deviceToken:'fixture-only-workbench-bootstrap-device',mode:'test',canvasBaseUrl:canvasOrigin,federationServices:[{serviceRef:'service:canvas',product:'canvas',token:'fixture-only-canvas-service-token'}]}),app=>app.close());

 const familyApp=family;const familyOrigin=await runSetupStage(setupSignal,()=>familyApp.listen({host:'127.0.0.1',port:0}),()=>familyApp.close());
 const familyPost=async(path:string,headers:Record<string,string>,payload?:unknown)=>{const response=await fetch(familyOrigin+path,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(payload??{}),signal:setupSignal});assert.equal(response.status,201,'Family fixture setup failed');return response.json();};
 const owner=await familyPost('/api/v1/onboarding/family',{authorization:'Bearer fixture-only-workbench-bootstrap-device','x-device-ref':'device:test'},{familyName:'隔离统一工作台Fixture',ownerName:'合成演示本人',deviceName:'Fixture初始设备'});
 const adminHeaders={authorization:`Bearer ${owner.entries.admin.token}`,'x-entry-session-ref':owner.entries.admin.entrySessionRef,host:new URL(familyOrigin).host,'x-forwarded-proto':'https'};
 const pairing=()=>familyPost(`/api/v1/admin/members/${owner.owner.personRef}/pairing-codes`,adminHeaders);const bootstrapPair=await pairing();
 const credentials={FAMILY_CANVAS_SERVICE_CREDENTIAL_FILE:'fixture-only-canvas-service-token',CANVAS_ME_SERVICE_CREDENTIAL_FILE:'fixture-only-canvas-to-me-token',ME_CANVAS_SERVICE_CREDENTIAL_FILE:'fixture-only-me-to-canvas-token'};const secrets:Record<string,string>={};
 for(const [name,value] of Object.entries(credentials)){const path=join(directory,name);writeFileSync(path,value,{mode:0o600});secrets[name]=path;}
 const principalFile=join(directory,'principal.json');writeFileSync(principalFile,JSON.stringify({familyRef:owner.family.familyRef,personRef:owner.owner.personRef}),{mode:0o600});
 next=spawn(node24,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p',String(canvasPort)],{cwd:join(root,'worktrees/canvas-me-navigation/apps/web'),env:{...env,...secrets,DATABASE_URL:databaseUrl,FAMILY_GATEWAY_ORIGIN:familyOrigin,ME_INTEGRATION_ORIGIN:meOrigin,CANVAS_PUBLIC_ORIGIN:canvasOrigin,WORKBENCH_FIXTURE_PRINCIPAL_FILE:principalFile,NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});childLog(next,'next-runtime.log');
 const waitReady=async(origin:string,path:string,expected:number)=>{for(;;){setupSignal.throwIfAborted();if(next?.exitCode!==null||(me&&me.exitCode!==null)||closeReason)throw new Error('Fixture setup stopped');try{if((await fetch(origin+path,{signal:AbortSignal.any([setupSignal,AbortSignal.timeout(1000)])})).status===expected)return;}catch(error){setupSignal.throwIfAborted();void error;}await new Promise(resolve=>setTimeout(resolve,200));}};
 await waitReady(canvasOrigin,'/api/health',200);
 let cookie='';const post=async(input:Record<string,unknown>):Promise<DemoReply>=>{setupSignal.throwIfAborted();const response=await fetch(canvasOrigin+'/api/workbench',{method:'POST',headers:{origin:canvasOrigin,'content-type':'application/json',cookie},body:JSON.stringify(input),signal:setupSignal});assert.ok(response.ok,'Demo action failed: '+input.action+' ('+response.status+')');if(input.action==='pair'){cookie=response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');assert.ok(cookie,'Fixture pairing cookie missing');return {};}return response.json();};
 await post({action:'pair',code:bootstrapPair.pairing.code,deviceName:'合成演示预置设备'});
 const demo=await prepareManualDemo(post);setupSignal.throwIfAborted();const repository=join(directory,'repository');await writeDemoRepository(repository);
 if(singleRepository){
  // Synthetic bounded lexical import: actual collector, folders and version evidence.
  writeFileSync(join(repository,'client/client.py'),"from server.app import run as right\nvalue = right\n",{mode:0o600});
  writeFileSync(join(repository,'server/app.py'),"def run():\n    return 2\n",{mode:0o600});
  mkdirSync(join(repository,'server/deep'),{mode:0o700});
  writeFileSync(join(repository,'server/deep/helper.py'),"def helper():\n    return 3\n",{mode:0o600});
 }
 setupSignal.throwIfAborted();const codeSourceId='codebase:'+randomUUID();
 const config={sourceId:codeSourceId,repositoryIdentity:'manual.demo.python.orders',familyRef:owner.family.familyRef,personRef:owner.owner.personRef,workflowId:demo.workflowId,root:repository,projectPaths:singleRepository?[]:['client','server']};
 const configFile=join(directory,'code-config.json');writeFileSync(configFile,JSON.stringify(config),{mode:0o600});
 const registrySql=sql;const registry=new CodeSourceRepository(registrySql,async()=>({familyRef:config.familyRef,personRef:config.personRef,actorContextRef:'fixture:private-configuration'}));await runSetupStage(setupSignal,()=>registry.registerConfigured({sourceId:config.sourceId,repositoryIdentity:config.repositoryIdentity,familyRef:config.familyRef,personRef:config.personRef,workflowId:config.workflowId,label:'合成Python订单示例 · 静态关联待审'}),()=>registrySql.end({timeout:0}));
 me=spawn(python,['worktrees/canvas-me-navigation/scripts/workbench-production-compatible-me.py'],{cwd:root,env:{...env,PROVENANCE_ME_URL:`postgresql+psycopg://me_scope_fixture:fixture-only-me-password@172.31.0.3:5432/${env.PROVENANCE_ME_DATABASE}`,PROVENANCE_CANVAS_ORIGIN:canvasOrigin,PROVENANCE_ME_PORT:String(mePort),MANUAL_DEMO_CODE_CONFIG:configFile},stdio:['ignore','pipe','pipe']});childLog(me,'me-runtime.log');
 await waitReady(meOrigin,'/',400);const codeImportReceipt=await finishManualDemo(post,demo,codeSourceId);
 const member=await familyPost('/api/v1/admin/members',adminHeaders,{displayName:'合成隔离验证成员',familyRole:'adult'});const foreignPair=await familyPost(`/api/v1/admin/members/${member.member.personRef}/pairing-codes`,adminHeaders);const pair=await pairing();
 const demoManifest=join(outputDirectory,'demo.json');writeFileSync(demoManifest,JSON.stringify({...demo,codeSourceId,codeImportReceipt,foreignPairingCode:foreignPair.pairing.code,reviewInstructions:'全部待审。用户在正常Proposal/图谱审核界面主动确认；启动脚本未批准任何候选。'}),{mode:0o600});

 const stopToken=randomUUID();controlServer=createHttpServer((request,response)=>{if(request.method!=='POST'||request.url!=='/stop'||request.headers.authorization!=='Bearer '+stopToken){response.writeHead(403);response.end();return;}response.writeHead(202,{'Content-Type':'application/json'});response.end('{"temporaryFixture":"stopping"}');close('explicit stop');});await new Promise<void>(resolve=>controlServer!.listen(0,'127.0.0.1',resolve));const stopOrigin=`http://127.0.0.1:${(controlServer.address() as {port:number}).port}`;const controlFile=join(directory,'control.json');writeFileSync(controlFile,JSON.stringify({stopOrigin,token:stopToken,pid:process.pid}),{mode:0o600});
 setupSignal.throwIfAborted();for(const [child,name] of [[next,'Canvas'],[me,'ME']] as const)child!.once('exit',()=>close(name+' child exited'));
 clearTimeout(setupTimer);ttl=setTimeout(()=>close('TTL expired'),seconds*1000);
 writeFileSync(join(outputDirectory,'owned-runtime.json'),JSON.stringify({ownerPid:process.pid,runId,directory,canvasDatabase:env.PROVENANCE_CANVAS_DATABASE,meDatabase:env.PROVENANCE_ME_DATABASE,origins:{canvas:canvasOrigin,family:familyOrigin,me:meOrigin,control:stopOrigin},childPids:{canvas:next.pid,me:me.pid},controlFile,demoManifest}),{mode:0o600});
 process.stdout.write(JSON.stringify({event:'ready',temporaryFixture:true,mode:mode==='--manual'?'manual':'smoke',origin:canvasOrigin,sourceAtStart,expiresAt:new Date(Date.now()+seconds*1000).toISOString(),pairingCode:pair.pairing.code,runId,outputDirectory,demoManifest,demo:{...demo,codeSourceId,codeImportReceipt},controlFile,realAgentVerified:false,manualHumanCheck:false})+'\n');

 await closed;process.stdout.write(JSON.stringify({event:'stopping',reason:closeReason})+'\n');
}catch(error){process.stderr.write(JSON.stringify({event:'failed',stage,error:error instanceof Error?error.message:'unknown'})+'\n');process.exitCode=1;}
finally{clearTimeout(setupTimer);clearTimeout(ttl);const failures=await cleanupTemporaryFixture([
 {name:'stop listener',run:async()=>{if(controlServer)await new Promise<void>(resolve=>controlServer!.close(()=>resolve()));}},
 {name:'Canvas child',run:()=>stopOwnedChild(next)},{name:'ME child',run:()=>stopOwnedChild(me)},
 {name:'Family',run:async()=>{if(family)await family.close();}},
 {name:'database connection',run:async()=>{if(sql)await sql.end({timeout:0});}},
 {name:'logs',run:()=>{for(const log of logs)log.end();}},
 {name:'test databases',run:()=>{if(created)dbAction('cleanup');}},
 {name:'temporary credentials',run:()=>rmSync(directory,{recursive:true,force:true})}
]);if(failures.length)process.exitCode=1;process.stdout.write(JSON.stringify({event:'cleaned',directoryRemoved:!existsSync(directory),databaseCleanup:!failures.includes('test databases'),failures,canvasDatabase:env.PROVENANCE_CANVAS_DATABASE,meDatabase:env.PROVENANCE_ME_DATABASE})+'\n');}
