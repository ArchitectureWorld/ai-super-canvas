import postgres from 'postgres';
import { createHash, randomUUID } from 'node:crypto';
import {canonicalIntegrationJson,processScanCursorInput,processScanPayloadCanonical,canvasProcessScanManifestSchema} from '@ai-super-canvas/core';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { createPostgresControlPlaneRepository } from './postgres-control-plane-repository';
import { ProcessSourceRepository,processScanPagePayloadHash } from './process-source-repository';
const sql = postgres(process.env.DATABASE_URL!);
const control = createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const actor = { familyRef: 'family:process', personRef: 'person:process', personDisplayName: 'Fixture' };
let allowed = true;
const sources = new ProcessSourceRepository(sql, async () => { if (!allowed) throw new Error('REVOKED'); return actor; });
async function fixture() {
  const created = await control.createFamilyWorkflow({ actor, deepLinkOrigin: 'http://127.0.0.1:3000', work: { schemaVersion: 'family-work-to-canvas/1.1', agentRef: 'agent:fixture', sourceWork: { schemaVersion: 'resource-ref/1.0', system: 'family-ai', kind: 'work', id: 'process', uri: 'ai://family-ai/work/process' }, title: 'Process', goal: 'Goal', summary: '', messageRefs: [], assets: [], sourceSequence: 0, idempotencyKey: 'process-work' } });
  const workflowId = created.workflow.id;
  const [link] = await sql`SELECT root_session_id, account_id FROM family_workflow_links WHERE workflow_id=${workflowId}`;
  const sessionId = link!.root_session_id as string;
  await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) VALUES (${randomUUID()},${workflowId},${sessionId},5,'user',${link!.account_id},${sql.json({ text: '  决定采用 PostgreSQL。  ' })},'completed')`;
  await sql`UPDATE sessions SET transcript_version=1 WHERE id=${sessionId}`;
  return { workflowId, sessionId, expectedTranscriptVersion: 1, commandKey: 'snapshot-one' };
}
beforeEach(async () => { allowed = true; await control.resetTestData(); });
afterAll(async () => { await control.close(); await sql.end(); });
it('persists exact server text with one stable snapshot/event across restart and concurrent retries', async () => {
  const input = await fixture();
  const [a,b] = await Promise.all([sources.snapshot(input), sources.snapshot(input)]);
  expect(a).toEqual(b);
  expect(a.snapshot.messages[0]).toMatchObject({ ordinal: 5, text: '  决定采用 PostgreSQL。  ' });
  const reopened = new ProcessSourceRepository(sql, async () => actor);
  expect(await reopened.snapshot(input)).toEqual(a);
  expect(await reopened.snapshot({ ...input, commandKey: 'second-device' })).toEqual(a);
  expect((await sql`SELECT count(*)::int AS n FROM process_source_outbox`)[0]!.n).toBe(1);
});
it('authorizes before cached receipts and rejects changed commands, stale versions and partial transcripts', async () => {
  const input = await fixture(); await sources.snapshot(input);
  allowed = false; await expect(sources.snapshot(input)).rejects.toThrow('REVOKED'); allowed = true;
  await expect(sources.snapshot({ ...input, expectedTranscriptVersion: 2 })).rejects.toThrow('IDEMPOTENCY_CONFLICT');
  await expect(sources.snapshot({ ...input, commandKey: 'stale', expectedTranscriptVersion: 2 })).rejects.toThrow('STALE_TRANSCRIPT');
  await sql`UPDATE messages SET status='partial'`; await sql`UPDATE sessions SET transcript_version=2`;
  await expect(sources.snapshot({ ...input, commandKey: 'partial', expectedTranscriptVersion: 2 })).rejects.toThrow('INCOMPLETE_TRANSCRIPT');
});
it('retains immutable version history and advances the base revision', async () => {
  const input = await fixture(); const one = await sources.snapshot(input);
  await sql`UPDATE messages SET content=${sql.json({ text: '决定采用 SQLite。' })}`;
  await sql`UPDATE sessions SET transcript_version=2`;
  const two = await sources.snapshot({ ...input, commandKey: 'two', expectedTranscriptVersion: 2 });
  expect(two.snapshot.baseSourceRevision).toBe(1); expect(two.eventId).not.toBe(one.eventId);
  expect((await sources.snapshot(input)).snapshot.contentHash).toBe(one.snapshot.contentHash);
});
it('fences expired leases, retains stable event identity after failure, and checks revocation before ACK', async () => {
  const input = await fixture(); const event = await sources.snapshot(input);
  const first = await sources.claim(event.eventId); expect(first!.eventId).toBe(event.eventId);
  expect(await sources.claim(event.eventId)).toBeNull();
  await sql`UPDATE process_source_outbox SET lease_expires_at=now()-interval '1 second'`;
  const second = await sources.claim(event.eventId); expect(second!.leaseToken).not.toBe(first!.leaseToken);
  await expect(sources.ack(event.eventId, first!.leaseToken)).rejects.toThrow('STALE_LEASE');
  allowed = false; await expect(sources.ack(event.eventId, second!.leaseToken)).rejects.toThrow('REVOKED'); allowed = true;
  await sources.fail(event.eventId, second!.leaseToken);
  const retry = await sources.claim(event.eventId); expect(retry!.eventId).toBe(event.eventId);
  await sources.ack(event.eventId, retry!.leaseToken); expect(await sources.claim(event.eventId)).toBeNull();
});
it('denies revoked local Family links and sends older versions before later ones', async () => {
  const input = await fixture(); const one = await sources.snapshot(input);
  await sql`UPDATE sessions SET transcript_version=2`;
  const two = await sources.snapshot({ ...input, commandKey: 'two', expectedTranscriptVersion: 2 });
  expect(await sources.claim(two.eventId)).toBeNull();
  const lease = await sources.claim(one.eventId); await sources.ack(one.eventId, lease!.leaseToken);
  expect(await sources.claim(two.eventId)).not.toBeNull();
  await sql`UPDATE family_workflow_links SET status='revoked'`;
  await expect(sources.snapshot(input)).rejects.toThrow('FORBIDDEN');
  await expect(sources.claim(two.eventId)).rejects.toThrow('FORBIDDEN');
});

it('rejects multimodal content without silently dropping non-text provenance', async () => {
  const input = await fixture();
  await sql`UPDATE messages SET content=${sql.json({ text: '决策', attachments: ['fixture.png'] })}`;
  await expect(sources.snapshot(input)).rejects.toThrow('INCOMPLETE_TRANSCRIPT');
  expect((await sql`SELECT count(*)::int AS n FROM process_snapshots`)[0]!.n).toBe(0);
});

it('maps same Workflow/key contention across Sessions to conflict without speculative snapshots', async () => {
  const input = await fixture(); const other = randomUUID();
  await sql.begin(async tx => {
    await tx`INSERT INTO sessions(id,workflow_id,agent_binding_id,created_by_account_id,transcript_version) SELECT ${other},workflow_id,agent_binding_id,created_by_account_id,1 FROM sessions WHERE id=${input.sessionId}`;
    await tx`INSERT INTO session_nodes(id,workflow_id,session_id,title,node_kind,growth_state) VALUES (${randomUUID()},${input.workflowId},${other},'Fixture review','review','active')`;
  });
  await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) SELECT ${randomUUID()},workflow_id,${other},5,role,actor_account_id,content,status FROM messages WHERE session_id=${input.sessionId}`;
  const results = await Promise.allSettled([sources.snapshot(input),sources.snapshot({ ...input,sessionId: other })]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  const rejected = results.find(r=>r.status==='rejected') as PromiseRejectedResult;
  expect(rejected.reason.message).toBe('IDEMPOTENCY_CONFLICT');
  expect((await sql`SELECT count(*)::int AS n FROM process_snapshots`)[0]!.n).toBe(1);
  expect((await sql`SELECT count(*)::int AS n FROM process_source_outbox`)[0]!.n).toBe(1);
});

it('reads delivered snapshots only after live authorization and exact workflow/session binding', async () => {
  const input=await fixture();const event=await sources.snapshot(input);
  const expected={workflowId:input.workflowId,sessionId:input.sessionId};
  expect(await sources.deliveredSnapshot(event.eventId,expected)).toBeNull();
  const lease=await sources.claim(event.eventId,expected);await sources.ack(event.eventId,lease!.leaseToken);
  const reopened=new ProcessSourceRepository(sql,async()=>{if(!allowed)throw new Error('REVOKED');return actor;});
  expect(await reopened.deliveredSnapshot(event.eventId,expected)).toEqual(event);
  expect(await reopened.deliveredSnapshot(event.eventId,{...expected,sessionId:randomUUID()})).toBeNull();
  expect((await sql`SELECT state,attempts FROM process_source_outbox WHERE event_id=${event.eventId}`)[0]).toMatchObject({state:'delivered',attempts:1});
  allowed=false;await expect(reopened.deliveredSnapshot(event.eventId,expected)).rejects.toThrow('REVOKED');
});

it('snapshot performs remote proofs before authority/session locks and denies a concurrent permission insertion',async()=>{
 const input=await fixture();let calls=0;let ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(r=>ready=r),released=new Promise<void>(r=>release=r);
 const repo=new ProcessSourceRepository(sql,async()=>{if(++calls===2){ready();await released;}return actor;});const result=repo.snapshot(input).then(()=>false,e=>e.message==='FORBIDDEN');await waiting;
 try{await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${input.sessionId},false,false)`;});}finally{release();}
 expect(await result).toBe(true);expect((await sql`SELECT count(*)::int AS n FROM process_snapshots`)[0]!.n).toBe(0);
});

it('pages only one immutable persisted snapshot by array offsets with stable attempt identity after restart',async()=>{
 const input=await fixture();const [link]=await sql`SELECT account_id FROM family_workflow_links WHERE workflow_id=${input.workflowId}`;
 for(let i=1;i<102;i++)await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) VALUES(${randomUUID()},${input.workflowId},${input.sessionId},${5+i*3},'user',${link!.account_id},${sql.json({text:i===1?'  决策🚀\n第二行  ':'消息 '+i})},'completed')`;
 const event=await sources.snapshot(input);const first=await sources.scanPage(event.eventId,input);
 expect(first.messages).toEqual(event.snapshot.messages.slice(0,100));expect(first.offset).toBe(0);expect(first.completionMarker).toBe(false);expect(first.nextCursor).toMatch(/^[a-f0-9]{64}$/);
 await sql`UPDATE messages SET content=${sql.json({text:'changed live'})} WHERE session_id=${input.sessionId}`;
 const reopened=new ProcessSourceRepository(sql,async()=>actor);expect(await reopened.scanPage(event.eventId,input)).toEqual(first);
 let proofs=0;const renewed=new ProcessSourceRepository(sql,async()=>({...actor,actorContextRef:'actor-context:renewed-'+(++proofs)}));expect(await renewed.scanPage(event.eventId,input)).toEqual(first);
 await expect(new ProcessSourceRepository(sql,async()=>({...actor,personRef:'person:foreign'})).scanPage(event.eventId,input)).rejects.toThrow('FORBIDDEN');
 await expect(reopened.scanPage(event.eventId,{...input,sessionId:randomUUID()})).rejects.toThrow('FORBIDDEN');
 await expect(reopened.scanPage(event.eventId,{...input,workflowId:randomUUID()})).rejects.toThrow('FORBIDDEN');
 const last=await reopened.scanPage(event.eventId,input,first.nextCursor);expect(last.messages).toEqual(event.snapshot.messages.slice(100));expect(last.offset).toBe(100);expect(last.completionMarker).toBe(true);expect(last.nextCursor).toBeNull();expect(last.scanId).toBe(first.scanId);expect(first.expectedCount).toBe(102);expect(first.pageSize).toBe(100);expect(last.messages[0]!.ordinal).toBe(305);
 expect(first.nextCursor).toBe(createHash('sha256').update(processScanCursorInput(canvasProcessScanManifestSchema.parse(Object.fromEntries(Object.keys(canvasProcessScanManifestSchema.shape).map(key=>[key,first[key as keyof typeof first]]))),100)).digest('hex'));
 expect(processScanPagePayloadHash(first)).toBe(createHash('sha256').update(processScanPayloadCanonical(first)).digest('hex'));
 expect(processScanPagePayloadHash({...first,title:'tampered'})).not.toBe(processScanPagePayloadHash(first));
 await expect(reopened.scanPage(event.eventId,input,'0'.repeat(64))).rejects.toThrow('INVALID_CURSOR');
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${input.sessionId},false,false)`;
 await expect(reopened.scanPage(event.eventId,input)).rejects.toThrow('FORBIDDEN');
 await sql`DELETE FROM process_source_permissions WHERE workflow_id=${input.workflowId}`;
 const fresh=await reopened.scanPage(event.eventId,input);expect(fresh.scanId).not.toBe(first.scanId);expect(fresh.authorizationFingerprint).not.toBe(first.authorizationFingerprint);expect(fresh.eventId).toBe(first.eventId);expect(fresh.offset).toBe(0);expect(fresh.messages).toEqual(first.messages);
 await expect(reopened.scanPage(event.eventId,input,first.nextCursor)).rejects.toThrow('INVALID_CURSOR');
});

it('denies snapshot response if a postcommit remote proof revokes local authority',async()=>{
 const input=await fixture();let calls=0;const repo=new ProcessSourceRepository(sql,async()=>{if(++calls===3)await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${input.workflowId}`;return actor;});
 await expect(repo.snapshot(input)).rejects.toThrow('FORBIDDEN');
});

it('database refuses mutation or deletion of persisted immutable snapshot evidence and event binding',async()=>{
 const input=await fixture();const event=await sources.snapshot(input);
 await expect(sql`UPDATE process_snapshots SET snapshot=${sql.json({...event.snapshot,title:'changed'})} WHERE session_id=${input.sessionId}`).rejects.toThrow();
 await expect(sql`DELETE FROM process_snapshots WHERE session_id=${input.sessionId}`).rejects.toThrow();
 await expect(sql`UPDATE process_source_outbox SET event_id=${randomUUID()} WHERE event_id=${event.eventId}`).rejects.toThrow();
});
it.each(['claim','ack'] as const)('denies %s after event replacement between preliminary and locked metadata without changing replacement row',async operation=>{
 const input=await fixture();const original=await sources.snapshot(input);const originalLease=operation==='ack'?await sources.claim(original.eventId):null;
 const otherSession=randomUUID();await sql.begin(async tx=>{await tx`INSERT INTO sessions(id,workflow_id,agent_binding_id,created_by_account_id,transcript_version) SELECT ${otherSession},workflow_id,agent_binding_id,created_by_account_id,1 FROM sessions WHERE id=${input.sessionId}`;await tx`INSERT INTO session_nodes(id,workflow_id,session_id,title,node_kind,growth_state) VALUES(${randomUUID()},${input.workflowId},${otherSession},'Replacement fixture','review','active')`;});
 await sql`INSERT INTO messages(id,workflow_id,session_id,ordinal,role,actor_account_id,content,status) SELECT ${randomUUID()},workflow_id,${otherSession},5,role,actor_account_id,content,status FROM messages WHERE session_id=${input.sessionId}`;
 const other=await sources.snapshot({...input,sessionId:otherSession,commandKey:'other-snapshot'});const [replacement]=await sql`SELECT snapshot_id FROM process_source_outbox WHERE event_id=${other.eventId}`;
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${otherSession},false,false)`;
 let ready!:()=>void;const epochSent=new Promise<void>(r=>ready=r);const racing=postgres(process.env.DATABASE_URL!,{debug:(_connection,query)=>{if(query.includes('SELECT id FROM workflows'))ready();}});const repo=new ProcessSourceRepository(racing,async()=>actor);
 let outcome!:Promise<boolean>;
 try{await sql.begin(async tx=>{
  await tx`SELECT id FROM workflows WHERE id=${input.workflowId} FOR UPDATE`;
  const request=operation==='claim'?repo.claim(original.eventId):repo.ack(original.eventId,originalLease!.leaseToken);outcome=request.then(()=>false,e=>e.message==='FORBIDDEN');await epochSent;
  // Test defense in depth even if an owner temporarily bypasses the deletion guard.
  const [guard]=await tx`SELECT 1 FROM pg_trigger WHERE tgname='process_outbox_delete_guard'`;
  if(guard)await tx`ALTER TABLE process_source_outbox DISABLE TRIGGER process_outbox_delete_guard`;
  await tx`DELETE FROM process_source_outbox WHERE event_id IN (${original.eventId},${other.eventId})`;
  if(operation==='claim')await tx`INSERT INTO process_source_outbox(event_id,snapshot_id) VALUES(${original.eventId},${replacement!.snapshot_id})`;
  else await tx`INSERT INTO process_source_outbox(event_id,snapshot_id,state,lease_token,lease_expires_at) VALUES(${original.eventId},${replacement!.snapshot_id},'running',${originalLease!.leaseToken},clock_timestamp()+interval '30 seconds')`;
  if(guard)await tx`ALTER TABLE process_source_outbox ENABLE TRIGGER process_outbox_delete_guard`;
 });expect(await outcome).toBe(true);const [row]=await sql`SELECT state,snapshot_id FROM process_source_outbox WHERE event_id=${original.eventId}`;expect(row).toMatchObject({state:operation==='claim'?'pending':'running',snapshot_id:replacement!.snapshot_id});}finally{await racing.end();}
});
it.each(['ack','fail'] as const)('rejects %s when lease expires while awaiting outbox lock',async operation=>{
 const input=await fixture();const event=await sources.snapshot(input);const lease=await sources.claim(event.eventId);await sql`UPDATE process_source_outbox SET lease_expires_at=clock_timestamp()+interval '500 milliseconds' WHERE event_id=${event.eventId}`;
 let ready!:()=>void;const lockSent=new Promise<void>(r=>ready=r);const racing=postgres(process.env.DATABASE_URL!,{debug:(_connection,query)=>{if(query.includes('FOR UPDATE OF o'))ready();}});const repo=new ProcessSourceRepository(racing,async()=>actor);let outcome!:Promise<boolean>;
 try{await sql.begin(async tx=>{await tx`SELECT event_id FROM process_source_outbox WHERE event_id=${event.eventId} FOR UPDATE`;outcome=repo[operation](event.eventId,lease!.leaseToken).then(()=>false,e=>e.message==='STALE_LEASE');await lockSent;await tx`SELECT pg_sleep(0.8)`;});expect(await outcome).toBe(true);const [row]=await sql`SELECT state,lease_token FROM process_source_outbox WHERE event_id=${event.eventId}`;expect(row).toMatchObject({state:'running',lease_token:lease!.leaseToken});}finally{await racing.end();}
});
it('database refuses ordinary outbox identity deletion',async()=>{const input=await fixture();const event=await sources.snapshot(input);await expect(sql`DELETE FROM process_source_outbox WHERE event_id=${event.eventId}`).rejects.toThrow();});
it('snapshot observes link insertion with session FK during paused final proof without deadlock',async()=>{
 const input=await fixture();const [link]=await sql`DELETE FROM family_workflow_links WHERE workflow_id=${input.workflowId} RETURNING *`;let calls=0,ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(r=>ready=r),released=new Promise<void>(r=>release=r);
 const repo=new ProcessSourceRepository(sql,async()=>{if(++calls===2){ready();await released;}return actor;});const request=repo.snapshot(input);request.catch(()=>undefined);await waiting;
 try{await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`INSERT INTO family_workflow_links ${tx({...link,person_ref:'person:foreign'})}`;});}finally{release();}
 await expect(request).rejects.toThrow('FORBIDDEN');expect((await sql`SELECT count(*)::int AS n FROM process_snapshots`)[0]!.n).toBe(0);
});
it.each(['claim','ack','fail','delivered','evidence'] as const)('denies %s response after postcommit final proof revokes local rights without holding business locks',async operation=>{
 const input=await fixture();const event=await sources.snapshot(input);let lease:Awaited<ReturnType<ProcessSourceRepository['claim']>>=null;
 if(operation!=='claim')lease=await sources.claim(event.eventId);
 if(operation==='delivered'||operation==='evidence')await sources.ack(event.eventId,lease!.leaseToken);
 let calls=0;const repo=new ProcessSourceRepository(sql,async()=>{if(++calls===(operation==='evidence'?5:3))await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${input.sessionId},false,false)`;});return {...actor,actorContextRef:'actor-context:final-proof'};});
 const message=event.snapshot.messages[0]!;const promise=operation==='claim'?repo.claim(event.eventId):operation==='ack'?repo.ack(event.eventId,lease!.leaseToken):operation==='fail'?repo.fail(event.eventId,lease!.leaseToken):operation==='delivered'?repo.deliveredSnapshot(event.eventId,input):repo.evidence({workflowId:input.workflowId,sessionId:input.sessionId,sourceId:event.snapshot.sourceId,sourceRevision:1,sourceHash:event.snapshot.contentHash,messageId:message.messageId,messageHash:createHash('sha256').update(canonicalIntegrationJson(message)).digest('hex'),transcriptOrdinal:message.ordinal,role:message.role});
 await expect(promise).rejects.toThrow('FORBIDDEN');
});

it('page output denies authority changed during the final remote proof without holding locks',async()=>{
 const input=await fixture();const event=await sources.snapshot(input);let calls=0;
 const repo=new ProcessSourceRepository(sql,async()=>{if(++calls===3)await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${input.workflowId},${input.sessionId},false,false)`;});return actor;});
 await expect(repo.scanPage(event.eventId,input)).rejects.toThrow('FORBIDDEN');
});

it('recovers oldest durable pending snapshot before a newer transcript across restart',async()=>{
 const input=await fixture();const first=await sources.snapshot(input);const lease=await sources.claim(first.eventId);await sources.fail(first.eventId,lease!.leaseToken);
 await sql`UPDATE sessions SET transcript_version=2 WHERE id=${input.sessionId}`;
 const reopened=new ProcessSourceRepository(sql,async()=>actor);
 expect(reopened).toHaveProperty('pendingSnapshot');
 expect(await reopened.pendingSnapshot({...input,expectedTranscriptVersion:2})).toEqual(first);
 const finalLease=await reopened.claim(first.eventId);await reopened.ack(first.eventId,finalLease!.leaseToken);
 expect(await reopened.pendingSnapshot({...input,expectedTranscriptVersion:2})).toBeNull();
 const next=await reopened.snapshot({...input,expectedTranscriptVersion:2,commandKey:'newer'});expect(next.snapshot.baseSourceRevision).toBe(1);
 allowed=false;await expect(sources.pendingSnapshot({...input,expectedTranscriptVersion:2})).rejects.toThrow('REVOKED');
});
