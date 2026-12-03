import postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import type { FamilyWorkToCanvas } from '@ai-super-canvas/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {WorkbenchRepository} from './workbench-repository';
import { createPostgresControlPlaneRepository } from './postgres-control-plane-repository';

const url = process.env.DATABASE_URL!;
const sql = postgres(url);
const repo = createPostgresControlPlaneRepository(url);
const scope = { familyRef: 'family:one', personRef: 'person:alice', personDisplayName: 'Alice' };
const work: FamilyWorkToCanvas = { schemaVersion: 'family-work-to-canvas/1.1', agentRef: 'agent:alice', sourceWork: { schemaVersion: 'resource-ref/1.0', system: 'family-ai', kind: 'work', id: 'work:one', uri: 'ai://family-ai/work/work:one' }, title: 'Project', goal: 'Goal', summary: '', messageRefs: [], assets: [], sourceSequence: 0, idempotencyKey: 'fixture-conversion-one' };

describe('Family Workflow persistent conversion', () => {
  it('keeps the Family Project private even if a workspace viewer grant is inserted', async () => {
    const result = await create();
    const accountId = randomUUID();
    await sql`INSERT INTO accounts (id, auth_subject, display_name) VALUES (${accountId}, 'fixture:foreign-viewer', 'Foreign fixture')`;
    await sql`INSERT INTO workspace_members (workspace_id, account_id, role) SELECT workspace_id, ${accountId}, 'viewer' FROM workflows WHERE id = ${result.workflow.id}`;
    await expect(repo.hydrateWorkflow({ actor: { accountId, authSubject: 'fixture:foreign-viewer' }, workflowId: result.workflow.id })).rejects.toThrow();
    const [owner] = await sql`SELECT id, auth_subject FROM accounts WHERE id = (SELECT account_id FROM family_workflow_links WHERE workflow_id = ${result.workflow.id})`;
    expect((await repo.hydrateWorkflow({ actor: { accountId: owner!.id, authSubject: owner!.auth_subject }, workflowId: result.workflow.id })).workflow.id).toBe(result.workflow.id);
  });
  beforeEach(async () => { await repo.resetTestData(); });
  afterAll(async () => { await repo.close(); await sql.end(); });
  const create = (changes = {}, actor = scope) => repo.createFamilyWorkflow({ actor, work: { ...work, ...changes }, deepLinkOrigin: 'http://127.0.0.1:3000' });
  it('makes one private Project=Workflow and root Session across concurrent retries and new device commands', async () => {
    const results = await Promise.all([create(), create()]);
    expect(results[0]).toEqual(results[1]);
    expect(await create({ idempotencyKey: 'fixture-other-device-key' })).toEqual(results[0]);
    expect(await repo.createFamilyWorkflow({ actor: scope, work, deepLinkOrigin: 'https://changed.example.invalid' })).toEqual(results[0]);
    const counts = await sql`SELECT (SELECT count(*) FROM workflows)::int AS workflows, (SELECT count(*) FROM sessions)::int AS sessions`;
    expect(counts[0]).toEqual({ workflows: 1, sessions: 1 });
    const reopened = createPostgresControlPlaneRepository(url);
    try { expect(await reopened.createFamilyWorkflow({ actor: scope, work, deepLinkOrigin: 'http://127.0.0.1:3000' })).toEqual(results[0]); } finally { await reopened.close(); }
  });
  it('rejects a changed payload under the same key without exposing a receipt to another person', async () => {
    await create();
    await expect(create({ title: 'changed' })).rejects.toThrow('IDEMPOTENCY_CONFLICT');
    await expect(repo.revokeFamilyWorkflowLink({ actor: { ...scope, personRef: 'person:bob' }, workflowId: (await create()).workflow.id, sourceWorkUri: work.sourceWork.uri })).rejects.toThrow();
    expect((await sql`SELECT count(*)::int AS count FROM sessions`)[0]?.count).toBe(1);
  });
  it('revokes only the source link, preserves history and does not recreate a revoked conversion on replay', async () => {
    const result = await create();
    const command = { actor: scope, workflowId: result.workflow.id, sourceWorkUri: work.sourceWork.uri };
    await repo.revokeFamilyWorkflowLink(command);
    await repo.revokeFamilyWorkflowLink(command);
    await expect(create()).rejects.toThrow('FAMILY_LINK_REVOKED');
    expect((await sql`SELECT count(*)::int AS count FROM workflows`)[0]?.count).toBe(1);
  });
  it('rejects unsupported or duplicated file references before creating a project',async()=>{
    const asset={schemaVersion:'asset-ref/1.0',asset:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'attachment',id:'attachment:synthetic',uri:'ai://family-ai/attachment/attachment:synthetic'},fileName:'synthetic.txt',mediaType:'text/plain',sizeBytes:8,sha256:'a'.repeat(64),sensitivity:'project-private',retrievalMode:'capability'};
    for(const assets of [[asset,asset],[{...asset,sensitivity:'public'}],[{...asset,sizeBytes:209715201}]])await expect(create({assets})).rejects.toThrow('INVALID_ATTACHMENT_REFERENCE');
    await expect(create({assets:[{...asset,asset:{...asset.asset,uri:'ai://family-ai/attachment/attachment:other'}}]})).rejects.toThrow('ResourceRef uri must match system/kind/id');
    expect((await sql`SELECT count(*)::int AS count FROM workflows`)[0]?.count).toBe(0);
  });
  it('denies a projected attachment response when root permission is revoked during final live proof',async()=>{
    const asset={schemaVersion:'asset-ref/1.0',asset:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'attachment',id:'attachment:synthetic',uri:'ai://family-ai/attachment/attachment:synthetic'},fileName:'synthetic-private.txt',mediaType:'text/plain',sizeBytes:8,sha256:'a'.repeat(64),sensitivity:'project-private',retrievalMode:'capability'};
    const result=await create({assets:[asset]});const [link]=await sql`SELECT root_session_id FROM family_workflow_links WHERE workflow_id=${result.workflow.id}`;
    await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${result.workflow.id},${link!.root_session_id},true,true)`;
    let calls=0;let ready!:()=>void,release!:()=>void;const waiting=new Promise<void>(resolve=>{ready=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});
    const view=new WorkbenchRepository(sql,async()=>{if(++calls===4){ready();await held;}return {...scope,actorContextRef:'actor-context:fixture'};});
    const response=view.open(result.workflow.id).then(()=>({denied:false}),error=>({denied:error.message==='FORBIDDEN'}));await waiting;
    try{await sql`UPDATE process_source_permissions SET read_allowed=false WHERE session_id=${link!.root_session_id}`;}finally{release();}
    expect(await response).toEqual({denied:true});
  });
  it('persists authoritative attachment references atomically and filters them after source revocation',async()=>{
    const asset={schemaVersion:'asset-ref/1.0',asset:{schemaVersion:'resource-ref/1.0',system:'family-ai',kind:'attachment',id:'attachment:synthetic',uri:'ai://family-ai/attachment/attachment:synthetic'},fileName:'synthetic.txt',mediaType:'text/plain',sizeBytes:8,sha256:'a'.repeat(64),sensitivity:'project-private',retrievalMode:'capability'};
    const result=await create({assets:[asset]});expect(await create({assets:[asset]})).toEqual(result);
    const view=new WorkbenchRepository(sql,async()=>({...scope,actorContextRef:'actor-context:fixture'}));
    expect(await view.open(result.workflow.id)).toMatchObject({assets:[asset]});
    await expect(create({assets:[{...asset,sha256:'b'.repeat(64)}]})).rejects.toThrow('IDEMPOTENCY_CONFLICT');
    await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${result.workflow.id},${result.rootSession.id},false,true)`;
    expect(await view.open(result.workflow.id)).toMatchObject({assets:[]});
    expect((await sql`SELECT count(*)::int AS n FROM family_workflow_links`)[0]!.n).toBe(1);
  });

});
