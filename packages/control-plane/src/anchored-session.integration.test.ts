import {randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it} from 'vitest';
import {DeterministicFakeRuntime} from '@ai-super-canvas/ai';
import {createPostgresControlPlaneRepository,createProcessSql} from '@ai-super-canvas/db';
import {SessionService} from './session-service';import {RunEventPump} from './run-event-pump';
const repository=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);const sql=createProcessSql(process.env.DATABASE_URL!);
const runtime=new DeterministicFakeRuntime();const pump=new RunEventPump(repository,runtime);const service=new SessionService(repository,runtime,pump);
beforeEach(async()=>{await repository.resetTestData();});afterAll(async()=>{await repository.close();await sql.end();});
it('provisions the existing exact-anchor Session with stable command receipt and distinct persisted node',async()=>{
 const seeded=await service.bootstrapLocalAlpha({commandId:randomUUID(),authSubject:'local:anchored-fixture',displayName:'Fixture'});const actor={accountId:seeded.accountId,authSubject:'local:anchored-fixture'};
 const revisionId=randomUUID();await sql`INSERT INTO trunk_revisions(id,workflow_id,revision_number,content,content_hash,created_by_account_id) VALUES(${revisionId},${seeded.workflowId},2,${sql.json({type:'doc',content:[{type:'text',text:'中文🚀 exact branch'}]})},${'a'.repeat(64)},${actor.accountId})`;await sql`UPDATE workflows SET current_trunk_revision_id=${revisionId} WHERE id=${seeded.workflowId}`;
 const command={kind:'anchor-trunk' as const,commandId:randomUUID(),workflowId:seeded.workflowId,sourceRevisionId:revisionId,agentBindingId:seeded.agentBindingId,title:'🚀 branch',anchor:{sourceKind:'trunk-revision' as const,sourceId:revisionId,selector:{kind:'text-quote' as const,exact:'🚀',startCodePoint:2,endCodePoint:3}}};
 const created=await service.createAnchoredSession({actor,command});expect(created.status).toBe('active');expect(await service.createAnchoredSession({actor,command})).toEqual(created);
 const hydrated=await repository.hydrateWorkflow({actor,workflowId:seeded.workflowId});expect(hydrated.blocks.map(block=>block.session.id)).toContain(created.sessionId);expect(hydrated.anchors[0]!.selector).toMatchObject({exact:'🚀',startCodePoint:2,endCodePoint:3});
 const another=await service.createAnchoredSession({actor,command:{...command,commandId:randomUUID(),title:'Second'}});expect(another.sessionId).not.toBe(created.sessionId);
 await expect(service.createAnchoredSession({actor,command:{...command,title:'Changed'}})).rejects.toThrow();
});
