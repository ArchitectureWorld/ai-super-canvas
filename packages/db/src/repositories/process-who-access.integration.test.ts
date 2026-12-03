import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, expect, it } from 'vitest';
import { createPostgresControlPlaneRepository } from './postgres-control-plane-repository';
import { ProcessAccessRepository, type ProcessAccessIdentity } from './process-access-repository';
const sql=postgres(process.env.DATABASE_URL!);const control=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
// This file does not reset a shared database; keep every fixture identity unique.
const fixtureId=randomUUID();const workId='who-private-'+fixtureId;const workUri='ai://family-ai/work/'+workId;
const actor={familyRef:'family:who-private-'+fixtureId,personRef:'person:who-private-'+fixtureId,personDisplayName:'Fixture'};
let identity:ProcessAccessIdentity={...actor,actorContextRef:'actor-context:fixture',sourceWorkUri:workUri};
const access=new ProcessAccessRepository(sql,async()=>identity);
async function fixture(){const result=await control.createFamilyWorkflow({actor,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:fixture',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:workId,uri:workUri},sourceSequence:0,title:'Private',goal:'Goal',summary:'',messageRefs:[],assets:[],idempotencyKey:'who-private-'+fixtureId}});const [link]=await sql`SELECT root_session_id FROM family_workflow_links WHERE workflow_id=${result.workflow.id}`;return {workflowId:result.workflow.id,sourceId:`canvas:session:${link!.root_session_id}`};}
afterAll(async()=>{await sql.end();await control.close();});
it('binds private Who read to the verified exact Family Work, including a missing Work denial',async()=>{
 const f=await fixture();identity={...identity,sourceWorkUri:'ai://family-ai/work/foreign'};
 await expect(access.authorize({workflowId:f.workflowId,action:'read',requirePrivateWho:true})).rejects.toThrow('FORBIDDEN');
 identity={...identity,sourceWorkUri:undefined};
 await expect(access.authorize({workflowId:f.workflowId,action:'read',requirePrivateWho:true})).rejects.toThrow('FORBIDDEN');
 identity={...identity,sourceWorkUri:workUri};
 expect((await access.authorize({workflowId:f.workflowId,action:'read',requirePrivateWho:true})).allowedSourceIds).toEqual([f.sourceId]);
 identity={...identity,personRef:'person:foreign-member'};
 await expect(access.authorize({workflowId:f.workflowId,action:'read',requirePrivateWho:true})).rejects.toThrow('FORBIDDEN');
 identity={...identity,personRef:actor.personRef};
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${f.workflowId},${f.sourceId.slice('canvas:session:'.length)},false,false)`;
 expect((await access.authorize({workflowId:f.workflowId,action:'read',requirePrivateWho:true})).allowedSourceIds).toEqual([]);
 await expect(access.authorize({workflowId:f.workflowId,action:'read',sourceIds:[f.sourceId],requirePrivateWho:true})).rejects.toThrow('FORBIDDEN');
 await expect(access.authorize({workflowId:f.workflowId,action:'write',requirePrivateWho:true})).rejects.toThrow('FORBIDDEN');
 await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${f.workflowId}`;
 await expect(access.authorize({workflowId:f.workflowId,action:'read',requirePrivateWho:true})).rejects.toThrow('FORBIDDEN');
});
