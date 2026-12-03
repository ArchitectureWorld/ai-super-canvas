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
it('creates persisted native ready Artifact/pending Proposal without mutating the trunk',async()=>{
 const repo=repository();const input=createInput();const proposal=await repo.create(input);expect(proposal.status).toBe('pending');expect(await repo.create(input)).toEqual(proposal);
 const [workflow]=await sql`SELECT current_trunk_revision_id FROM workflows WHERE id=${workflowId}`;expect(workflow.current_trunk_revision_id).toBe(baseRevisionId);
 const [artifact]=await sql`SELECT source_session_id,source_run_id,source_message_id,revision,status FROM canvas_outcome_artifacts WHERE id=${proposal.artifactId}`;expect(artifact).toMatchObject({source_session_id:sessionId,source_message_id:messageId,revision:1,status:'ready'});expect(artifact.source_run_id).toBeTruthy();
 const diff=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:'保留来源批注'});expect(diff.before).not.toContain('确认采用周期复核。');expect(diff.after).toContain('确认采用周期复核。');expect(diff.reviewId).toBeTruthy();
 await expect(repo.create({...input,text:'changed'})).rejects.toThrow('CONFLICT');
});
it('accepts exactly once under duplicate and concurrent confirmations, with atomic audit and old source/version retained',async()=>{
 const repo=repository();const proposal=await repo.create(createInput());const diff=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:'明确审阅'});
 const command={workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:diff.reviewId,commandKey:randomUUID()};
 const results=await Promise.all([repo.accept(command),repo.accept(command)]);expect(results[0]).toEqual(results[1]);expect(await repo.accept({...command,commandKey:randomUUID()})).toEqual(results[0]);
 const revisions=await sql`SELECT id,parent_revision_id,created_from_proposal_id FROM trunk_revisions WHERE workflow_id=${workflowId} ORDER BY revision_number`;expect(revisions).toHaveLength(2);expect(revisions[1]).toMatchObject({parent_revision_id:baseRevisionId,created_from_proposal_id:proposal.id});
 expect((await sql`SELECT id FROM sessions WHERE id=${sessionId}`)).toHaveLength(1);expect((await sql`SELECT id FROM messages WHERE id=${messageId}`)).toHaveLength(1);
 expect((await sql`SELECT id FROM domain_events WHERE workflow_id=${workflowId} AND event_type='canvas.proposal.accepted'`)).toHaveLength(1);
 await expect(repo.accept({...command,reviewId:randomUUID()})).rejects.toThrow('CONFLICT');
});
it('requires a real diff review before acceptance',async()=>{const repo=repository();const proposal=await repo.create(createInput());await expect(repo.accept({workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:randomUUID(),commandKey:randomUUID()})).rejects.toThrow('DIFF_REQUIRED');});
it('persists stale status and notes, then rebase requires a fresh diff review',async()=>{
 const repo=repository();const proposal=await repo.create(createInput());const oldDiff=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:'审阅批注必须保留'});
 const other=await repo.create({...createInput(),text:'另一位写者先接受。'});const otherDiff=await repo.compare({workflowId,proposalId:other.id,expectedVersion:1,notes:''});await repo.accept({workflowId,proposalId:other.id,expectedVersion:1,reviewId:otherDiff.reviewId,commandKey:randomUUID()});
 const stale={workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:oldDiff.reviewId,commandKey:randomUUID()};await expect(repo.accept(stale)).rejects.toThrow('STALE_BASE');await expect(repo.accept(stale)).rejects.toThrow('STALE_BASE');
 expect((await repo.list(workflowId)).find((item)=>item.id===proposal.id)).toMatchObject({status:'stale',notes:'审阅批注必须保留'});
 const rebased=await repo.rebase({workflowId,proposalId:proposal.id,expectedVersion:1,commandKey:randomUUID()});expect(rebased).toMatchObject({version:2,status:'pending',notes:'审阅批注必须保留'});
 await expect(repo.accept({...stale,expectedVersion:2,commandKey:randomUUID()})).rejects.toThrow('DIFF_REQUIRED');
 const currentDiff=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:2,notes:rebased.notes});expect(currentDiff.before).toContain('另一位写者先接受。');expect(currentDiff.after).toContain('确认采用周期复核。');await repo.accept({...stale,expectedVersion:2,reviewId:currentDiff.reviewId,commandKey:randomUUID()});
 expect((await sql`SELECT id FROM trunk_revisions WHERE workflow_id=${workflowId}`)).toHaveLength(3);expect((await sql`SELECT version FROM canvas_proposal_versions WHERE proposal_id=${proposal.id}`)).toHaveLength(2);
});
it('reauthorizes before cached accepted results and hides revoked source proposal content',async()=>{
 const repo=repository();const proposal=await repo.create(createInput());const diff=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:''});const command={workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:diff.reviewId,commandKey:randomUUID()};await repo.accept(command);
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,false)`;expect(await repo.list(workflowId)).toEqual([]);await expect(repo.accept(command)).rejects.toThrow('FORBIDDEN');
 identity={...identity,personRef:'person:foreign'};await expect(repo.list(workflowId)).rejects.toThrow('FORBIDDEN');
});
it('filters source rights revoked while the final live identity check is in flight',async()=>{
 const proposal=await repository().create(createInput());expect(proposal.text).toBe('确认采用周期复核。');
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},true,true)`;
 let calls=0;let signal!:()=>void;let resume!:()=>void;const waiting=new Promise<void>(resolve=>{signal=resolve;});const release=new Promise<void>(resolve=>{resume=resolve;});
 const repo=new CanvasProposalRepository(sql,async()=>{if(++calls===2){signal();await release;}return identity;});const pending=repo.list(workflowId);await waiting;
 try{await sql`UPDATE process_source_permissions SET read_allowed=false,write_allowed=false WHERE workflow_id=${workflowId} AND session_id=${sessionId}`;}finally{resume();}expect(await pending).toEqual([]);
});
it('rejects archived projects and preserves structured old trunk blocks when appending accepted outcomes',async()=>{
 await sql`UPDATE trunk_revisions SET content=${sql.json({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'已有主干段落'}]}]})} WHERE id=${baseRevisionId}`;
 const repo=repository();const [old]=await sql`SELECT content FROM trunk_revisions WHERE id=${baseRevisionId}`;const proposal=await repo.create(createInput());const diff=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:''});const result=await repo.accept({workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:diff.reviewId!,commandKey:randomUUID()});
 const [revision]=await sql`SELECT content FROM trunk_revisions WHERE id=${result.trunkRevisionId}`;expect(revision.content).toEqual({type:'doc',content:[...old!.content.content,{type:'paragraph',content:[{type:'text',text:'确认采用周期复核。'}]}]});expect((await sql`SELECT content FROM trunk_revisions WHERE id=${baseRevisionId}`)[0]!.content).toEqual(old!.content);
 await sql`UPDATE workflows SET status='archived' WHERE id=${workflowId}`;await expect(repo.list(workflowId)).rejects.toThrow('FORBIDDEN');await expect(repo.accept({workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:diff.reviewId!,commandKey:randomUUID()})).rejects.toThrow('FORBIDDEN');
});
it('serializes two separately reviewed proposals against one base, accepting one and retaining the other stale',async()=>{
 const repo=repository();const first=await repo.create(createInput());const second=await repo.create({...createInput(),text:'第二个成果。'});const diffs=await Promise.all([first,second].map(proposal=>repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:'并发确认'})));
 const results=await Promise.allSettled([first,second].map((proposal,index)=>repo.accept({workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:diffs[index]!.reviewId!,commandKey:randomUUID()})));expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);const failure=results.find(result=>result.status==='rejected');expect(failure?.status==='rejected'&&failure.reason.message).toBe('STALE_BASE');expect((await sql`SELECT id FROM trunk_revisions WHERE workflow_id=${workflowId}`)).toHaveLength(2);expect((await repo.list(workflowId)).map(proposal=>proposal.status).sort()).toEqual(['accepted','stale']);
});
it('requires a fresh diff when another device changes persisted review notes',async()=>{
 const repo=repository();const proposal=await repo.create(createInput());const first=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:'设备A的批注'});const second=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:'设备B的新批注'});
 await expect(repo.accept({workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:first.reviewId!,commandKey:randomUUID()})).rejects.toThrow('DIFF_REQUIRED');const accepted=await repo.accept({workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:second.reviewId!,commandKey:randomUUID()});expect(accepted.proposalId).toBe(proposal.id);expect((await repo.list(workflowId))[0]!.notes).toBe('设备B的新批注');
});
it('forbids failed runtime sources and cross-project artifact/proposal foreign keys',async()=>{
 const repo=repository();await sql`UPDATE runs SET status='failed' WHERE id=(SELECT run_id FROM messages WHERE id=${messageId})`;await expect(repo.create(createInput())).rejects.toThrow('SOURCE_NOT_READY');expect((await sql`SELECT id FROM canvas_outcome_artifacts WHERE workflow_id=${workflowId}`)).toHaveLength(0);await sql`UPDATE runs SET status='succeeded' WHERE id=(SELECT run_id FROM messages WHERE id=${messageId})`;const proposal=await repo.create(createInput());
 const other=await control.bootstrapLocalAlpha({commandId:randomUUID(),authSubject:'foreign-native-source',displayName:'Other fixture'});await expect(sql`UPDATE canvas_proposals SET base_revision_id=${other.trunkRevisionId} WHERE id=${proposal.id}`).rejects.toMatchObject({code:'23503'});await expect(sql`UPDATE canvas_outcome_artifacts SET workflow_id=${other.workflowId} WHERE id=${proposal.artifactId}`).rejects.toMatchObject({code:'23503'});
});
it('authorizes event cursors and every event against current project/source rights',async()=>{
 const {CanvasEventRepository}=await import('../packages/db/src/repositories/canvas-event-repository');const events=new CanvasEventRepository(sql,async()=>identity,workflowId);const initial=await events.open(null);const repo=repository();const proposal=await repo.create(createInput());const diff=await repo.compare({workflowId,proposalId:proposal.id,expectedVersion:1,notes:''});await repo.accept({workflowId,proposalId:proposal.id,expectedVersion:1,reviewId:diff.reviewId!,commandKey:randomUUID()});const update=await events.poll(initial.sequence);expect(update.events).toHaveLength(1);const event=update.events[0]!;expect(await events.proof(event.id)).toMatchObject({visible:true});expect((await events.open(randomUUID())).reset).toBe(true);
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,false)`;expect((await events.poll(initial.sequence)).events).toEqual([]);expect((await events.proof(event.id)).visible).toBe(false);expect((await events.open(event.id)).reset).toBe(true);identity={...identity,personRef:'person:foreign'};await expect(events.proof(event.id)).rejects.toThrow('FORBIDDEN');
});
it.each([2,3])('denies native proposal create when source rights revoke during proof %s, preserving its transaction stage',async stage=>{
 await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},true,true)`;let calls=0;
 const guarded=new CanvasProposalRepository(sql,async()=>{if(++calls===stage)await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`UPDATE process_source_permissions SET read_allowed=false WHERE workflow_id=${workflowId} AND session_id=${sessionId}`;});return identity;});
 await expect(guarded.create(createInput())).rejects.toThrow('FORBIDDEN');
 expect((await sql`SELECT count(*)::int AS n FROM canvas_outcome_artifacts WHERE workflow_id=${workflowId}`)[0]!.n).toBe(stage===2?0:1);expect((await sql`SELECT count(*)::int AS n FROM canvas_proposals WHERE workflow_id=${workflowId}`)[0]!.n).toBe(stage===2?0:1);
 await expect(repository().create(createInput())).rejects.toThrow('FORBIDDEN');expect(await repository().list(workflowId)).toEqual([]);
});
it.each([2,3])('checks event source rights during proof %s without locks across the issuer callback',async stage=>{
 const {CanvasEventRepository}=await import('../packages/db/src/repositories/canvas-event-repository');await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},true,true)`;let calls=0;
 const events=new CanvasEventRepository(sql,async()=>{if(++calls===stage)await sql.begin(async tx=>{await tx`SET LOCAL statement_timeout='3s'`;await tx`UPDATE process_source_permissions SET read_allowed=false WHERE workflow_id=${workflowId} AND session_id=${sessionId}`;});return identity;},workflowId);
 if(stage===2)expect((await events.open(null)).sources.some(source=>source.id===sessionId)).toBe(false);else await expect(events.open(null)).rejects.toThrow('FORBIDDEN');
});
it('denies event output when an unused session is deleted during proof 3 without an epoch change',async()=>{
 const {CanvasEventRepository}=await import('../packages/db/src/repositories/canvas-event-repository');
 const [binding]=await sql`SELECT agent_binding_id FROM sessions WHERE id=${sessionId}`;
 const unused={sessionId:randomUUID()};await sql.begin(async tx=>{await tx`INSERT INTO sessions(id,workflow_id,agent_binding_id,status,created_by_account_id) VALUES(${unused.sessionId},${workflowId},${binding!.agent_binding_id},'active',${ownerId})`;await tx`INSERT INTO session_nodes(id,workflow_id,session_id,title,node_kind,growth_state) VALUES(${randomUUID()},${workflowId},${unused.sessionId},'Unused source','mainline','active')`;});
 const [before]=await sql`SELECT acl_version FROM workflows WHERE id=${workflowId}`;let calls=0;
 const events=new CanvasEventRepository(sql,async()=>{if(++calls===3)await sql`DELETE FROM sessions WHERE id=${unused.sessionId}`;return identity;},workflowId);
 await expect(events.open(null)).rejects.toMatchObject({message:'FORBIDDEN',name:'CanvasEventSourceSetChangedError'});
 expect((await sql`SELECT acl_version FROM workflows WHERE id=${workflowId}`)[0]!.acl_version).toBe(before!.acl_version);
 expect((await sql`SELECT id FROM sessions WHERE id=${unused.sessionId}`)).toHaveLength(0);
});
it('bounds both event authority locks to five seconds and resets each transaction local setting',async()=>{
 const {CanvasEventRepository}=await import('../packages/db/src/repositories/canvas-event-repository');const dedicated=createProcessSql(process.env.DATABASE_URL!,{max:1});const observed:string[]=[];
 try{
  const [initial]=await dedicated`SELECT current_setting('statement_timeout') AS timeout`;
  const monitored=new Proxy(dedicated,{get(target,key,receiver){if(key!=='begin')return Reflect.get(target,key,receiver);return (callback:(tx:import('postgres').TransactionSql)=>Promise<unknown>)=>target.begin(async tx=>{
   const boundary=new Proxy(tx,{async apply(actual,thisArg,args){if(Array.isArray(args[0])&&String(args[0][0]).startsWith('SELECT id FROM workflows')){const [setting]=await actual`SELECT current_setting('statement_timeout') AS timeout`;observed.push(String(setting!.timeout));}return Reflect.apply(actual,thisArg,args);}});
   return callback(boundary);
  });}});
  await new CanvasEventRepository(monitored,async()=>identity,workflowId).open(null);expect(observed).toEqual(['5s','5s']);
  expect((await dedicated`SELECT current_setting('statement_timeout') AS timeout`)[0]!.timeout).toBe(initial!.timeout);
 }finally{await dedicated.end();}
});

it('keeps actual final authority denial distinct from a source-set diagnostic',async()=>{
 const {CanvasEventRepository}=await import('../packages/db/src/repositories/canvas-event-repository');let calls=0;
 const events=new CanvasEventRepository(sql,async()=>{if(++calls===3)await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${workflowId}`;return identity;},workflowId);
 await expect(events.open(null)).rejects.toMatchObject({message:'FORBIDDEN',name:'Error'});expect(calls).toBe(3);
});

it.each(['source_set_changed','authorization_denied'] as const)('records real repository polling termination %s without exposing its cause',async reason=>{
 const {CanvasEventRepository}=await import('../packages/db/src/repositories/canvas-event-repository');
 const {makeWorkbenchEventsHandler}=await import('../apps/web/src/server/workbench-events');
 const records:Array<Record<string,unknown>>=[];let calls=0;let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
 const unusedId=randomUUID();const [binding]=await sql`SELECT agent_binding_id FROM sessions WHERE id=${sessionId}`;
 if(reason==='source_set_changed')await sql.begin(async tx=>{await tx`INSERT INTO sessions(id,workflow_id,agent_binding_id,status,created_by_account_id) VALUES(${unusedId},${workflowId},${binding!.agent_binding_id},'active',${ownerId})`;await tx`INSERT INTO session_nodes(id,workflow_id,session_id,title,node_kind,growth_state) VALUES(${randomUUID()},${workflowId},${unusedId},'Unused source','mainline','active')`;});
 const [before]=await sql`SELECT acl_version FROM workflows WHERE id=${workflowId}`;
 const handler=makeWorkbenchEventsHandler({publicOrigin:'http://127.0.0.1:34000',diagnostic:record=>{records.push(record);},session:async()=>({...identity,contextRef:identity.actorContextRef,expiresAt:new Date(Date.now()+60000).toISOString(),displayName:'Fixture'}),backend:()=>new CanvasEventRepository(sql,async()=>{
  if(++calls===6){if(reason==='source_set_changed')await sql`DELETE FROM sessions WHERE id=${unusedId}`;else await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${workflowId}`;}
  return identity;
 },workflowId)});
 const frame=async()=>{const next=await reader!.read();return next.done?'EOF':new TextDecoder().decode(next.value);};
 try{
  const response=await handler(new Request(`http://127.0.0.1:34000/api/workbench/events?workflowId=${workflowId}`,{headers:{origin:'http://127.0.0.1:34000'}}));expect(response.status).toBe(200);reader=response.body!.getReader();
  expect(await frame()).toBe('event: ready\ndata: {}\n\n');expect(await frame()).toBe('event: refresh\ndata: {}\n\n');
  expect(await frame()).toBe('event: authority-invalidated\ndata: {}\n\n');expect(await frame()).toBe('EOF');
  expect(records).toHaveLength(1);expect(records[0]).toMatchObject({reason,phase:'poll'});expect(calls).toBe(6);if(reason==='source_set_changed')expect((await sql`SELECT acl_version FROM workflows WHERE id=${workflowId}`)[0]!.acl_version).toBe(before!.acl_version);
  const serialized=JSON.stringify(records);for(const privateValue of [workflowId,sessionId,identity.familyRef,identity.personRef,identity.actorContextRef])expect(serialized).not.toContain(privateValue);
 }finally{await reader?.cancel();}
});
