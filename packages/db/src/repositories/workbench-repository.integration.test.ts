import {randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it} from 'vitest';
import postgres from 'postgres';
import {createPostgresControlPlaneRepository} from './postgres-control-plane-repository';
import {WorkbenchRepository} from './workbench-repository';
const sql=postgres(process.env.DATABASE_URL!);const control=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
let identity={familyRef:'family:workbench',personRef:'person:owner',actorContextRef:'actor-context:fixture'};
const repo=new WorkbenchRepository(sql,async()=>identity);
let workflowId:string,sessionId:string;
beforeEach(async()=>{
 identity={familyRef:'family:workbench',personRef:'person:owner',actorContextRef:'actor-context:fixture'};await control.resetTestData();await sql`DELETE FROM workbench_commands`;
 const result=await control.createFamilyWorkflow({actor:{...identity,personDisplayName:'Fixture'},deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'work:fixture',uri:'ai://family-ai/work/work:fixture'},sourceSequence:0,title:'Private project',goal:'Trace 中文🚀 source',summary:'',agentRef:'agent:fixture',messageRefs:[],assets:[],idempotencyKey:'workbench-fixture-key'}});workflowId=result.workflow.id;sessionId=result.rootSession.id;
});
afterAll(async()=>{await sql.end();await control.close();});
it('opens a persisted unconfigured root without falsely inventing a runtime configuration',async()=>{
 expect(await repo.list()).toEqual([{id:workflowId,title:'Private project'}]);
 const project=await repo.open(workflowId);expect(project).toMatchObject({id:workflowId,title:'Private project',trunkText:'Trace 中文🚀 source',rootSessionId:sessionId});expect(project.blocks).toEqual([expect.objectContaining({id:sessionId,runtime:'unconfigured',messages:[]})]);
});
it('denies foreign owner before reading project names, blocks or ledger replay',async()=>{
 await repo.reserve('test-command','same payload');identity={...identity,personRef:'person:foreign'};expect(await repo.list()).toEqual([]);await expect(repo.open(workflowId)).rejects.toThrow('FORBIDDEN');
 expect(await repo.reserve('test-command','same payload')).toMatchObject({fresh:true});
});
it('filters persisted revoked source blocks and does not return hidden anchors or message counts',async()=>{
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,false)`;
 const project=await repo.open(workflowId);expect(project.blocks).toEqual([]);expect(project.rootSessionId).toBeNull();
});
it('persists same-key command intent and rejects changed payload, without repeating unknown mutations',async()=>{
 expect(await repo.reserve('test-command','same payload')).toMatchObject({fresh:true,phase:'creating_work'});
 expect(await repo.reserve('test-command','same payload')).toMatchObject({fresh:false,phase:'creating_work'});
 await expect(repo.reserve('test-command','changed payload')).rejects.toThrow('CONFLICT');
 await repo.storeWork('test-command','work:fixture');expect(await repo.reserve('test-command','same payload')).toMatchObject({fresh:false,phase:'work_known',workRef:'work:fixture'});
});
it('rechecks live identity and revocation for every cached open',async()=>{
 await repo.open(workflowId);await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${workflowId}`;expect(await repo.list()).toEqual([]);await expect(repo.open(workflowId)).rejects.toThrow('FORBIDDEN');
});

it('retains authoritative Family conversion references across work-known retry and persisted project reopen',async()=>{const sourceConversion={conversionRef:'chat-work-conversion:fixture',homeChatStreamRef:'home-chat:fixture',sourceMessageRefs:['message:fixture'],workConversationRef:'work:fixture'};await repo.reserve('converted-command','conversion');await repo.storeWork('converted-command','work:fixture',{sourceConversion});expect((await repo.reserve('converted-command','conversion')).result).toEqual({sourceConversion});await repo.complete('converted-command',{workflowId,workRef:'work:fixture',sourceConversion});expect((await repo.open(workflowId)).sourceConversion).toEqual(sourceConversion);identity={...identity,personRef:'person:foreign'};await expect(repo.open(workflowId)).rejects.toThrow('FORBIDDEN');});

it('shows persisted completed text and excludes partial or failed messages',async()=>{const [link]=await sql`SELECT account_id FROM family_workflow_links WHERE workflow_id=${workflowId}`;for(const [ordinal,status] of ['completed','partial','failed'].entries())await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) VALUES(${randomUUID()},${workflowId},${sessionId},${ordinal},'user',${link.account_id},${sql.json({type:'text',text:'真实完成消息 中文🚀 '+status})},${status})`;expect((await repo.open(workflowId)).blocks[0]!.messages).toEqual([expect.objectContaining({text:'真实完成消息 中文🚀 completed'})]);});
it('does not return a project name revoked during the final live identity wait',async()=>{
 let calls=0;let ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>{ready=resolve;});const released=new Promise<void>(resolve=>{release=resolve;});const guarded=new WorkbenchRepository(sql,async()=>{if(++calls===2){ready();await released;}return identity;});const result=guarded.list();await waiting;try{await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${workflowId}`;}finally{release();}expect(await result).toEqual([]);
});
it('persists native personal Chat provenance without a fabricated Home stream and keeps owner isolation',async()=>{const sourceConversion={sourceKind:'personal_chat',conversionRef:'chat-work-conversion:personal-fixture',chatRef:'chat:fixture',sourceMessageRefs:['message:personal'],workConversationRef:'work:fixture'};await repo.reserve('personal-converted-command','native-personal-conversion');await repo.storeWork('personal-converted-command','work:fixture',{sourceConversion});await repo.complete('personal-converted-command',{workflowId,workRef:'work:fixture',sourceConversion});expect((await repo.open(workflowId)).sourceConversion).toEqual(sourceConversion);expect((await repo.open(workflowId)).sourceConversion).not.toHaveProperty('homeChatStreamRef');identity={...identity,personRef:'person:foreign'};await expect(repo.open(workflowId)).rejects.toThrow('FORBIDDEN');});

async function createOverviewProject(personRef:string,key:string){return control.createFamilyWorkflow({actor:{...identity,personRef,personDisplayName:personRef},deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:`work:${key.toLowerCase().replaceAll(' ','-')}`,uri:`ai://family-ai/work/work:${key.toLowerCase().replaceAll(' ','-')}`},sourceSequence:0,title:key,goal:'Goal',summary:'',agentRef:'agent:fixture',messageRefs:[],assets:[],idempotencyKey:`overview-${key}-fixture`}});}
function pausedOverview(call:number){let calls=0,ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>{ready=resolve;});const released=new Promise<void>(resolve=>{release=resolve;});const guarded=new WorkbenchRepository(sql,async()=>{if(++calls===call){ready();await released;}return {...identity};});return {guarded,waiting,release:()=>release()};}
it('overview uses real owned Workflow identities and leaves content counts and coverage unknown',async()=>{const second=await createOverviewProject(identity.personRef,'Second owned');const foreign=await createOverviewProject('person:foreign','Foreign private');const [own]=await sql`SELECT account_id FROM family_workflow_links WHERE workflow_id=${workflowId}`;const [foreignWorkflow]=await sql`SELECT workspace_id FROM workflows WHERE id=${foreign.workflow.id}`;await sql`INSERT INTO workspace_members(workspace_id,account_id,role) VALUES(${foreignWorkflow.workspace_id},${own.account_id},'viewer')`;const overview=await repo.overview();expect(overview).toMatchObject({scope:{familyRef:identity.familyRef,personRef:identity.personRef},visibleProjectCount:2,projectSizing:'equal',container:{semantics:'presentation_only'},edges:[]});expect(overview.projects.map(p=>p.workflowId).sort()).toEqual([workflowId,second.workflow.id].sort());expect(JSON.stringify(overview)).not.toContain('Foreign private');for(const p of overview.projects){expect(Object.values(p.contentCounts)).toEqual(Array(4).fill({status:'unknown'}));expect(p.parsingCoverage).toEqual({status:'unknown'});}});
it('overview excludes foreign identities and persisted revoked links without changing legacy list shape',async()=>{expect(await repo.list()).toEqual([{id:workflowId,title:'Private project'}]);identity={...identity,personRef:'person:foreign'};expect((await repo.overview()).projects).toEqual([]);identity={...identity,personRef:'person:owner'};await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${workflowId}`;expect(await repo.overview()).toMatchObject({visibleProjectCount:0,projects:[]});});
it('overview excludes lost workspace membership and changed Workflow creator',async()=>{await sql`DELETE FROM workspace_members WHERE workspace_id=(SELECT workspace_id FROM workflows WHERE id=${workflowId})`;expect((await repo.overview()).projects).toEqual([]);await sql`INSERT INTO workspace_members(workspace_id,account_id,role) SELECT w.workspace_id,l.account_id,'owner' FROM workflows w JOIN family_workflow_links l ON l.workflow_id=w.id WHERE w.id=${workflowId}`;expect((await repo.overview()).visibleProjectCount).toBe(1);const other=await createOverviewProject('person:other','Another owner');const [account]=await sql`SELECT account_id FROM family_workflow_links WHERE workflow_id=${other.workflow.id}`;await sql`UPDATE workflows SET created_by_account_id=${account.account_id} WHERE id=${workflowId}`;expect((await repo.overview()).projects).toEqual([]);});
it('overview re-filters project permission after the initial SQL during the post-query Family wait',async()=>{const paused=pausedOverview(2);const result=paused.guarded.overview();await paused.waiting;try{await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${workflowId}`;}finally{paused.release();}expect(await result).toMatchObject({visibleProjectCount:0,projects:[]});});
it('overview rejects Family identity drift after its initial SQL',async()=>{const paused=pausedOverview(2);const result=paused.guarded.overview();const denial=expect(result).rejects.toThrow('FORBIDDEN');await paused.waiting;identity={...identity,personRef:'person:foreign'};paused.release();await denial;});
it('overview rejects late Family failure after its final actual SQL before returning titles',async()=>{let calls=0;const guarded=new WorkbenchRepository(sql,async()=>{if(++calls===3)throw new Error('FORBIDDEN');return {...identity};});await expect(guarded.overview()).rejects.toThrow('FORBIDDEN');});
it('overview rejects identity drift during its final actual SQL boundary',async()=>{const paused=pausedOverview(3);const result=paused.guarded.overview();const denial=expect(result).rejects.toThrow('FORBIDDEN');await paused.waiting;identity={...identity,familyRef:'family:foreign'};paused.release();await denial;});
it('overview holds current project authority through the final Family wait; committed revocation denies the next read',async()=>{
 const paused=pausedOverview(3);const result=paused.guarded.overview();await paused.waiting;
 const revocationSql=postgres(process.env.DATABASE_URL!,{max:1});const [backend]=await revocationSql`SELECT pg_backend_pid() AS pid`;
 let revoked=false;const revoke=revocationSql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${workflowId}`.then(()=>{revoked=true;});
 try{
  let blocked=false;
  for(let attempt=0;attempt<100;attempt++){
   const [activity]=await sql`SELECT wait_event_type FROM pg_stat_activity WHERE pid=${backend!.pid}`;
   if(activity?.wait_event_type==='Lock'){blocked=true;break;}
   await new Promise(resolve=>setTimeout(resolve,20));
  }
  expect(blocked).toBe(true);expect(revoked).toBe(false);paused.release();
  expect((await result).projects.map(p=>p.workflowId)).toEqual([workflowId]);await revoke;
  expect((await repo.overview()).projects).toEqual([]);
 }finally{paused.release();await result.catch(()=>{});await revoke;await revocationSql.end();}
});

it('does not release content for a revoked captured source, another project or another owner',async()=>{
 await expect(repo.guardContentRead(workflowId,['canvas:session:'+randomUUID()],async()=>({secret:'must not return'}))).rejects.toThrow('FORBIDDEN');
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,true)`;
 await expect(repo.guardContentRead(workflowId,['canvas:session:'+sessionId],async()=>({secret:'must not return'}))).rejects.toThrow('FORBIDDEN');
 identity={...identity,personRef:'person:foreign'};await expect(repo.guardContentRead(workflowId,[],async()=>({secret:'must not return'}))).rejects.toThrow('FORBIDDEN');
});
it('holds the Workflow authority epoch through the final asynchronous content release',async()=>{
 let entered!:()=>void,released!:()=>void;const ready=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{released=resolve;});
 const reading=repo.guardContentRead(workflowId,['canvas:session:'+sessionId],async()=>{entered();await gate;return {read:'authorized'};});await ready;
 try{
  let code:string|undefined;try{await sql.begin(async tx=>{await tx`SET LOCAL lock_timeout='100ms'`;await tx`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,false)`;});}catch(error){code=(error as {code?:string}).code;}
  expect(code).toBe('55P03');
 }finally{released();}
 expect(await reading).toEqual({read:'authorized'});
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,false)`;
 await expect(repo.guardContentRead(workflowId,['canvas:session:'+sessionId],async()=>({read:'obsolete'}))).rejects.toThrow('FORBIDDEN');
});
