import { createHash, randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import {z} from 'zod';
import {ProcessAccessRepository} from './process-access-repository';
import { canvasProcessSnapshotSchema, canonicalIntegrationJson, type CanvasProcessSnapshot, canvasProcessScanManifestSchema, canvasProcessScanPageSchema, processScanCursorInput, processScanPayloadCanonical, type CanvasProcessScanManifest, type CanvasProcessScanPage } from '@ai-super-canvas/core';
type Identity = { familyRef: string; personRef: string; actorContextRef?:string };
const messageSnapshotSchema=canvasProcessSnapshotSchema.shape.messages.element;
export const processEvidenceInputSchema=z.object({workflowId:canvasProcessSnapshotSchema.shape.workflowId,sessionId:canvasProcessSnapshotSchema.shape.sessionId,sourceId:canvasProcessSnapshotSchema.shape.sourceId,sourceRevision:canvasProcessSnapshotSchema.shape.sourceRevision,sourceHash:canvasProcessSnapshotSchema.shape.contentHash,messageId:messageSnapshotSchema.shape.messageId,messageHash:canvasProcessSnapshotSchema.shape.contentHash,transcriptOrdinal:messageSnapshotSchema.shape.ordinal,role:messageSnapshotSchema.shape.role}).strict();
export type ProcessEvidenceInput=z.infer<typeof processEvidenceInputSchema>;
export type ProcessEvidence=ProcessEvidenceInput & {text:string;occurredAt:string};
type SnapshotInput = { workflowId: string; sessionId: string; expectedTranscriptVersion: number; commandKey: string };
type Stored = { snapshot: CanvasProcessSnapshot; event_id: string; id: string };
function textContent(value: unknown): string {
  const text = typeof value === 'string' ? value : value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && 'text' in value && typeof value.text === 'string' ? value.text : null;
  if (text === null || /[\uD800-\uDFFF]/u.test(text)) throw new Error('INCOMPLETE_TRANSCRIPT');
  return text;
}
const hash = (value: unknown) => createHash('sha256').update(canonicalIntegrationJson(value)).digest('hex');
/** Fixed server partition: deployment changes require a new protocol/attempt identity.
 * No client-controlled page size; a full transcript remains bounded by the Family contract. */
export const PROCESS_SCAN_PAGE_SIZE=100;
export function processScanAuthorizationFingerprint(actor:Identity,workflowId:string,sourceId:string,aclVersion:number):string{
  return hash(['canvas-process-scan-authorization/1',actor.familyRef,actor.personRef,workflowId,[sourceId],aclVersion,'write','agent','full_snapshot','session_transcript','canvas-process/1']);
}
export function processScanAttemptId(eventId:string,authorizationFingerprint:string):string{
  const bytes=createHash('sha256').update(JSON.stringify(['canvas-process-scan-attempt/1',eventId,authorizationFingerprint])).digest().subarray(0,16);
  bytes[6]=(bytes[6]!&15)|0x50;bytes[8]=(bytes[8]!&63)|0x80;
  const hex=bytes.toString('hex');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
export function processScanPagePayloadHash(page:CanvasProcessScanPage):string{
  return createHash('sha256').update(processScanPayloadCanonical(canvasProcessScanPageSchema.parse(page))).digest('hex');
}
const scanCursor=(manifest:CanvasProcessScanManifest,offset:number)=>createHash('sha256').update(processScanCursorInput(manifest,offset)).digest('hex');
/** Internal repository; revalidate must perform trusted live Family/Canvas authorization.
 * The caller never supplies source text, owner IDs, or a fabricated runtime. */
export class ProcessSourceRepository {
  constructor(private readonly sql: postgres.Sql, private readonly revalidate: () => Promise<Identity>) {}
  private async proof() {
    const first=await this.revalidate();
    const current=await this.revalidate();
    if(first.familyRef!==current.familyRef||first.personRef!==current.personRef)throw new Error('FORBIDDEN');
    return current;
  }
  private async authorize(tx: postgres.TransactionSql, actor:Identity, workflowId: string, sessionId: string, action:'read'|'write'='write') {
    await tx`SELECT id FROM workflows WHERE id=${workflowId} FOR SHARE`;
    const [source] = await tx`SELECT s.id,w.acl_version FROM sessions s JOIN workflows w ON w.id=s.workflow_id JOIN family_workflow_links l ON l.workflow_id=w.id LEFT JOIN process_source_permissions p ON p.session_id=s.id AND p.workflow_id=s.workflow_id WHERE s.id=${sessionId} AND s.workflow_id=${workflowId} AND l.status='active' AND l.family_ref=${actor.familyRef} AND l.person_ref=${actor.personRef} AND w.created_by_account_id=l.account_id AND w.status IN ('active','dormant') AND coalesce(p.read_allowed,true) AND (${action}='read' OR coalesce(p.write_allowed,true))`;
    if (!source) throw new Error('FORBIDDEN');
    return Number(source.acl_version);
  }
  /** Final response validation runs after business locks release. A denied response
   * never reverses a committed immutable snapshot or falsely extends an outbox lease. */
  private async finish<T>(actor:Identity,workflowId:string,sessionId:string,action:'read'|'write',epoch:number,result:T):Promise<T>{
    const current=await this.revalidate();
    if(current.familyRef!==actor.familyRef||current.personRef!==actor.personRef)throw new Error('FORBIDDEN');
    await this.sql.begin(async tx=>{
      const fresh=await this.authorize(tx,current,workflowId,sessionId,action);
      if(fresh!==epoch)throw new Error('FORBIDDEN');
    });
    return result;
  }
  /** Read exact delivered evidence; write authorization above deliberately remains unchanged. */
  async evidence(value:ProcessEvidenceInput):Promise<ProcessEvidence>{
    const input=processEvidenceInputSchema.parse(value);
    const scope=await new ProcessAccessRepository(this.sql,async()=>{const actor=await this.revalidate();if(!actor.actorContextRef)throw new Error('FORBIDDEN');return {...actor,actorContextRef:actor.actorContextRef};}).authorize({workflowId:input.workflowId,action:'read',sourceIds:[input.sourceId]});
    const current=await this.proof();
    if(current.familyRef!==scope.familyRef||current.personRef!==scope.personRef)throw new Error('FORBIDDEN');
    let epoch=0;
    const result=await this.sql.begin(async tx=>{
      epoch=await this.authorize(tx,current,input.workflowId,input.sessionId,'read');
      const [stored]=await tx`SELECT s.snapshot,s.content_hash FROM process_snapshots s JOIN process_source_outbox o ON o.snapshot_id=s.id WHERE s.workflow_id=${input.workflowId} AND s.session_id=${input.sessionId} AND s.source_revision=${input.sourceRevision} AND o.state='delivered'`;
      if(!stored)throw new Error('FORBIDDEN');
      const parsed=canvasProcessSnapshotSchema.safeParse(stored.snapshot);if(!parsed.success)throw new Error('FORBIDDEN');
      const snapshot=parsed.data;const {contentHash,...body}=snapshot;
      if(snapshot.workflowId!==input.workflowId||snapshot.sessionId!==input.sessionId||snapshot.sourceId!==input.sourceId||snapshot.sourceRevision!==input.sourceRevision||contentHash!==stored.content_hash||contentHash!==input.sourceHash||hash(body)!==contentHash)throw new Error('FORBIDDEN');
      const message=snapshot.messages.find(item=>item.messageId===input.messageId);
      // ME canvas_process hashes the whole canonical message, including role, ordinal and timestamp.
      if(!message||message.ordinal!==input.transcriptOrdinal||message.role!==input.role||hash(message)!==input.messageHash)throw new Error('FORBIDDEN');
      return {...input,text:message.text,occurredAt:message.occurredAt};
    });
    return this.finish(current,input.workflowId,input.sessionId,'read',epoch,result);
  }
  async snapshot(input: SnapshotInput) {
    if (!input.commandKey || input.commandKey.length > 200 || !Number.isSafeInteger(input.expectedTranscriptVersion) || input.expectedTranscriptVersion < 1) throw new Error('INVALID_COMMAND');
    const requestHash = hash({ sessionId: input.sessionId, expectedTranscriptVersion: input.expectedTranscriptVersion });
    const actor=await this.proof();
    let epoch=0;
    const result=await this.sql.begin(async tx => {
      epoch=await this.authorize(tx,actor,input.workflowId,input.sessionId);
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.workflowId + ':' + input.commandKey}, 31))`;
      // Session lock serializes snapshot versions and the immutable command receipt.
      const [session] = await tx`SELECT s.transcript_version,w.title FROM sessions s JOIN workflows w ON w.id=s.workflow_id WHERE s.id=${input.sessionId} AND s.workflow_id=${input.workflowId} FOR NO KEY UPDATE OF s`;
      if (!session) throw new Error('FORBIDDEN');
      const [receipt] = await tx`SELECT request_hash,snapshot_id FROM process_snapshot_commands WHERE workflow_id=${input.workflowId} AND command_key=${input.commandKey}`;
      if (receipt && receipt.request_hash !== requestHash) throw new Error('IDEMPOTENCY_CONFLICT');
      let stored: Stored | undefined;
      if (receipt) [stored] = await tx<Stored[]>`SELECT s.*,o.event_id FROM process_snapshots s JOIN process_source_outbox o ON o.snapshot_id=s.id WHERE s.id=${receipt.snapshot_id}`;
      if (!stored) {
        if (session.transcript_version !== input.expectedTranscriptVersion) throw new Error('STALE_TRANSCRIPT');
        [stored] = await tx<Stored[]>`SELECT s.*,o.event_id FROM process_snapshots s JOIN process_source_outbox o ON o.snapshot_id=s.id WHERE s.session_id=${input.sessionId} AND s.source_revision=${input.expectedTranscriptVersion}`;
        const rows = await tx`SELECT id,ordinal,role,content,status,created_at FROM messages WHERE session_id=${input.sessionId} AND workflow_id=${input.workflowId} ORDER BY ordinal`;
        if (rows.some(r => r.status !== 'completed')) throw new Error('INCOMPLETE_TRANSCRIPT');
        const [previous] = await tx`SELECT max(source_revision)::int AS revision FROM process_snapshots WHERE session_id=${input.sessionId} AND source_revision<${input.expectedTranscriptVersion}`;
        const body = { protocolVersion: 1, workflowId: input.workflowId, sessionId: input.sessionId, sourceId: `canvas:session:${input.sessionId}`, sourceRevision: input.expectedTranscriptVersion, baseSourceRevision: stored?.snapshot.baseSourceRevision ?? previous?.revision ?? null, transcriptVersion: input.expectedTranscriptVersion, title: session.title, coverage: 'complete', messages: rows.map(r => ({ messageId: r.id, ordinal: Number(r.ordinal), role: r.role, text: textContent(r.content), occurredAt: (r.created_at as Date).toISOString() })) };
        const snapshot = canvasProcessSnapshotSchema.parse({ ...body, contentHash: hash(body) });
        if (stored && stored.snapshot.contentHash !== snapshot.contentHash) throw new Error('REVISION_HASH_CONFLICT');
        if (!stored) {
          stored = { id: randomUUID(), event_id: randomUUID(), snapshot };
          await tx`INSERT INTO process_snapshots(id,workflow_id,session_id,source_revision,content_hash,snapshot) VALUES (${stored.id},${input.workflowId},${input.sessionId},${input.expectedTranscriptVersion},${snapshot.contentHash},${tx.json(snapshot)})`;
          await tx`INSERT INTO process_source_outbox(event_id,snapshot_id) VALUES (${stored.event_id},${stored.id})`;
        }
        await tx`INSERT INTO process_snapshot_commands(workflow_id,command_key,request_hash,snapshot_id) VALUES (${input.workflowId},${input.commandKey},${requestHash},${stored.id})`;
      }
      return { eventId: stored.event_id, snapshot: stored.snapshot };
    });
    return this.finish(actor,input.workflowId,input.sessionId,'write',epoch,result);
  }
  /** Resume server-owned immutable work after reload, even when the live transcript advanced. */
  async pendingSnapshot(input:{workflowId:string;sessionId:string;expectedTranscriptVersion:number}) {
    if(!Number.isSafeInteger(input.expectedTranscriptVersion)||input.expectedTranscriptVersion<1)throw new Error('INVALID_COMMAND');
    const actor=await this.proof();let epoch=0;
    const result=await this.sql.begin(async tx=>{
      epoch=await this.authorize(tx,actor,input.workflowId,input.sessionId);
      const [stored]=await tx`SELECT o.event_id,s.snapshot FROM process_snapshots s JOIN process_source_outbox o ON o.snapshot_id=s.id WHERE s.workflow_id=${input.workflowId} AND s.session_id=${input.sessionId} AND s.source_revision<=${input.expectedTranscriptVersion} AND o.state<>'delivered' ORDER BY s.source_revision LIMIT 1`;
      if(!stored)return null;
      const snapshot=canvasProcessSnapshotSchema.parse(stored.snapshot);
      if(snapshot.workflowId!==input.workflowId||snapshot.sessionId!==input.sessionId)throw new Error('FORBIDDEN');
      return {eventId:stored.event_id as string,snapshot};
    });
    return this.finish(actor,input.workflowId,input.sessionId,'write',epoch,result);
  }
  async claim(eventId: string, expected?: {workflowId:string;sessionId:string}) {
    const actor=await this.proof();
    const [metadata]=await this.sql`SELECT o.snapshot_id,s.workflow_id,s.session_id FROM process_source_outbox o JOIN process_snapshots s ON s.id=o.snapshot_id WHERE o.event_id=${eventId}`;
    if(!metadata)throw new Error('FORBIDDEN');
    let epoch=0;
    const result=await this.sql.begin(async tx => {
      epoch=await this.authorize(tx,actor,metadata.workflow_id as string,metadata.session_id as string);
      const [event] = await tx`SELECT o.*,s.workflow_id,s.session_id,s.source_revision,s.snapshot FROM process_source_outbox o JOIN process_snapshots s ON s.id=o.snapshot_id WHERE o.event_id=${eventId} FOR UPDATE OF o`;
      if (!event || event.snapshot_id!==metadata.snapshot_id || event.workflow_id!==metadata.workflow_id || event.session_id!==metadata.session_id || (expected && (event.workflow_id!==expected.workflowId || event.session_id!==expected.sessionId))) throw new Error('FORBIDDEN');
      if (event.state === 'delivered' || (event.state === 'running' && (event.lease_expires_at as Date).getTime() > Date.now())) return null;
      const older = await tx`SELECT 1 FROM process_snapshots s JOIN process_source_outbox o ON o.snapshot_id=s.id WHERE s.session_id=${event.session_id} AND s.source_revision<${event.source_revision} AND o.state<>'delivered' LIMIT 1`;
      if (older.length) return null;
      const token = randomUUID();
      await tx`UPDATE process_source_outbox SET state='running',lease_token=${token},lease_expires_at=clock_timestamp()+interval '30 seconds',attempts=attempts+1 WHERE event_id=${eventId}`;
      return { eventId, leaseToken: token, snapshot: canvasProcessSnapshotSchema.parse(event.snapshot) };
    });
    return this.finish(actor,metadata.workflow_id as string,metadata.session_id as string,'write',epoch,result);
  }
  /** Read an immutable completed delivery only after trusted live authorization. */
  async deliveredSnapshot(eventId: string, expected: {workflowId:string;sessionId:string}) {
    const actor=await this.proof();
    const [matching]=await this.sql`SELECT 1 FROM process_source_outbox o JOIN process_snapshots s ON s.id=o.snapshot_id WHERE o.event_id=${eventId} AND o.state='delivered' AND s.workflow_id=${expected.workflowId} AND s.session_id=${expected.sessionId}`;
    if(!matching)return null;
    let epoch=0;
    const result=await this.sql.begin(async tx => {
      epoch=await this.authorize(tx,actor,expected.workflowId,expected.sessionId);
      const [event] = await tx`SELECT s.workflow_id,s.session_id,s.snapshot FROM process_source_outbox o JOIN process_snapshots s ON s.id=o.snapshot_id WHERE o.event_id=${eventId} AND o.state='delivered' AND s.workflow_id=${expected.workflowId} AND s.session_id=${expected.sessionId} FOR SHARE OF o`;
      if (!event) return null;
      const snapshot=canvasProcessSnapshotSchema.parse(event.snapshot);
      return {eventId,snapshot};
    });
    return this.finish(actor,expected.workflowId,expected.sessionId,'write',epoch,result);
  }
  /** Pages are rebuilt exclusively from persisted immutable evidence. The same
   * event/current authority produces the same attempt on every device/restart. */
  async scanPage(eventId:string,expected:{workflowId:string;sessionId:string},cursor:string|null=null):Promise<CanvasProcessScanPage>{
    const actor=await this.proof();let epoch=0;
    const result=await this.sql.begin(async tx=>{
      epoch=await this.authorize(tx,actor,expected.workflowId,expected.sessionId);
      const [stored]=await tx`SELECT s.snapshot,s.content_hash,s.source_revision FROM process_snapshots s JOIN process_source_outbox o ON o.snapshot_id=s.id WHERE o.event_id=${eventId} AND s.workflow_id=${expected.workflowId} AND s.session_id=${expected.sessionId}`;
      if(!stored)throw new Error('FORBIDDEN');
      const snapshot=canvasProcessSnapshotSchema.parse(stored.snapshot);
      const {contentHash,messages,coverage,...header}=snapshot;
      if(snapshot.workflowId!==expected.workflowId||snapshot.sessionId!==expected.sessionId||snapshot.sourceId!==`canvas:session:${expected.sessionId}`||snapshot.sourceRevision!==stored.source_revision||contentHash!==stored.content_hash||hash({...header,coverage,messages})!==contentHash)throw new Error('FORBIDDEN');
      const authorizationFingerprint=processScanAuthorizationFingerprint(actor,expected.workflowId,snapshot.sourceId,epoch);
      const manifest=canvasProcessScanManifestSchema.parse({...header,contentHash,scanId:processScanAttemptId(eventId,authorizationFingerprint),eventId,scanMode:'full_snapshot',scanScope:'session_transcript',parserVersion:'canvas-process/1',authorizationFingerprint,expectedCount:messages.length,pageSize:PROCESS_SCAN_PAGE_SIZE});
      let offset=0;
      if(cursor!==null){
        if(!/^[a-f0-9]{64}$/.test(cursor))throw new Error('INVALID_CURSOR');
        offset=-1;
        for(let position=PROCESS_SCAN_PAGE_SIZE;position<messages.length;position+=PROCESS_SCAN_PAGE_SIZE){if(scanCursor(manifest,position)===cursor){offset=position;break;}}
        if(offset<0)throw new Error('INVALID_CURSOR');
      }
      const pageMessages=messages.slice(offset,offset+PROCESS_SCAN_PAGE_SIZE),end=offset+pageMessages.length,terminal=end===messages.length;
      return canvasProcessScanPageSchema.parse({...manifest,offset,cursor,nextCursor:terminal?null:scanCursor(manifest,end),coverage:terminal?'complete':'partial',truncated:false,completionMarker:terminal,messages:pageMessages});
    });
    return this.finish(actor,expected.workflowId,expected.sessionId,'write',epoch,result);
  }
  private async settle(eventId: string, token: string, state: 'delivered'|'pending') {
    const actor=await this.proof();
    const [metadata]=await this.sql`SELECT o.snapshot_id,s.workflow_id,s.session_id FROM process_source_outbox o JOIN process_snapshots s ON s.id=o.snapshot_id WHERE o.event_id=${eventId}`;
    if(!metadata)throw new Error('FORBIDDEN');
    let epoch=0;
    await this.sql.begin(async tx => {
      epoch=await this.authorize(tx,actor,metadata.workflow_id as string,metadata.session_id as string);
      const [event] = await tx`SELECT o.snapshot_id,s.workflow_id,s.session_id FROM process_source_outbox o JOIN process_snapshots s ON s.id=o.snapshot_id WHERE o.event_id=${eventId} FOR UPDATE OF o`;
      if (!event || event.snapshot_id!==metadata.snapshot_id || event.workflow_id!==metadata.workflow_id || event.session_id!==metadata.session_id) throw new Error('FORBIDDEN');
      const changed = await tx`UPDATE process_source_outbox SET state=${state},lease_token=NULL,lease_expires_at=NULL WHERE event_id=${eventId} AND state='running' AND lease_token=${token} AND lease_expires_at>clock_timestamp() RETURNING event_id`;
      if (!changed.length) throw new Error('STALE_LEASE');
    });
    await this.finish(actor,metadata.workflow_id as string,metadata.session_id as string,'write',epoch,undefined);
  }
  ack(eventId: string, token: string) { return this.settle(eventId,token,'delivered'); }
  fail(eventId: string, token: string) { return this.settle(eventId,token,'pending'); }
}
