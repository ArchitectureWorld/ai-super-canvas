import {randomUUID} from 'node:crypto';
import {afterAll,beforeEach,expect,it} from 'vitest';
import {DeterministicFakeRuntime} from '../packages/ai/src';
import {RunEventPump,SessionService} from '../packages/control-plane/src';
import {createPostgresControlPlaneRepository,createProcessSql} from '../packages/db/src';
import {CanvasProposalRepository} from '../packages/db/src/repositories/canvas-proposal-repository';
const sql=createProcessSql(process.env.DATABASE_URL!);const control=createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
let identity={familyRef:'family:proposal-fixture',personRef:'person:owner',actorContextRef:'actor-context:fixture'};
let workflowId:string,sessionId:string,messageId:string,baseRevisionId:string,ownerId:string;
function repository(){return new CanvasProposalRepository(sql,async()=>identity);}
beforeEach(async()=>{
 await control.resetTestData();identity={familyRef:'family:proposal-fixture',personRef:'person:owner',actorContextRef:'actor-context:fixture'};
 const runtime=new DeterministicFakeRuntime();const pump=new RunEventPump(control,runtime);const service=new SessionService(control,runtime,pump);
 const boot=await service.bootstrapLocalAlpha({commandId:randomUUID(),authSubject:'proposal-fixture',displayName:'Fixture'});workflowId=boot.workflowId;baseRevisionId=boot.trunkRevisionId;ownerId=boot.accountId;
 const actor={accountId:ownerId,authSubject:'proposal-fixture'};
 const session=await service.createRootSession({actor,commandId:randomUUID(),workflowId,agentBindingId:boot.agentBindingId,title:'Source branch'});sessionId=session.sessionId;
 const run=await service.startRun({actor,commandId:randomUUID(),sessionId,idempotencyKey:randomUUID(),content:'决定保留独立来源。'});await pump.waitForIdle(run.runId);
 const [message]=await sql`SELECT id FROM messages WHERE session_id=${sessionId} AND role='assistant' AND status='completed'`;messageId=message.id;
 await sql`INSERT INTO family_workflow_links(source_work_uri,family_ref,person_ref,source_sequence,workflow_id,root_session_id,account_id,payload_canonical,status) VALUES('ai://family-ai/work/work:proposal-fixture',${identity.familyRef},${identity.personRef},0,${workflowId},${sessionId},${ownerId},'{}','active')`;
});
afterAll(async()=>{await sql.end();await control.close();});
const createInput=()=>({workflowId,sourceMessageId:messageId,baseRevisionId,title:'周期复核成果',text:'确认采用周期复核。',commandKey:randomUUID()});
import {renderStructuredDocument,strictDocumentEvidenceSchema} from '../packages/core/src';
const document=()=>({namespace:'canvas.structured-document' as const,schema_version:1 as const,documentId:randomUUID(),documentRevision:1,previousArtifactId:null,blocks:[{id:'intro',type:'text' as const,page:null,raw:'exact raw',text:'Research outcome',references:['missing']},{id:'fig',type:'figure' as const,page:1,raw:'<svg onload="evil()"/>',svg:'<svg onload="evil()"/>',caption:'Figure',references:[]},{id:'table',type:'table' as const,page:2,raw:'A|1',headers:['A'],rows:[['1']],units:['m'],references:[]},{id:'formula',type:'formula' as const,page:null,raw:'x=1',expression:'x=1',symbols:[{symbol:'x',meaning:'length',unit:'m'}],references:[]},{id:'claim',type:'claim' as const,page:3,raw:'Claim 1',claimNumber:'1',text:'Author claim',verification:'unverified' as const,references:['fig']},{id:'unknown',type:'unknown' as const,page:null,raw:'unreadable',reason:'not parsed',references:[]}]});
const docInput=(d=document())=>({...createInput(),structuredDocument:d,text:renderStructuredDocument(d)});
it('persists six typed blocks and captured source, accepts once and reads both immutable document versions',async()=>{
 const repo=repository(),input=docInput();const first=await repo.create(input);expect(first.structuredDocument).toEqual(input.structuredDocument);expect(first.artifactRevision).toBe(1);expect(first.artifactHash).toMatch(/^[a-f0-9]{64}$/);expect(await repo.create(input)).toEqual(first);
 const request={workflowId,proposalId:first.id,artifactId:first.artifactId,artifactHash:first.artifactHash!,blockId:'claim'};const old=await repo.evidence(request);expect(strictDocumentEvidenceSchema.parse(old)).toEqual(old);expect(old.selectedBlock).toMatchObject({claimNumber:'1',verification:'unverified'});
 await sql`UPDATE messages SET content=${sql.json([{type:'text',text:'mutated current source'}])} WHERE id=${messageId}`;await sql`UPDATE sessions SET transcript_version=transcript_version+1 WHERE id=${sessionId}`;expect(await repo.evidence(request)).toEqual(old);
 const diff=await repo.compare({workflowId,proposalId:first.id,expectedVersion:1,notes:'reviewed'});const cmd={workflowId,proposalId:first.id,expectedVersion:1,reviewId:diff.reviewId!,commandKey:randomUUID()};const accepted=await repo.accept(cmd);expect(await repo.accept(cmd)).toEqual(accepted);
 const [trunk]=await sql`SELECT content FROM trunk_revisions WHERE id=${accepted.trunkRevisionId}`;expect(JSON.stringify(trunk.content)).toContain(first.artifactHash!);
 const secondDoc={...input.structuredDocument,documentRevision:2,previousArtifactId:first.artifactId,blocks:input.structuredDocument.blocks.map(b=>b.id==='intro'?{...b,text:'Version two'}:b)};
 const second=await repo.create({...docInput(secondDoc),baseRevisionId:accepted.trunkRevisionId});expect(second.structuredDocument?.documentRevision).toBe(2);expect((await repo.evidence(request)).document).toEqual(input.structuredDocument);expect(await repo.create(input)).toEqual(first);expect((await repo.list(workflowId))).toHaveLength(2);
 await expect(repo.create({...docInput(secondDoc),baseRevisionId:accepted.trunkRevisionId})).rejects.toThrow('CONFLICT');
});
it('rejects wrong body, predecessor, hash, foreign project and corrupted stored payload',async()=>{
 const repo=repository(),input=docInput();await expect(repo.create({...input,text:'different'})).rejects.toThrow('INVALID_INPUT');const p=await repo.create(input);
 await expect(repo.create(docInput({...input.structuredDocument,documentRevision:2,previousArtifactId:randomUUID()}))).rejects.toThrow('FORBIDDEN');
 const request={workflowId,proposalId:p.id,artifactId:p.artifactId,artifactHash:p.artifactHash!,blockId:'intro'};await expect(repo.evidence({...request,artifactHash:'0'.repeat(64)})).rejects.toThrow('FORBIDDEN');await expect(repo.evidence({...request,workflowId:randomUUID()})).rejects.toThrow('FORBIDDEN');await expect(repo.evidence({...request,blockId:'missing'})).rejects.toThrow('FORBIDDEN');
 await sql`UPDATE canvas_outcome_artifacts SET content=jsonb_set(content,'{renderedText}','"tampered"'::jsonb) WHERE id=${p.artifactId}`;await expect(repo.evidence(request)).rejects.toThrow('INVALID_CONTENT');await expect(repo.list(workflowId)).rejects.toThrow('INVALID_CONTENT');await expect(repo.create(input)).rejects.toThrow('INVALID_CONTENT');
});
it('serializes parallel revisions and final source revocation filters list and denies evidence',async()=>{
 const repo=repository(),input=docInput(),p=await repo.create(input);const next={...input.structuredDocument,documentRevision:2,previousArtifactId:p.artifactId};const results=await Promise.allSettled([repo.create(docInput(next)),repo.create(docInput(next))]);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},true,true)`;
 let calls=0;const guarded=new CanvasProposalRepository(sql,async()=>{if(++calls===3)await sql`UPDATE process_source_permissions SET read_allowed=false WHERE workflow_id=${workflowId} AND session_id=${sessionId}`;return identity;});await expect(guarded.list(workflowId)).rejects.toThrow('FORBIDDEN');
 await sql`UPDATE process_source_permissions SET read_allowed=true WHERE workflow_id=${workflowId} AND session_id=${sessionId}`;calls=0;await expect(guarded.evidence({workflowId,proposalId:p.id,artifactId:p.artifactId,artifactHash:p.artifactHash!,blockId:'intro'})).rejects.toThrow('FORBIDDEN');
});
it('preserves full raw operation across rebase, rejects stale reviews and modified operation',async()=>{
 const repo=repository(),p=await repo.create(docInput()),old=await repo.compare({workflowId,proposalId:p.id,expectedVersion:1,notes:''});const [stored]=await sql`SELECT operation FROM canvas_proposals WHERE id=${p.id}`;
 const other=await repo.create(createInput()),diff=await repo.compare({workflowId,proposalId:other.id,expectedVersion:1,notes:''});await repo.accept({workflowId,proposalId:other.id,expectedVersion:1,reviewId:diff.reviewId!,commandKey:randomUUID()});
 const rebased=await repo.rebase({workflowId,proposalId:p.id,expectedVersion:1,commandKey:randomUUID()});expect(rebased.structuredDocument).toEqual(p.structuredDocument);const versions=await sql`SELECT operation FROM canvas_proposal_versions WHERE proposal_id=${p.id} ORDER BY version`;expect(versions).toHaveLength(2);expect(versions[1]!.operation).toEqual(stored!.operation);
 await expect(repo.accept({workflowId,proposalId:p.id,expectedVersion:2,reviewId:old.reviewId!,commandKey:randomUUID()})).rejects.toThrow('DIFF_REQUIRED');const fresh=await repo.compare({workflowId,proposalId:p.id,expectedVersion:2,notes:''});
 await sql`UPDATE canvas_proposals SET operation=jsonb_set(operation,'{document,blocks,0,raw}','"different raw same display"'::jsonb) WHERE id=${p.id}`;await expect(repo.accept({workflowId,proposalId:p.id,expectedVersion:2,reviewId:fresh.reviewId!,commandKey:randomUUID()})).rejects.toThrow('INVALID_CONTENT');
});
it('retains the legacy command digest and refuses unreadable predecessors and failed sources',async()=>{
 const repo=repository(),legacy=createInput();await repo.create(legacy);const {createHash}=await import('node:crypto');const [receipt]=await sql`SELECT payload_hash FROM command_receipts WHERE command_key=${legacy.commandKey}`;expect(receipt!.payload_hash).toBe(createHash('sha256').update(JSON.stringify({sourceMessageId:legacy.sourceMessageId,baseRevisionId:legacy.baseRevisionId,title:legacy.title,text:legacy.text})).digest('hex'));
 const input=docInput(),first=await repo.create(input);const second={...input.structuredDocument,documentRevision:2,previousArtifactId:first.artifactId};
 const [session]=await sql`SELECT agent_binding_id FROM sessions WHERE id=${sessionId}`;const runtime=new DeterministicFakeRuntime(),pump=new RunEventPump(control,runtime),service=new SessionService(control,runtime,pump),actor={accountId:ownerId,authSubject:'proposal-fixture'};const other=await service.createRootSession({actor,commandId:randomUUID(),workflowId,agentBindingId:String(session!.agent_binding_id),title:'Other source'});const run=await service.startRun({actor,commandId:randomUUID(),sessionId:other.sessionId,idempotencyKey:randomUUID(),content:'Other actual source'});await pump.waitForIdle(run.runId);const [otherMessage]=await sql`SELECT id FROM messages WHERE session_id=${other.sessionId} AND role='assistant' AND status='completed'`;
 // Source authority must be checked even when the predecessor otherwise matches.
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,false)`;await expect(repo.create({...docInput(second),sourceMessageId:String(otherMessage!.id)})).rejects.toThrow('FORBIDDEN');await sql`UPDATE process_source_permissions SET read_allowed=true,write_allowed=true WHERE workflow_id=${workflowId} AND session_id=${sessionId}`;
 await sql`UPDATE runs SET status='failed' WHERE id=(SELECT run_id FROM messages WHERE id=${messageId})`;await expect(repo.create(docInput(second))).rejects.toThrow('SOURCE_NOT_READY');
});
it.each(['type-only','whole-legacy','operation-only','operation-document-id','operation-type'] as const)('fails closed across all reads/replays/mutations for structured downgrade %s',async mode=>{
 const repo=repository(),input=docInput(),p=await repo.create(input),diff=await repo.compare({workflowId,proposalId:p.id,expectedVersion:1,notes:''});
 const other=await repo.create(createInput()),otherDiff=await repo.compare({workflowId,proposalId:other.id,expectedVersion:1,notes:''});const accepted=await repo.accept({workflowId,proposalId:other.id,expectedVersion:1,reviewId:otherDiff.reviewId!,commandKey:randomUUID()});
 if(mode==='type-only')await sql`UPDATE canvas_outcome_artifacts SET content=jsonb_set(content,'{type}','"text"'::jsonb) WHERE id=${p.artifactId}`;
 if(mode==='whole-legacy'){const {createHash}=await import('node:crypto');const content={type:'text',text:'downgraded'};await sql`UPDATE canvas_outcome_artifacts SET content=${sql.json(content)},content_hash=${createHash('sha256').update(JSON.stringify(content)).digest('hex')} WHERE id=${p.artifactId}`;}
 if(mode==='operation-document-id')await sql`UPDATE canvas_proposals SET operation=jsonb_set(operation,'{document,documentId}',to_jsonb(${randomUUID()}::text)) WHERE id=${p.id}`;
 if(mode==='operation-type')await sql`UPDATE canvas_proposals SET operation=jsonb_set(operation,'{type}','"append-text"'::jsonb) WHERE id=${p.id}`;
 if(mode==='operation-only')await sql`UPDATE canvas_proposals SET operation=jsonb_set(operation,'{document,blocks,0,raw}','"operation tamper"'::jsonb) WHERE id=${p.id}`;
 await expect(repo.create({...input,baseRevisionId:accepted.trunkRevisionId,commandKey:randomUUID()})).rejects.toThrow('INVALID_CONTENT');await expect(repo.create({...docInput({...input.structuredDocument,documentRevision:2,previousArtifactId:p.artifactId}),baseRevisionId:accepted.trunkRevisionId})).rejects.toThrow('INVALID_CONTENT');
 await expect(repo.list(workflowId)).rejects.toThrow('INVALID_CONTENT');await expect(repo.create(input)).rejects.toThrow('INVALID_CONTENT');await expect(repo.compare({workflowId,proposalId:p.id,expectedVersion:1,notes:''})).rejects.toThrow('INVALID_CONTENT');await expect(repo.rebase({workflowId,proposalId:p.id,expectedVersion:1,commandKey:randomUUID()})).rejects.toThrow('INVALID_CONTENT');await expect(repo.accept({workflowId,proposalId:p.id,expectedVersion:1,reviewId:diff.reviewId!,commandKey:randomUUID()})).rejects.toThrow('INVALID_CONTENT');await expect(repo.evidence({workflowId,proposalId:p.id,artifactId:p.artifactId,artifactHash:p.artifactHash!,blockId:'intro'})).rejects.toThrow('INVALID_CONTENT');
});
