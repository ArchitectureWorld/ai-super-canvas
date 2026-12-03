import type postgres from 'postgres';
import {matchesFamilyAccountIdentity} from './family-account-identity';
import { randomUUID, createHash } from 'node:crypto';
import { canonicalIntegrationJson, projectTransferPrepareRequestSchema, projectTransferSnapshotSchema, type ProjectTransferPrepareRequest, type ProjectTransferSnapshot } from '@ai-super-canvas/core';
export interface SharedProjectIdentity {
    familyRef: string;
    personRef: string;
    personDisplayName: string;
    actorContextRef: string;
}
export interface SharedProjectAccess {
    workflowId: string;
    familyRef: string;
    personRef: string;
    accountId: string;
    role: 'owner' | 'viewer' | 'editor';
    aclVersion: number;
}
export interface SharedProjectTransfer {
    id: string;
    workflowId: string;
    phase: 'reserved' | 'prepared' | 'ready';
    request: ProjectTransferPrepareRequest;
    snapshot: ProjectTransferSnapshot | null;
}
const forbidden = (): never => { throw new Error('FORBIDDEN'); };
const identity = (actor: SharedProjectIdentity) => canonicalIntegrationJson({ familyRef: actor.familyRef, personRef: actor.personRef });
const digest = (input: unknown) => createHash('sha256').update(canonicalIntegrationJson(input)).digest('hex');
/** Family verifies identities and sources. This repository is the Workflow member authority. */
export class SharedProjectRepository {
    constructor(private readonly sql: postgres.Sql, private readonly revalidate: () => Promise<SharedProjectIdentity>, private readonly verifyMember?: (personRef: string) => Promise<{
        familyRef: string;
        personRef: string;
        displayName: string;
    }>) { }
    private async current() { const first = await this.revalidate(), last = await this.revalidate(); if (identity(first) !== identity(last))
        return forbidden(); return last; }
    private async access(tx: postgres.TransactionSql, actor: SharedProjectIdentity, workflowId: string, action: 'read' | 'transfer' | 'manage'): Promise<SharedProjectAccess> {
        await tx `SELECT id FROM workflows WHERE id=${workflowId} FOR SHARE`;
        const [link] = await tx `SELECT l.family_ref,l.person_ref,l.account_id,a.auth_subject AS owner_subject,a.family_ref AS account_family_ref,a.family_person_ref AS account_person_ref,w.acl_version,w.workspace_id FROM family_workflow_links l JOIN workflows w ON w.id=l.workflow_id AND w.created_by_account_id=l.account_id JOIN accounts a ON a.id=l.account_id JOIN workspace_members m ON m.workspace_id=w.workspace_id AND m.account_id=a.id WHERE w.id=${workflowId} AND w.status IN ('active','dormant') AND l.status='active' AND l.family_ref=${actor.familyRef} AND m.role='owner'`;
        if (!link || !matchesFamilyAccountIdentity({authSubject:link.owner_subject as string,familyRef:link.account_family_ref as string|null,personRef:link.account_person_ref as string|null},{familyRef:actor.familyRef,personRef:link.person_ref as string}))
            return forbidden();
        if (link.person_ref === actor.personRef)
            return { workflowId, familyRef: actor.familyRef, personRef: actor.personRef, accountId: link.account_id as string, role: 'owner', aclVersion: link.acl_version as number };
        if (action === 'manage')
            return forbidden();
        const [member] = await tx `SELECT m.account_id,m.role,a.auth_subject,a.family_ref AS account_family_ref,a.family_person_ref AS account_person_ref FROM workflow_project_members m JOIN accounts a ON a.id=m.account_id WHERE m.workflow_id=${workflowId} AND m.family_ref=${actor.familyRef} AND m.person_ref=${actor.personRef} AND m.status='active'`;
        // The owner subject must match the persisted link owner, never the reader.
        if (!member||!matchesFamilyAccountIdentity({authSubject:member.auth_subject as string,familyRef:member.account_family_ref as string|null,personRef:member.account_person_ref as string|null},actor))
            return forbidden();
        if (action === 'transfer' && member.role !== 'editor')
            return forbidden();
        return { workflowId, familyRef: actor.familyRef, personRef: actor.personRef, accountId: member.account_id as string, role: member.role as 'viewer' | 'editor', aclVersion: link.acl_version as number };
    }
    async authorize(workflowId: string, action: 'read' | 'transfer' | 'manage' = 'read') { const actor = await this.current(); return this.sql.begin(async (tx) => { const access = await this.access(tx, actor, workflowId, action); if (identity(await this.revalidate()) !== identity(actor))
        return forbidden(); return access; }); }
    async listTargets():Promise<Array<{id:string;title:string;kind:'shared';role:'owner'|'editor'|'viewer'}>> {
        const actor=await this.current();
        return this.sql.begin(async tx=>{
            const rows=await tx`SELECT w.id,w.title FROM workflows w JOIN family_workflow_links l ON l.workflow_id=w.id WHERE l.family_ref=${actor.familyRef} AND l.status='active' AND w.status IN ('active','dormant') AND (l.person_ref=${actor.personRef} OR EXISTS(SELECT 1 FROM workflow_project_members m WHERE m.workflow_id=w.id AND m.family_ref=${actor.familyRef} AND m.person_ref=${actor.personRef} AND m.status='active')) ORDER BY w.id`;
            const result:Array<{id:string;title:string;kind:'shared';role:'owner'|'editor'|'viewer'}>=[];
            for(const row of rows){const access=await this.access(tx,actor,row.id as string,'read');result.push({id:row.id as string,title:row.title as string,kind:'shared',role:access.role});}
            if(identity(await this.revalidate())!==identity(actor))return forbidden();return result;
        });
    }
    async listMembers(workflowId:string):Promise<Array<{personRef:string;displayName:string;role:'owner'|'editor'|'viewer'}>> {
        const actor=await this.current();return this.sql.begin(async tx=>{
            await this.access(tx,actor,workflowId,'manage');
            const rows=await tx`SELECT l.person_ref,a.display_name,'owner'::text AS role FROM family_workflow_links l JOIN accounts a ON a.id=l.account_id WHERE l.workflow_id=${workflowId} UNION ALL SELECT m.person_ref,a.display_name,m.role FROM workflow_project_members m JOIN accounts a ON a.id=m.account_id WHERE m.workflow_id=${workflowId} AND m.status='active' ORDER BY person_ref`;
            if(identity(await this.revalidate())!==identity(actor))return forbidden();return rows.map(row=>({personRef:row.person_ref as string,displayName:row.display_name as string,role:row.role as 'owner'|'viewer'|'editor'}));
        });
    }
    /** person must come from the current Family directory in the server BFF. */
    async grantMember(workflowId: string, person: {
        familyRef: string;
        personRef: string;
        displayName: string;
    }, role: 'viewer' | 'editor') {
        if (!['viewer', 'editor'].includes(role))
            throw new Error('INVALID_MEMBER');
        const actor = await this.current();
        if (!this.verifyMember || person.familyRef !== actor.familyRef || person.personRef === actor.personRef)
            return forbidden();
        const verified = await this.verifyMember(person.personRef);
        if (verified.familyRef !== actor.familyRef || verified.personRef !== person.personRef)
            return forbidden();
        return this.sql.begin(async (tx) => {
            await tx `SELECT id FROM workflows WHERE id=${workflowId} FOR UPDATE`;
            const owner = await this.access(tx, actor, workflowId, 'manage');
            const subject = canonicalIntegrationJson({ familyRef: person.familyRef, personRef: person.personRef });
            const candidates=await tx`SELECT id,auth_subject,family_ref,family_person_ref FROM accounts WHERE auth_subject=${subject} OR auth_subject=${`family-person:${person.personRef}`}`;
            const [prior]=await tx`SELECT account_id FROM workflow_project_members WHERE workflow_id=${workflowId} AND family_ref=${person.familyRef} AND person_ref=${person.personRef}`;
            const legal=candidates.filter(row=>matchesFamilyAccountIdentity({authSubject:row.auth_subject as string,familyRef:row.family_ref as string|null,personRef:row.family_person_ref as string|null},person));
            const existing=legal.find(row=>row.id===prior?.account_id)??legal.find(row=>row.auth_subject===`family-person:${person.personRef}`)??legal[0];
            if(candidates.length&&!existing)return forbidden();
            const accountId=existing?.id as string??randomUUID();
            if(!existing)await tx`INSERT INTO accounts(id,auth_subject,display_name) VALUES(${accountId},${subject},${verified.displayName}) ON CONFLICT(auth_subject) DO NOTHING`;
            const [account]=await tx`SELECT id,auth_subject,family_ref,family_person_ref FROM accounts WHERE id=${accountId} OR (auth_subject=${subject} AND ${!existing}) ORDER BY id=${accountId} DESC LIMIT 1`;
            if(!account||!matchesFamilyAccountIdentity({authSubject:account.auth_subject as string,familyRef:account.family_ref as string|null,personRef:account.family_person_ref as string|null},person))return forbidden();
            if (identity(await this.revalidate()) !== identity(actor))
                return forbidden();
            const live = await this.verifyMember!(person.personRef);
            if (live.familyRef !== verified.familyRef || live.personRef !== verified.personRef)
                return forbidden();
            await tx `INSERT INTO workflow_project_members(workflow_id,family_ref,person_ref,account_id,role,granted_by_account_id) VALUES(${workflowId},${person.familyRef},${person.personRef},${account!.id},${role},${owner.accountId}) ON CONFLICT(workflow_id,person_ref) DO UPDATE SET role=excluded.role,status='active',updated_at=now() WHERE workflow_project_members.role IS DISTINCT FROM excluded.role OR workflow_project_members.status<>'active'`;
        });
    }
    async revokeMember(workflowId: string, personRef: string) { const actor = await this.current(); return this.sql.begin(async (tx) => { await tx `SELECT id FROM workflows WHERE id=${workflowId} FOR UPDATE`; await this.access(tx, actor, workflowId, 'manage'); if (identity(await this.revalidate()) !== identity(actor))
        return forbidden(); await tx `UPDATE workflow_project_members SET status='revoked',updated_at=now() WHERE workflow_id=${workflowId} AND person_ref=${personRef} AND status='active'`; }); }
    private parseSnapshot(raw: ProjectTransferSnapshot, workflowId: string) {
        const snapshot = projectTransferSnapshotSchema.parse(raw);
        if (snapshot.workflowId !== workflowId)
            return forbidden();
        if (snapshot.snapshotHash !== `sha256:${digest({ transferRef: snapshot.transferRef, workflowId: snapshot.workflowId, messages: snapshot.messages, assets: snapshot.assets })}`)
            throw new Error('INVALID_SOURCE_SNAPSHOT');
        return snapshot;
    }
    private transfer(row: Record<string, unknown>): SharedProjectTransfer {
        const request = projectTransferPrepareRequestSchema.parse(row.request_json);
        if (request.workflowId !== row.workflow_id || digest(request) !== row.payload_hash)
            throw new Error('INVALID_SOURCE_SNAPSHOT');
        const snapshot = row.snapshot_json === null ? null : this.parseSnapshot(row.snapshot_json as ProjectTransferSnapshot, row.workflow_id as string);
        if (snapshot && canonicalIntegrationJson(snapshot.messages.map(message => message.messageRef)) !== canonicalIntegrationJson(request.messageRefs))
            throw new Error('INVALID_SOURCE_SNAPSHOT');
        if (snapshot && (snapshot.transferRef !== row.transfer_ref || snapshot.state !== (row.phase === 'ready' ? 'ready' : 'prepared')))
            throw new Error('INVALID_SOURCE_SNAPSHOT');
        return { id: row.id as string, workflowId: row.workflow_id as string, phase: row.phase as SharedProjectTransfer['phase'], request, snapshot };
    }
    async reserveTransfer(raw: ProjectTransferPrepareRequest): Promise<SharedProjectTransfer> {
        const request = projectTransferPrepareRequestSchema.parse(raw), actor = await this.current();
        return this.sql.begin(async (tx) => {
            await tx `SELECT pg_advisory_xact_lock(hashtextextended(${canonicalIntegrationJson({ familyRef: actor.familyRef, personRef: actor.personRef, commandKey: request.commandKey })},0))`;
            await tx `SELECT id FROM workflows WHERE id=${request.workflowId} FOR UPDATE`;
            const access = await this.access(tx, actor, request.workflowId, 'transfer');
            const hash = digest(request);
            const [existing] = await tx `SELECT * FROM workflow_project_transfers WHERE family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND command_key=${request.commandKey}`;
            if (existing) {
                if (existing.account_id !== access.accountId)
                    return forbidden();
                if (existing.workflow_id !== request.workflowId || existing.payload_hash !== hash)
                    throw new Error('IDEMPOTENCY_CONFLICT');
                if (identity(await this.revalidate()) !== identity(actor))
                    return forbidden();
                return this.transfer(existing);
            }
            if (identity(await this.revalidate()) !== identity(actor))
                return forbidden();
            const [row] = await tx `INSERT INTO workflow_project_transfers(id,workflow_id,family_ref,person_ref,account_id,command_key,payload_hash,request_json) VALUES(${randomUUID()},${request.workflowId},${actor.familyRef},${actor.personRef},${access.accountId},${request.commandKey},${hash},${tx.json(request)}) RETURNING *`;
            return this.transfer(row!);
        });
    }
    private async writeTransfer(id: string, raw: ProjectTransferSnapshot, publish: boolean): Promise<SharedProjectTransfer> {
        const actor = await this.current();
        const snapshot = projectTransferSnapshotSchema.parse(raw);
        return this.sql.begin(async (tx) => {
            await tx `SELECT id FROM workflows WHERE id=${snapshot.workflowId} FOR UPDATE`;
            const access = await this.access(tx, actor, snapshot.workflowId, 'transfer');
            const [row] = await tx `SELECT * FROM workflow_project_transfers WHERE id=${id} AND workflow_id=${snapshot.workflowId} AND family_ref=${actor.familyRef} AND person_ref=${actor.personRef} AND account_id=${access.accountId}`;
            if (!row)
                return forbidden();
            this.parseSnapshot(snapshot, snapshot.workflowId);
            const current = this.transfer(row);
            if (canonicalIntegrationJson(snapshot.messages.map(message => message.messageRef)) !== canonicalIntegrationJson(current.request.messageRefs))
                throw new Error('INVALID_SOURCE_SNAPSHOT');
            if (publish && (snapshot.state !== 'ready' || current.phase === 'reserved'))
                throw new Error('INVALID_SOURCE_SNAPSHOT');
            const stable = (value: ProjectTransferSnapshot) => canonicalIntegrationJson({ ...value, state: 'prepared' });
            if (current.snapshot && stable(current.snapshot) !== stable(snapshot))
                throw new Error('IDEMPOTENCY_CONFLICT');
            if (identity(await this.revalidate()) !== identity(actor))
                return forbidden();
            if (current.phase === 'ready')
                return current;
            const phase = publish ? 'ready' : 'prepared';
            const [updated] = await tx `UPDATE workflow_project_transfers SET phase=${phase},transfer_ref=${snapshot.transferRef},snapshot_json=${tx.json({ ...snapshot, state: publish ? 'ready' : 'prepared' })},updated_at=now() WHERE id=${id} RETURNING *`;
            return this.transfer(updated!);
        });
    }
    recordPrepared(id: string, snapshot: ProjectTransferSnapshot) { return this.writeTransfer(id, snapshot, false); }
    publishTransfer(id: string, snapshot: ProjectTransferSnapshot) { return this.writeTransfer(id, snapshot, true); }
    async listTransfers(workflowId: string): Promise<Array<{
        id: string;
        workflowId: string;
        snapshot: ProjectTransferSnapshot;
    }>> { const actor = await this.current(); return this.sql.begin(async (tx) => { await this.access(tx, actor, workflowId, 'read'); const rows = await tx `SELECT t.*,a.auth_subject AS creator_subject,a.family_ref AS creator_family_ref,a.family_person_ref AS creator_person_ref FROM workflow_project_transfers t JOIN accounts a ON a.id=t.account_id WHERE t.workflow_id=${workflowId} AND t.phase='ready' ORDER BY t.created_at,t.id`; if (identity(await this.revalidate()) !== identity(actor))
        return forbidden(); return rows.map(row => { if (!matchesFamilyAccountIdentity({authSubject:row.creator_subject as string,familyRef:row.creator_family_ref as string|null,personRef:row.creator_person_ref as string|null},{familyRef:row.family_ref as string,personRef:row.person_ref as string}))
        return forbidden(); const transfer = this.transfer(row); if (!transfer.snapshot)
        throw new Error('INVALID_SOURCE_SNAPSHOT'); return { id: transfer.id, workflowId: transfer.workflowId, snapshot: transfer.snapshot }; }); }); }
}
