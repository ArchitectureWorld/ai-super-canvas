import { createHash } from 'node:crypto';
import { canonicalIntegrationJson } from '@ai-super-canvas/core';
import { describe, expect, it } from 'vitest';
import * as handlers from './handlers';

const ref = (system: string, kind: string, id: string) => ({ schemaVersion: 'resource-ref/1.0', system, kind, id, uri: `ai://${system}/${kind}/${id}` });
const actor = { schemaVersion: 'actor-context/1.0', actorKind: 'person', principal: ref('family-ai', 'person', 'person:alice'), family: ref('family-ai', 'family', 'family:one'), entryAudience: 'personal', authStrength: 'session', scopes: ['canvas:session:write'], requestId: 'request:fixture-12345', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
const work = { schemaVersion: 'family-work-to-canvas/1.1', agentRef: 'agent:alice', sourceWork: ref('family-ai', 'work', 'work:one'), title: 'Fixture project', goal: 'Fixture goal', summary: '', messageRefs: [], assets: [], sourceSequence: 0, idempotencyKey: 'fixture-conversion-one' };
const authorizationRef = `work-authorization:${'a'.repeat(64)}`;
const proof = () => ({ protocolVersion: 1, actor: { protocolVersion: 1, contextRef: 'actor-context:fixture', product: 'canvas', familyRef: 'family:one', personRef: 'person:alice', deviceRef: 'device:one', entrySessionRef: 'entry-session:one', personDisplayName: 'Alice', familyDisplayName: 'Fixture', roles: ['member'], assignmentVersion: 1, contextVersion: 1, expiresAt: new Date(Date.now() + 60_000).toISOString() }, sourceWork: work.sourceWork, sourceSequence: 0 });
const result = { schemaVersion: 'family-workflow-result/1.0', workflow: ref('super-canvas', 'workflow', '40404040-4040-4040-8040-404040404040'), rootSession: ref('super-canvas', 'session', '50505050-5050-4050-8050-505050505050'), deepLink: 'http://127.0.0.1:3000/control-plane-test?sessionId=50505050-5050-4050-8050-505050505050' };

function fixture() {
  let writes = 0;
  let revoked = false;
  const handle = handlers.makeFamilyWorkflowHandler({
    verify: async () => { if (revoked) throw new Error('revoked'); return proof(); },
    create: async () => { writes++; return result; },
    revoke: async () => {},
  });
  const request = (body: unknown = { actor, work }, reference: string | null = authorizationRef) => new Request('http://127.0.0.1:3000/api/v1/integrations/family-workflows', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(reference ? { 'X-Family-Authorization-Ref': reference } : {}) }, body: JSON.stringify(body) });
  return { handle, request, writes: () => writes, revoke: () => { revoked = true; } };
}

describe('Family workflow receiver HTTP contract', () => {
  it('authorizes link revocation using the live source Work rather than a supplied owner', async () => {
    let target: unknown;
    const handle = handlers.makeFamilyWorkflowRevokeHandler({ verify: async () => proof(), create: async () => result, revoke: async (input) => { target = input; } });
    const request = new Request('http://127.0.0.1:3000/api/v1/integrations/family-workflows/' + result.workflow.id, { method: 'DELETE', headers: { 'Content-Type': 'application/json', 'X-Family-Authorization-Ref': authorizationRef }, body: JSON.stringify({ actor }) });
    expect((await handle(request, { workflowId: result.workflow.id })).status).toBe(200);
    expect(target).toEqual(expect.objectContaining({ actor: expect.objectContaining({ personRef: 'person:alice' }), workflowId: result.workflow.id, sourceWorkUri: work.sourceWork.uri }));
  });
  it('requires proof before persistence and rechecks it on retries', async () => {
    const f = fixture();
    expect((await f.handle(f.request({ actor, work }, null))).status).toBe(403);
    expect(f.writes()).toBe(0);
    const response = await f.handle(f.request());
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual(result);
    f.revoke();
    expect((await f.handle(f.request())).status).toBe(403);
    expect(f.writes()).toBe(1);
  });
  it('rejects self-reported identities and mismatched source scopes', async () => {
    const f = fixture();
    expect((await f.handle(f.request({ actor: { ...actor, principal: ref('family-ai', 'person', 'person:bob') }, work }))).status).toBe(403);
    expect((await f.handle(f.request({ actor, work: { ...work, sourceWork: ref('family-ai', 'work', 'work:other') } }))).status).toBe(403);
    expect(f.writes()).toBe(0);
  });
  it('passes signed attachment references through live authorization before persistence or replay',async()=>{
    const asset={schemaVersion:'asset-ref/1.0',asset:ref('family-ai','attachment','attachment:synthetic'),fileName:'synthetic.txt',mediaType:'text/plain',sizeBytes:8,sha256:'a'.repeat(64),sensitivity:'project-private',retrievalMode:'capability'};
    const body={actor,work:{...work,assets:[asset]}};let verifiedHash:string|undefined;let stored:unknown;let revoked=false;
    const handle=handlers.makeFamilyWorkflowHandler({verify:async input=>{verifiedHash=input.payloadHash;if(revoked)throw new Error('revoked');return proof();},create:async input=>{stored=input.work;return result;},revoke:async()=>{}});
    const f=fixture();expect((await handle(f.request(body,null))).status).toBe(403);expect(stored).toBeUndefined();
    expect((await handle(f.request(body))).status).toBe(201);expect(stored).toEqual(body.work);
    expect(verifiedHash).toBe(createHash('sha256').update(canonicalIntegrationJson(body)).digest('hex'));
    stored=undefined;revoked=true;expect((await handle(f.request(body))).status).toBe(403);expect(stored).toBeUndefined();
  });
  it('maps unsupported receiver asset capabilities to a safe request error',async()=>{
    const handle=handlers.makeFamilyWorkflowHandler({verify:async()=>proof(),create:async()=>{throw new Error('INVALID_ATTACHMENT_REFERENCE');},revoke:async()=>{}});
    const f=fixture();const response=await handle(f.request());expect(response.status).toBe(400);expect(await response.text()).not.toContain('INVALID_ATTACHMENT_REFERENCE');
  });
  it('rejects malformed asset references and hides upstream errors', async () => {
    const f = fixture();
    expect((await f.handle(f.request({ actor, work: { ...work, assets: [{ invalid: true }] } }))).status).toBe(400);
    f.revoke();
    const response = await f.handle(f.request());
    expect(await response.text()).not.toContain('revoked');
  });
});
