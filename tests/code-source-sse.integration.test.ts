import {randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it} from 'vitest';
import {CanvasEventRepository,CodeSourceRepository,createProcessSql,createPostgresControlPlaneRepository} from '../packages/db/src';
import {makeWorkbenchEventsHandler} from '../apps/web/src/server/workbench-events';
const sql=createProcessSql(process.env.DATABASE_URL!);const control=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const owner={familyRef:'family:code-sse',personRef:'person:owner',actorContextRef:'actor-context:code-sse',personDisplayName:'SSE owner'};
let workflowId:string,sessionId:string,sourceUuid:string;
const sourceId=()=>`codebase:${sourceUuid}`;
const live=async()=>({...owner});
beforeEach(async()=>{
 await control.resetTestData();const work=await control.createFamilyWorkflow({actor:owner,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'code-sse',uri:'ai://family-ai/work/code-sse'},sourceSequence:0,title:'Code SSE',goal:'Source revocation',summary:'',messageRefs:[],assets:[],idempotencyKey:'code-sse'}});
 workflowId=work.workflow.id;sessionId=work.rootSession.id;sourceUuid=randomUUID();await new CodeSourceRepository(sql,live).registerConfigured({workflowId,sourceId:sourceId(),repositoryIdentity:'repo:sse',label:'SSE source',familyRef:owner.familyRef,personRef:owner.personRef});
});
afterAll(async()=>{await sql.end();await control.close();});
it.each(['read','write','enabled'] as const)('reflects code-only %s revocation in stream snapshots while session rights stay unchanged',async kind=>{
 const events=new CanvasEventRepository(sql,live,workflowId);expect((await events.open(null)).sources).toContainEqual({id:sourceId(),write:true});
 if(kind==='read')await sql`UPDATE code_sources SET read_allowed=false WHERE source_id=${sourceUuid}`;
 else if(kind==='write')await sql`UPDATE code_sources SET write_allowed=false WHERE source_id=${sourceUuid}`;
 else await sql`UPDATE code_sources SET enabled=false WHERE source_id=${sourceUuid}`;
 const snapshot=await events.poll(0);expect(snapshot.sources).toContainEqual({id:sessionId,write:true});expect(snapshot.sources.filter(source=>source.id===sourceId())).toEqual(kind==='write'?[{id:sourceId(),write:false}]:[]);
});
it('binds code snapshot rights to the Workflow owner and excludes a foreign-person source',async()=>{
 const foreign=randomUUID();await sql`INSERT INTO code_sources(source_id,workflow_id,family_ref,person_ref,repository_identity,label) VALUES(${foreign},${workflowId},${owner.familyRef},'person:foreign','repo:foreign','Foreign')`;
 const snapshot=await new CanvasEventRepository(sql,live,workflowId).open(null);expect(snapshot.sources).toContainEqual({id:sourceId(),write:true});expect(snapshot.sources.some(source=>source.id===`codebase:${foreign}`)).toBe(false);
 await expect(new CanvasEventRepository(sql,async()=>({...owner,personRef:'person:foreign'}),workflowId).open(null)).rejects.toThrow('FORBIDDEN');
});
it.each(['read','write'] as const)('rejects output after code %s revocation during the final issuer proof',async kind=>{
 let calls=0;const events=new CanvasEventRepository(sql,async()=>{if(++calls===3){if(kind==='read')await sql`UPDATE code_sources SET read_allowed=false WHERE source_id=${sourceUuid}`;else await sql`UPDATE code_sources SET write_allowed=false WHERE source_id=${sourceUuid}`;}return {...owner};},workflowId);
 await expect(events.open(null)).rejects.toThrow('FORBIDDEN');expect(calls).toBe(3);
});
it('excludes code sources bound to another Workflow even for the same owner',async()=>{
 const other=await control.createFamilyWorkflow({actor:owner,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'other-code-sse',uri:'ai://family-ai/work/other-code-sse'},sourceSequence:0,title:'Other code SSE',goal:'Workflow boundary',summary:'',messageRefs:[],assets:[],idempotencyKey:'other-code-sse'}});
 const otherUuid=randomUUID();await new CodeSourceRepository(sql,live).registerConfigured({workflowId:other.workflow.id,sourceId:`codebase:${otherUuid}`,repositoryIdentity:'repo:other-sse',label:'Other source',familyRef:owner.familyRef,personRef:owner.personRef});
 const snapshot=await new CanvasEventRepository(sql,live,workflowId).open(null);expect(snapshot.sources).toContainEqual({id:sourceId(),write:true});expect(snapshot.sources.some(source=>source.id===`codebase:${otherUuid}`)).toBe(false);
});
it('never uses an allowed code source ID to authorize a session event',async()=>{
 const events=new CanvasEventRepository(sql,live,workflowId);const initial=await events.open(null);const [workflow]=await sql`SELECT created_by_account_id AS account_id,workspace_id FROM workflows WHERE id=${workflowId}`;const eventId=randomUUID();
 await sql`INSERT INTO domain_events(id,account_id,workspace_id,workflow_id,aggregate_type,aggregate_id,aggregate_sequence,event_type,event_version,payload,occurred_at) VALUES(${eventId},${workflow!.account_id},${workflow!.workspace_id},${workflowId},'workflow',${workflowId},${initial.sequence+1},'canvas.proposal.accepted',1,${sql.json({sourceSessionId:sourceId()})},now())`;
 expect((await events.poll(initial.sequence)).events).toEqual([]);expect((await events.proof(eventId)).visible).toBe(false);
});
it.each(['read','write'] as const)('emits authority-invalidated and closes a live stream after code-only %s revocation',async kind=>{
 const handler=makeWorkbenchEventsHandler({publicOrigin:'http://127.0.0.1:34000',session:async()=>({...owner,contextRef:owner.actorContextRef,displayName:'Owner',expiresAt:new Date(Date.now()+60000).toISOString()}),backend:()=>new CanvasEventRepository(sql,live,workflowId)});
 const result=await handler(new Request(`http://127.0.0.1:34000/events?workflowId=${workflowId}`,{headers:{origin:'http://127.0.0.1:34000'}}));expect(result.status).toBe(200);const reader=result.body!.getReader();const decode=(value:Uint8Array|undefined)=>new TextDecoder().decode(value);
 try{expect(decode((await reader.read()).value)).toContain('event: ready');expect(decode((await reader.read()).value)).toContain('event: refresh');if(kind==='read')await sql`UPDATE code_sources SET read_allowed=false WHERE source_id=${sourceUuid}`;else await sql`UPDATE code_sources SET write_allowed=false WHERE source_id=${sourceUuid}`;expect(decode((await reader.read()).value)).toContain('event: authority-invalidated');expect((await reader.read()).done).toBe(true);}finally{await reader.cancel();}
});
