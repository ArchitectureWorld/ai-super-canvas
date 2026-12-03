import postgres from 'postgres';
import {randomUUID,createHash} from 'node:crypto';
import {canonicalIntegrationJson} from '@ai-super-canvas/core';
import {afterAll,beforeEach,expect,it} from 'vitest';
import * as db from '../index';
const url=process.env.DATABASE_URL!;
const sql=postgres(url);
const control=db.createPostgresControlPlaneRepository(url);
const owner={familyRef:'family:a09',personRef:'person:a09-owner',personDisplayName:'Synthetic A09 owner',actorContextRef:'actor-context:a09-owner'};
let workflowId:string;
beforeEach(async()=>{
 await control.resetTestData();
 const project=await control.createFamilyWorkflow({actor:owner,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:a09-owner',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'work:a09-source',uri:'ai://family-ai/work/work:a09-source'},title:'Synthetic shared target',goal:'PRIVATE_ROOT_GOAL',summary:'PRIVATE_ROOT_TEXT',messageRefs:[],assets:[],sourceSequence:0,idempotencyKey:randomUUID()}});
 workflowId=project.workflow.id;
});
afterAll(async()=>{await control.close();await sql.end();});
it('requires explicit Workflow membership rather than a workspace viewer grant',async()=>{
 const accountId=randomUUID(),subject=JSON.stringify({familyRef:owner.familyRef,personRef:'person:a09-viewer'});
 await sql`INSERT INTO accounts(id,auth_subject,display_name) VALUES(${accountId},${subject},'Synthetic viewer')`;
 await sql`INSERT INTO workspace_members(workspace_id,account_id,role) SELECT workspace_id,${accountId},'viewer' FROM workflows WHERE id=${workflowId}`;
 expect(db).toHaveProperty('SharedProjectRepository');
 const repository=new db.SharedProjectRepository(sql,async()=>({...owner,personRef:'person:a09-viewer'}));
 await expect(repository.authorize(workflowId,'read')).rejects.toThrow('FORBIDDEN');
});
const viewer={...owner,personRef:'person:a09-viewer',personDisplayName:'Synthetic viewer',actorContextRef:'actor-context:a09-viewer'};
const shared=(actor=owner)=>new db.SharedProjectRepository(sql,async()=>actor,async personRef=>{if(personRef!==viewer.personRef)throw new Error('FORBIDDEN');return {familyRef:viewer.familyRef,personRef,displayName:viewer.personDisplayName};});
const grant=(role:'viewer'|'editor'='viewer')=>shared().grantMember(workflowId,{familyRef:viewer.familyRef,personRef:viewer.personRef,displayName:viewer.personDisplayName},role);
it('lets an explicit viewer read the shared target while keeping old private Sessions closed',async()=>{
 await grant();const member=shared(viewer);expect(await member.authorize(workflowId,'read')).toMatchObject({personRef:viewer.personRef,role:'viewer'});
 await expect(member.authorize(workflowId,'transfer')).rejects.toThrow('FORBIDDEN');await expect(member.authorize(workflowId,'manage')).rejects.toThrow('FORBIDDEN');
 const [account]=await sql`SELECT account_id FROM workflow_project_members WHERE workflow_id=${workflowId} AND person_ref=${viewer.personRef}`;
 await expect(control.hydrateWorkflow({actor:{accountId:account!.account_id,authSubject:JSON.stringify({familyRef:viewer.familyRef,personRef:viewer.personRef})},workflowId})).rejects.toThrow();
 expect((await sql`SELECT count(*)::int AS n FROM workspace_members WHERE account_id=${account!.account_id}`)[0]!.n).toBe(0);
});
it('supports editor transfer, monotonic revocation and idempotent membership changes',async()=>{
 const before=await shared().authorize(workflowId);await grant('editor');const added=await shared(viewer).authorize(workflowId,'transfer');expect(added.aclVersion).toBeGreaterThan(before.aclVersion);
 await grant('editor');expect((await shared(viewer).authorize(workflowId)).aclVersion).toBe(added.aclVersion);
 await shared().revokeMember(workflowId,viewer.personRef);await expect(shared(viewer).authorize(workflowId)).rejects.toThrow('FORBIDDEN');const revoked=await shared().authorize(workflowId);expect(revoked.aclVersion).toBeGreaterThan(added.aclVersion);
 await shared().revokeMember(workflowId,viewer.personRef);expect((await shared().authorize(workflowId)).aclVersion).toBe(revoked.aclVersion);await grant('viewer');expect((await shared(viewer).authorize(workflowId)).role).toBe('viewer');
});
it('denies foreign-family membership and missing/revoked Family links',async()=>{
 await expect(shared().grantMember(workflowId,{familyRef:'family:foreign',personRef:viewer.personRef,displayName:'Synthetic foreign'},'viewer')).rejects.toThrow('FORBIDDEN');await grant();
 await sql`UPDATE family_workflow_links SET status='revoked' WHERE workflow_id=${workflowId}`;
 await expect(shared(viewer).authorize(workflowId)).rejects.toThrow('FORBIDDEN');await expect(shared().authorize(workflowId)).rejects.toThrow('FORBIDDEN');
});
it('rejects a member account binding changed outside the verified Family identity',async()=>{
 await grant();await sql`UPDATE accounts SET auth_subject='fixture:foreign-subject' WHERE id=(SELECT account_id FROM workflow_project_members WHERE workflow_id=${workflowId} AND person_ref=${viewer.personRef})`;
 await expect(shared(viewer).authorize(workflowId)).rejects.toThrow('FORBIDDEN');
});
it('denies a response if live Family identity changes at the final check',async()=>{
 await grant();let calls=0;const member=new db.SharedProjectRepository(sql,async()=>++calls<3?viewer:{...viewer,personRef:'person:a09-nonmember'});
 await expect(member.authorize(workflowId)).rejects.toThrow('FORBIDDEN');
});
it('enforces same-Family Workflow grants in the database and refuses forged owner bindings',async()=>{
 await grant();await expect(sql`UPDATE workflow_project_members SET family_ref='family:foreign' WHERE workflow_id=${workflowId}`).rejects.toMatchObject({code:'23503'});
 await sql`UPDATE accounts SET auth_subject='fixture:forged-owner' WHERE id=(SELECT account_id FROM family_workflow_links WHERE workflow_id=${workflowId})`;
 await expect(shared(viewer).authorize(workflowId)).rejects.toThrow('FORBIDDEN');
});
it('keeps reservations hidden and resumes one transfer across repository recreation',async()=>{
 const request={schemaVersion:'project-transfer/1.0' as const,workflowId,commandKey:randomUUID(),agentRef:'agent:a09-owner',chatRef:'chat:a09-private',messageRefs:['message:a09-selected']};
 const reservation=await shared().reserveTransfer(request);expect(reservation.phase).toBe('reserved');expect(await shared().listTransfers(workflowId)).toEqual([]);
 expect(await shared().reserveTransfer(request)).toEqual(reservation);
 const snapshot={schemaVersion:'project-transfer/1.0' as const,workflowId,transferRef:'project-transfer:'+randomUUID(),state:'prepared' as const,snapshotHash:'sha256:'+'a'.repeat(64),messages:[{messageRef:'message:a09-selected',role:'user' as const,text:'EXPLICITLY_TRANSFERRED_TEXT',attachmentRefs:[]}],assets:[]};
 snapshot.snapshotHash='sha256:'+createHash('sha256').update(canonicalIntegrationJson({transferRef:snapshot.transferRef,workflowId:snapshot.workflowId,messages:snapshot.messages,assets:snapshot.assets})).digest('hex');
 await shared().recordPrepared(reservation.id,snapshot);expect(await shared().listTransfers(workflowId)).toEqual([]);
 expect((await shared().reserveTransfer(request)).snapshot).toEqual(snapshot);
 await grant();await shared().publishTransfer(reservation.id,{...snapshot,state:'ready'});
 expect((await shared(viewer).listTransfers(workflowId)).map(item=>item.snapshot?.messages[0]?.text)).toEqual(['EXPLICITLY_TRANSFERRED_TEXT']);
 expect((await shared().reserveTransfer(request)).phase).toBe('ready');
});
it('checks current writer permission before any receipt replay and rejects changed same-key payloads',async()=>{
 await grant('editor');const request={schemaVersion:'project-transfer/1.0' as const,workflowId,commandKey:randomUUID(),agentRef:'agent:a09-viewer',messageRefs:['message:a09-viewer-selected']};
 await shared(viewer).reserveTransfer(request);await expect(shared(viewer).reserveTransfer({...request,messageRefs:['message:a09-viewer-other']})).rejects.toThrow('IDEMPOTENCY_CONFLICT');
 await shared().revokeMember(workflowId,viewer.personRef);await expect(shared(viewer).reserveTransfer(request)).rejects.toThrow('FORBIDDEN');
});
it('does not publish a prepared transfer after writer revocation or with a different Family target/hash',async()=>{
 await grant('editor');const request={schemaVersion:'project-transfer/1.0' as const,workflowId,commandKey:randomUUID(),agentRef:'agent:a09-viewer',messageRefs:['message:a09-viewer-selected']};const reserved=await shared(viewer).reserveTransfer(request);
 const snapshot={schemaVersion:'project-transfer/1.0' as const,workflowId,transferRef:'project-transfer:'+randomUUID(),state:'prepared' as const,snapshotHash:'sha256:'+'b'.repeat(64),messages:[{messageRef:'message:a09-viewer-selected',role:'user' as const,text:'EXPLICITLY_TRANSFERRED_TEXT',attachmentRefs:[]}],assets:[]};
 snapshot.snapshotHash='sha256:'+createHash('sha256').update(canonicalIntegrationJson({transferRef:snapshot.transferRef,workflowId:snapshot.workflowId,messages:snapshot.messages,assets:snapshot.assets})).digest('hex');
 await expect(shared(viewer).recordPrepared(reserved.id,{...snapshot,workflowId:randomUUID()})).rejects.toThrow('FORBIDDEN');
 await shared(viewer).recordPrepared(reserved.id,snapshot);await expect(shared(viewer).publishTransfer(reserved.id,{...snapshot,state:'ready',snapshotHash:'sha256:'+'c'.repeat(64)})).rejects.toThrow('INVALID_SOURCE_SNAPSHOT');
 await shared().revokeMember(workflowId,viewer.personRef);await expect(shared(viewer).publishTransfer(reserved.id,{...snapshot,state:'ready'})).rejects.toThrow('FORBIDDEN');expect(await shared().listTransfers(workflowId)).toEqual([]);
});
it('rejects an unbound prepared payload in native SQL, including a null transfer reference',async()=>{
 const request={schemaVersion:'project-transfer/1.0' as const,workflowId,commandKey:randomUUID(),agentRef:'agent:a09-owner',messageRefs:['message:a09-selected']};const reserved=await shared().reserveTransfer(request);
 await expect(sql`UPDATE workflow_project_transfers SET phase='prepared',snapshot_json='{}'::jsonb WHERE id=${reserved.id}`).rejects.toMatchObject({code:'23514'});
});
it('does not invent a platform identity when Family directory verification rejects the candidate',async()=>{
 const repository=new db.SharedProjectRepository(sql,async()=>owner,async()=>{throw new Error('FORBIDDEN');});
 await expect(repository.grantMember(workflowId,{familyRef:owner.familyRef,personRef:'person:a09-not-issued',displayName:'Unverified candidate'},'viewer')).rejects.toThrow('FORBIDDEN');
 expect((await sql`SELECT count(*)::int AS n FROM workflow_project_members WHERE workflow_id=${workflowId}`)[0]!.n).toBe(0);
});
async function waitForLock(kind:'advisory'|'workflow'){
 for(let attempt=0;attempt<100;attempt++){
  const [row]=await sql`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.datname=current_database() AND NOT l.granted AND CASE WHEN ${kind}='advisory' THEN l.locktype='advisory' ELSE a.query LIKE '%FROM workflows%FOR UPDATE%' END`;
  if(row!.n>0)return;await new Promise(resolve=>setTimeout(resolve,10));
 }throw new Error('Expected PostgreSQL authority lock was not observed');
}
it('serializes a concurrent same-key command across different Workflows and returns a conflict',async()=>{
 const other=await control.createFamilyWorkflow({actor:owner,deepLinkOrigin:'http://127.0.0.1:3000',work:{schemaVersion:'family-work-to-canvas/1.1',agentRef:'agent:a09-owner',sourceWork:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'work',id:'work:a09-other',uri:'ai://family-ai/work/work:a09-other'},title:'Other synthetic target',goal:'OTHER_PRIVATE_GOAL',summary:'',messageRefs:[],assets:[],sourceSequence:0,idempotencyKey:randomUUID()}});
 const request={schemaVersion:'project-transfer/1.0' as const,workflowId,commandKey:randomUUID(),agentRef:'agent:a09-owner',messageRefs:['message:a09-selected']};
 let arrived!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>{arrived=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});let calls=0;
 const first=new db.SharedProjectRepository(sql,async()=>{if(++calls===3){arrived();await held;}return owner;});
 const one=first.reserveTransfer(request);await waiting;const two=shared().reserveTransfer({...request,workflowId:other.workflow.id});const observed=two.then(()=>({conflict:false}),error=>({conflict:error.message==='IDEMPOTENCY_CONFLICT'}));
 try{await waitForLock('advisory');}finally{release();}expect((await one).phase).toBe('reserved');expect(await observed).toEqual({conflict:true});
 expect((await sql`SELECT count(*)::int AS n FROM workflow_project_transfers WHERE command_key=${request.commandKey}`)[0]!.n).toBe(1);
});
it('holds member authority through the last read and observes revocation after its commit',async()=>{
 await grant();let arrived!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>{arrived=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});let calls=0;
 const member=new db.SharedProjectRepository(sql,async()=>{if(++calls===3){arrived();await held;}return viewer;});
 const read=member.authorize(workflowId);await waiting;const revoke=shared().revokeMember(workflowId,viewer.personRef);
 try{await waitForLock('workflow');}finally{release();}expect((await read).role).toBe('viewer');await revoke;await expect(shared(viewer).authorize(workflowId)).rejects.toThrow('FORBIDDEN');
});

it('lists only explicitly accessible targets and exposes member directory to the owner',async()=>{
 expect(await shared(viewer).listTargets()).toEqual([]);await grant();
 expect(await shared(viewer).listTargets()).toEqual([{id:workflowId,title:'Synthetic shared target',kind:'shared',role:'viewer'}]);
 expect(await shared().listMembers(workflowId)).toEqual(expect.arrayContaining([{personRef:viewer.personRef,displayName:viewer.personDisplayName,role:'viewer'}]));
 await expect(shared(viewer).listMembers(workflowId)).rejects.toThrow('FORBIDDEN');
 await shared().revokeMember(workflowId,viewer.personRef);expect(await shared(viewer).listTargets()).toEqual([]);
});
async function formalOwner(){await sql`UPDATE accounts SET auth_subject=${`family-person:${owner.personRef}`},family_ref=${owner.familyRef},family_person_ref=${owner.personRef},family_display_name='Formal family',family_role='owner',family_context_version=1,family_status='active' WHERE id=(SELECT account_id FROM family_workflow_links WHERE workflow_id=${workflowId})`;}
it('recognizes a bound formal owner through targets and management without creating another identity',async()=>{await formalOwner();expect(await shared().authorize(workflowId,'manage')).toMatchObject({role:'owner'});expect(await shared().listTargets()).toEqual([{id:workflowId,title:'Synthetic shared target',kind:'shared',role:'owner'}]);await expect(shared(viewer).authorize(workflowId,'read')).rejects.toThrow('FORBIDDEN');});
it('reuses an existing bound formal member account and keeps revoke effective',async()=>{await formalOwner();const accountId=randomUUID();await sql`INSERT INTO accounts(id,auth_subject,display_name,family_ref,family_person_ref,family_display_name,family_role,family_context_version,family_status) VALUES(${accountId},${`family-person:${viewer.personRef}`},'Formal viewer',${viewer.familyRef},${viewer.personRef},'Formal family','adult',1,'active')`;await grant();await grant();const [member]=await sql`SELECT account_id FROM workflow_project_members WHERE workflow_id=${workflowId} AND person_ref=${viewer.personRef}`;expect(member!.account_id).toBe(accountId);const [count]=await sql`SELECT count(*)::int AS n FROM accounts WHERE auth_subject=${JSON.stringify({familyRef:viewer.familyRef,personRef:viewer.personRef})}`;expect(count!.n).toBe(0);expect(await shared(viewer).authorize(workflowId)).toMatchObject({role:'viewer',accountId});await shared().revokeMember(workflowId,viewer.personRef);await expect(shared(viewer).authorize(workflowId)).rejects.toThrow('FORBIDDEN');});
it.each(['family','person'])('rejects a formal owner with conflicting persisted %s binding',async field=>{await formalOwner();if(field==='family')await sql`UPDATE accounts SET family_ref='family:foreign' WHERE id=(SELECT account_id FROM family_workflow_links WHERE workflow_id=${workflowId})`;else await sql`UPDATE accounts SET family_person_ref='person:foreign',auth_subject='family-person:person:foreign' WHERE id=(SELECT account_id FROM family_workflow_links WHERE workflow_id=${workflowId})`;await expect(shared().listTargets()).rejects.toThrow('FORBIDDEN');await expect(shared().authorize(workflowId)).rejects.toThrow('FORBIDDEN');});
