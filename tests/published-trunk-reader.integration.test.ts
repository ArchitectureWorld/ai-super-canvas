import {createHash, randomUUID} from 'node:crypto';
import {afterAll, beforeEach, expect, it} from 'vitest';
import {DeterministicFakeRuntime} from '../packages/ai/src';
import {RunEventPump, SessionService} from '../packages/control-plane/src';
import {canonicalIntegrationJson, documentBlockText, renderStructuredDocument, type StructuredDocument} from '../packages/core/src';
import {createPostgresControlPlaneRepository, createProcessSql} from '../packages/db/src';
import {CanvasProposalRepository} from '../packages/db/src/repositories/canvas-proposal-repository';
import {WorkbenchRepository} from '../packages/db/src/repositories/workbench-repository';
import {makeWorkbenchHandler} from '../apps/web/src/server/workbench-handlers';

const sql = createProcessSql(process.env.DATABASE_URL!);
const control = createPostgresControlPlaneRepository(process.env.DATABASE_URL!);
const identity = {familyRef: 'family:trunk-reader', personRef: 'person:reader-owner', actorContextRef: 'actor-context:synthetic-reader'};
const authSubject = canonicalIntegrationJson({familyRef: identity.familyRef, personRef: identity.personRef});
const origin = 'http://localhost';
const sourceGoal = 'SYNTHETIC_SOURCE_GOAL';
const sourceSummary = 'SYNTHETIC_SOURCE_SUMMARY';
let workflowId: string;
let sessionId: string;
let messageId: string;
let baseRevisionId: string;
let accountId: string;
let bindingId: string;
let service: SessionService;
const proposals = () => new CanvasProposalRepository(sql, async () => identity);
const workbench = () => new WorkbenchRepository(sql, async () => identity);

function handler(options: {personRef?: string; reader?: WorkbenchRepository} = {}) {
  const liveIdentity = {...identity, personRef: options.personRef ?? identity.personRef};
  return makeWorkbenchHandler({
    publicOrigin: origin,
    family: {
      session: async () => ({...liveIdentity, displayName: 'Synthetic reader', contextRef: identity.actorContextRef, expiresAt: '2099-01-01T00:00:00Z'}),
      entry: async () => { throw new Error('FORBIDDEN'); },
    },
    repository: (_session, revalidate) => options.reader ?? new WorkbenchRepository(sql, async () => {
      const live = await revalidate();
      return {familyRef: live.familyRef, personRef: live.personRef, actorContextRef: live.contextRef};
    }),
    proposals: revalidate => new CanvasProposalRepository(sql, async () => {
      const live = await revalidate();
      return {familyRef: live.familyRef, personRef: live.personRef, actorContextRef: live.contextRef};
    }),
  });
}
function request(body: Record<string, unknown>) {
  return new Request(`${origin}/api/workbench`, {
    method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify(body),
  });
}
const openRequest = () => request({action: 'open', workflowId});

beforeEach(async () => {
  await control.resetTestData();
  const runtime = new DeterministicFakeRuntime();
  const pump = new RunEventPump(control, runtime);
  service = new SessionService(control, runtime, pump);
  const boot = await service.bootstrapLocalAlpha({commandId: randomUUID(), authSubject, displayName: 'Synthetic reader'});
  workflowId = boot.workflowId;
  baseRevisionId = boot.trunkRevisionId;
  accountId = boot.accountId;
  bindingId = boot.agentBindingId;
  const actor = {accountId, authSubject};
  const session = await service.createRootSession({actor, commandId: randomUUID(), workflowId, agentBindingId: bindingId, title: 'Synthetic source'});
  sessionId = session.sessionId;
  const run = await service.startRun({actor, commandId: randomUUID(), sessionId, idempotencyKey: randomUUID(), content: 'Synthetic source for published reader regression'});
  await pump.waitForIdle(run.runId);
  const [message] = await sql`SELECT id FROM messages WHERE session_id=${sessionId} AND role='assistant' AND status='completed'`;
  messageId = String(message!.id);
  const sourceWork = {schemaVersion: 'resource-ref/1.0', system: 'family-ai', kind: 'work', id: 'work:trunk-reader', uri: 'ai://family-ai/work/work:trunk-reader'};
  const source = {schemaVersion: 'family-work-source/1.0', sourceSequence: 0, sourceWork, goal: sourceGoal, summary: sourceSummary, messageRefs: [], assets: []};
  const content = {type: 'document', blocks: [{type: 'family-work-source', ...source}]};
  const contentHash = createHash('sha256').update(canonicalIntegrationJson(content)).digest('hex');
  // Synthetic initial Family source; every result below is published via the real proposal acceptance transaction.
  await sql`UPDATE trunk_revisions SET content=${sql.json(content)},content_hash=${contentHash} WHERE id=${baseRevisionId}`;
  const payload = canonicalIntegrationJson({...source, schemaVersion: 'family-work-to-canvas/1.1', title: 'Synthetic reader', agentRef: 'agent:fixture', idempotencyKey: 'reader-source'});
  await sql`INSERT INTO family_workflow_links(source_work_uri,family_ref,person_ref,source_sequence,workflow_id,root_session_id,account_id,payload_canonical,status)
    VALUES(${sourceWork.uri},${identity.familyRef},${identity.personRef},0,${workflowId},${sessionId},${accountId},${payload},'active')`;
});
afterAll(async () => { await sql.end(); await control.close(); });

function document(): StructuredDocument {
  return {namespace: 'canvas.structured-document', schema_version: 1, documentId: randomUUID(), documentRevision: 1, previousArtifactId: null,
    blocks: [{id: 'reader-table', type: 'table', page: null, raw: 'Synthetic|Value', headers: ['Synthetic'], rows: [['READER_TABLE_MARKER']], units: [null], references: []}]};
}
async function publish(input: {text?: string; document?: StructuredDocument; base?: string} = {}) {
  const text = input.document ? renderStructuredDocument(input.document) : input.text ?? 'SYNTHETIC_PUBLISHED_PARAGRAPH';
  const proposal = await proposals().create({workflowId, sourceMessageId: messageId, baseRevisionId: input.base ?? baseRevisionId, title: 'Synthetic publication', text,
    ...(input.document ? {structuredDocument: input.document} : {}), commandKey: randomUUID()});
  const review = await proposals().compare({workflowId, proposalId: proposal.id, expectedVersion: 1, notes: ''});
  const accepted = await proposals().accept({workflowId, proposalId: proposal.id, expectedVersion: 1, reviewId: review.reviewId!, commandKey: randomUUID()});
  return {proposal, revision: accepted.trunkRevisionId, text};
}
function historicalRequest(publication: Awaited<ReturnType<typeof publish>>, doc: StructuredDocument) {
  const p = publication.proposal;
  return request({action: 'project-document-version', workflowId, proposalId: p.id, artifactId: p.artifactId, artifactHash: p.artifactHash,
    documentId: doc.documentId, documentRevision: doc.documentRevision, artifactRevision: p.artifactRevision});
}
async function anchoredDocument() {
  const doc = document();
  const publication = await publish({document: doc});
  const p = publication.proposal;
  await service.createAnchoredSession({actor: {accountId, authSubject}, command: {kind: 'anchor-trunk', commandId: randomUUID(), workflowId,
    sourceRevisionId: publication.revision, agentBindingId: bindingId, title: 'Synthetic table branch', anchor: {sourceKind: 'trunk-revision', sourceId: publication.revision,
      selector: {kind: 'table-cell', exact: documentBlockText(doc, 'reader-table'), proposalId: p.id, artifactId: p.artifactId, artifactRevision: p.artifactRevision!, artifactHash: p.artifactHash!,
        documentId: doc.documentId, documentRevision: 1, blockId: 'reader-table', cellPath: {row: 0, column: 0}}}}});
  return {doc, publication};
}
async function expectDenied(response: Response, ...secrets: string[]) {
  expect(response.status).toBe(403);
  const body = await response.text();
  for (const secret of secrets) expect(body).not.toContain(secret);
}

it('reads an actually published ordinary paragraph mixed with Family source through BFF refresh and fresh reopen', async () => {
  const published = await publish();
  const refresh = handler();
  for (const read of [refresh, refresh, handler()]) {
    const response = await read(openRequest());
    expect(response.status).toBe(200);
    const project = await response.json();
    expect(project.trunkRevisionId).toBe(published.revision);
    expect(project.trunkText).toBe(`${sourceGoal}\n\n${sourceSummary}\n\n${published.text}`);
  }
});

it('reads structured and ordinary published paragraphs together and reopens immutable V1 through the real historical BFF reader after V2', async () => {
  const v1 = document();
  const first = await publish({document: v1});
  const plain = await publish({base: first.revision, text: 'SYNTHETIC_INTERMEDIATE_PARAGRAPH'});
  const v2 = {...v1, documentRevision: 2, previousArtifactId: first.proposal.artifactId,
    blocks: [{...v1.blocks[0]!, raw: 'Synthetic|V2', rows: [['READER_TABLE_V2']]}]} as StructuredDocument;
  const second = await publish({document: v2, base: plain.revision});
  for (const read of [handler(), handler()]) {
    const response = await read(openRequest());
    expect(response.status).toBe(200);
    const project = await response.json();
    expect(project.trunkRevisionId).toBe(second.revision);
    expect(project.trunkText).toBe([sourceGoal, sourceSummary, first.text, plain.text, second.text].join('\n\n'));
    const historical = await read(historicalRequest(first, v1));
    expect(historical.status).toBe(200);
    expect((await historical.json()).document).toEqual(v1);
  }
});

it.each([
  ['unknown block', {type: 'unsupported-reader-node', text: 'INVALID_READER_SECRET'}],
  ['missing paragraph content', {type: 'paragraph', text: 'INVALID_READER_SECRET'}],
  ['non-array paragraph content', {type: 'paragraph', content: 'INVALID_READER_SECRET'}],
  ['non-text inline node', {type: 'paragraph', content: [{type: 'unknown-inline', text: 'INVALID_READER_SECRET'}]}],
  ['non-string text leaf', {type: 'paragraph', content: [{type: 'text', text: 123}]}],
  ['invalid Family source', {type: 'family-work-source', schemaVersion: 'family-work-source/1.0', goal: 'INVALID_READER_SECRET', summary: 123}],
])('fails closed for persisted %s without exposing any partially rendered publication', async (_name, block) => {
  const published = await publish();
  const [row] = await sql`SELECT content FROM trunk_revisions WHERE id=${published.revision}`;
  const content = {...row!.content, blocks: [...row!.content.blocks, block]};
  await sql`UPDATE trunk_revisions SET content=${sql.json(content)} WHERE id=${published.revision}`;
  await expect(workbench().open(workflowId)).rejects.toThrow('UNAVAILABLE');
  const response = await handler()(openRequest());
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const body = await response.text();
  for (const secret of [published.text, sourceGoal, 'INVALID_READER_SECRET']) expect(body).not.toContain(secret);
});

it('denies a foreign actor both the published BFF project and the exact historical document', async () => {
  const doc = document();
  const publication = await publish({document: doc});
  const foreign = handler({personRef: 'person:reader-foreign'});
  await expectDenied(await foreign(openRequest()), publication.text, sourceGoal);
  await expectDenied(await foreign(historicalRequest(publication, doc)), publication.text, 'READER_TABLE_MARKER');
});

it('denies published rich project and historical document after captured source revocation', async () => {
  const {doc, publication} = await anchoredDocument();
  await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,false)`;
  await expectDenied(await handler()(openRequest()), publication.text, 'READER_TABLE_MARKER');
  await expectDenied(await handler()(historicalRequest(publication, doc)), publication.text, 'READER_TABLE_MARKER');
});

it('revalidates source permission after the final async Family proof before returning the published project or history', async () => {
  const {doc, publication} = await anchoredDocument();
  let proofs = 0;
  const reader = new WorkbenchRepository(sql, async () => {
    if (++proofs === 3) await sql`INSERT INTO process_source_permissions(workflow_id,session_id,read_allowed,write_allowed) VALUES(${workflowId},${sessionId},false,false)`;
    return identity;
  });
  await expectDenied(await handler({reader})(openRequest()), publication.text, 'READER_TABLE_MARKER');
  expect(proofs).toBeGreaterThanOrEqual(3);
  await expectDenied(await handler()(historicalRequest(publication, doc)), publication.text, 'READER_TABLE_MARKER');
});
