import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import { assertDisposableTestDatabase } from '../testing/disposable-test-database';

type MigrationJournal = {
  version: string;
  dialect: string;
  entries: Array<{
    idx: number;
    version: string;
    when: number;
    tag: string;
    breakpoints: boolean;
  }>;
};

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required for lazy runtime migration tests');
assertDisposableTestDatabase(databaseUrl);
const rootDatabaseUrl: string = databaseUrl;

const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url));

async function migrationFolderThrough(index: number): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'canvas-family-lazy-migrations-'));
  try {
    const metaFolder = join(folder, 'meta');
    await mkdir(metaFolder);
    const journal = JSON.parse(
      await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
    ) as MigrationJournal;
    const entries = journal.entries.filter(({ idx }) => idx <= index);
    if (entries.length !== index + 1 || entries.at(-1)?.idx !== index) {
      throw new Error(`Expected migration journal through ${index}`);
    }
    await Promise.all(entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`))));
    await writeFile(
      join(metaFolder, '_journal.json'),
      `${JSON.stringify({ ...journal, entries }, null, 2)}\n`,
    );
    return folder;
  } catch (error) {
    await rm(folder, { force: true, recursive: true });
    throw error;
  }
}

async function withTemporaryDatabase(
  suffix: string,
  work: (sql: ReturnType<typeof postgres>, databaseUrl: string) => Promise<void>,
): Promise<void> {
  const databaseName = `canvas_s1_lazy_${suffix}_${randomUUID().replaceAll('-', '')}`;
  if (!/^canvas_s1_lazy_[a-z]+_[0-9a-f]{32}$/.test(databaseName)) {
    throw new Error('Unsafe lazy runtime database name');
  }
  const admin = postgres(rootDatabaseUrl, { max: 1 });
  const url = new URL(rootDatabaseUrl);
  url.pathname = `/${databaseName}`;
  let sql: ReturnType<typeof postgres> | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
    sql = postgres(url.toString(), { max: 2 });
    await work(sql, url.toString());
  } finally {
    await sql?.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.end();
  }
}

type FamilyRuntimeFixture = {
  accountId: string;
  agentId: string;
  bindingId: string;
  workflowId: string;
  sessionId: string;
  configRevisionId: string;
  triggerMessageId: string;
};

async function seedFamilyRuntimeFixture(
  sql: ReturnType<typeof postgres>,
): Promise<FamilyRuntimeFixture> {
  const accountId = randomUUID();
  const agentId = randomUUID();
  const bindingId = randomUUID();
  const workspaceId = randomUUID();
  const workflowId = randomUUID();
  const sessionId = randomUUID();
  const configRevisionId = randomUUID();
  const triggerMessageId = randomUUID();

  await sql`
    INSERT INTO accounts(id, auth_subject, display_name)
    VALUES(${accountId}, ${`local:lazy-matrix:${accountId}`}, 'Lazy matrix')
  `;
  await sql`
    INSERT INTO agents(id, owner_account_id, authority, name, status)
    VALUES(${agentId}, NULL, 'family', 'Matrix Family Agent', 'active')
  `;
  await sql`
    INSERT INTO agent_bindings(
      id, agent_id, runtime_kind, external_agent_ref, isolation_key,
      status, is_primary
    ) VALUES(
      ${bindingId}, ${agentId}, 'family-federation', 'agent:matrix',
      'family-agent:agent:matrix', 'ready', true
    )
  `;
  await sql`
    INSERT INTO agent_access_grants(
      id, agent_id, account_id, role, granted_by_account_id, source,
      family_service_ref, family_assignment_version,
      family_context_version, validated_at
    ) VALUES(
      ${randomUUID()}, ${agentId}, ${accountId}, 'use', NULL, 'family',
      'service:canvas', 3, 5, now()
    )
  `;
  await sql`
    INSERT INTO workspaces(id, owner_account_id, name)
    VALUES(${workspaceId}, ${accountId}, 'Matrix Workspace')
  `;
  await sql`
    INSERT INTO workspace_members(workspace_id, account_id, role)
    VALUES(${workspaceId}, ${accountId}, 'owner')
  `;
  await sql`
    INSERT INTO workflows(id, workspace_id, title, status, created_by_account_id)
    VALUES(${workflowId}, ${workspaceId}, 'Matrix Workflow', 'active', ${accountId})
  `;
  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO sessions(
        id, workflow_id, agent_binding_id, status, created_by_account_id
      ) VALUES(${sessionId}, ${workflowId}, ${bindingId}, 'active', ${accountId})
    `;
    await tx`
      INSERT INTO session_nodes(
        id, workflow_id, session_id, title, node_kind, growth_state
      ) VALUES(
        ${randomUUID()}, ${workflowId}, ${sessionId}, 'Matrix Session',
        'mainline', 'active'
      )
    `;
  });
  await sql`
    INSERT INTO family_runtime_sessions(
      session_id, account_id, agent_binding_id, family_ref,
      family_person_ref, family_agent_ref, local_session_ref, state
    ) VALUES(
      ${sessionId}, ${accountId}, ${bindingId}, 'family:matrix',
      'person:matrix', 'agent:matrix', 'local-session:matrix', 'unbound'
    )
  `;
  await sql`
    INSERT INTO session_config_revisions(
      id, session_id, version, created_by_account_id
    ) VALUES(${configRevisionId}, ${sessionId}, 1, ${accountId})
  `;
  await sql`
    INSERT INTO messages(
      id, workflow_id, session_id, ordinal, role, actor_account_id,
      content, status
    ) VALUES(
      ${triggerMessageId}, ${workflowId}, ${sessionId}, 0, 'user', ${accountId},
      ${JSON.stringify('matrix prompt')}::jsonb, 'completed'
    )
  `;

  return {
    accountId,
    agentId,
    bindingId,
    workflowId,
    sessionId,
    configRevisionId,
    triggerMessageId,
  };
}

async function insertRun(
  sql: ReturnType<typeof postgres>,
  fixture: FamilyRuntimeFixture,
  status: 'failed' | 'result_unavailable' | 'succeeded' = 'failed',
  runtimeKind = 'family-federation',
): Promise<string> {
  return sql.begin((tx) => insertRunInTransaction(tx, fixture, status, runtimeKind));
}

async function insertRunInTransaction(
  tx: postgres.TransactionSql,
  fixture: FamilyRuntimeFixture,
  status: 'failed' | 'result_unavailable' | 'succeeded' = 'failed',
  runtimeKind = 'family-federation',
): Promise<string> {
  const runId = randomUUID();
  const messageId = randomUUID();
  const [ordinal] = await tx<{ value: number }[]>`
    SELECT (coalesce(max(ordinal), -1) + 1)::integer AS value
    FROM messages WHERE session_id = ${fixture.sessionId}
  `;
  await tx`
    INSERT INTO messages(
      id, workflow_id, session_id, ordinal, role, actor_account_id,
      content, status
    ) VALUES(
      ${messageId}, ${fixture.workflowId}, ${fixture.sessionId}, ${ordinal?.value ?? 1},
      'user', ${fixture.accountId}, ${JSON.stringify(`matrix prompt ${runId}`)}::jsonb,
      'completed'
    )
  `;
  await tx`
    INSERT INTO runs(
      id, session_id, agent_binding_id, config_revision_id,
      trigger_message_id, idempotency_key, status,
      runtime_binding_snapshot, model_snapshot, tool_policy_snapshot,
      context_policy_snapshot
    ) VALUES(
      ${runId}, ${fixture.sessionId}, ${fixture.bindingId},
      ${fixture.configRevisionId}, ${messageId}, ${`run:${runId}`},
      ${status}, ${JSON.stringify({
        canvasAgentBindingId: fixture.bindingId,
        agentId: fixture.agentId,
        runtimeKind,
        isolationKey: 'family-agent:agent:matrix',
      })}::jsonb,
      '{}'::jsonb, '{}'::jsonb, '{}'::jsonb
    )
  `;
  return runId;
}

type InvocationRow = {
  runId: string;
  invocationRef: string;
  correlationRef: string;
  requestSha256: string;
  serviceRef: string;
  product: string;
  familyRef: string;
  familyPersonRef: string;
  familyAgentRef: string;
  localSessionRef: string;
  timeoutMs: number;
  requestedAt: string | null;
  uncertainUntil: string | null;
  state: 'prepared' | 'dispatching' | 'succeeded' | 'failed' | 'result_unavailable';
  requestedExternalSessionRef: string | null;
  resultExternalSessionRef: string | null;
  safeErrorCode: string | null;
  completedAt: string | null;
};

function validInvocationRow(runId: string): InvocationRow {
  return {
    runId,
    invocationRef: `invocation:${runId}`,
    correlationRef: `correlation:${runId}`,
    requestSha256: 'a'.repeat(64),
    serviceRef: 'service:canvas',
    product: 'canvas',
    familyRef: 'family:matrix',
    familyPersonRef: 'person:matrix',
    familyAgentRef: 'agent:matrix',
    localSessionRef: 'local-session:matrix',
    timeoutMs: 30_000,
    requestedAt: null,
    uncertainUntil: null,
    state: 'prepared',
    requestedExternalSessionRef: null,
    resultExternalSessionRef: null,
    safeErrorCode: null,
    completedAt: null,
  };
}

type InsertInvocationOptions = {
  commandType?: string;
  payloadTransform?: (payload: Record<string, unknown>) => Record<string, unknown>;
  payloadCanonicalTransform?: (canonical: string) => string;
  resultTransform?: (result: Record<string, unknown>) => Record<string, unknown>;
  withDecoyStartRunReceipt?: boolean;
};

async function insertInvocationInTransaction(
  tx: postgres.TransactionSql,
  fixture: FamilyRuntimeFixture,
  row: InvocationRow,
  options: InsertInvocationOptions = {},
): Promise<string> {
  const [authority] = await tx<{
      messageId: string;
      content: unknown;
      contentText: string;
      idempotencyKey: string;
      status: string;
      binding: Record<string, unknown>;
      model: unknown;
      toolPolicy: unknown;
      context: unknown;
    }[]>`
      SELECT run.trigger_message_id AS "messageId", message.content,
        message.content::text AS "contentText",
        run.idempotency_key AS "idempotencyKey", run.status::text AS status,
        run.runtime_binding_snapshot AS binding, run.model_snapshot AS model,
        run.tool_policy_snapshot AS "toolPolicy",
        run.context_policy_snapshot AS context
      FROM runs run JOIN messages message ON message.id = run.trigger_message_id
      WHERE run.id = ${row.runId}
    `;
    if (!authority) throw new Error('Invocation authority fixture is missing');
    const receiptId = randomUUID();
    const promptSha256 = createHash('sha256')
      .update(authority.contentText, 'utf8').digest('hex');
    const payload = options.payloadTransform?.({
      idempotencyKey: authority.idempotencyKey,
      promptSha256,
      sessionId: fixture.sessionId,
    }) ?? {
      idempotencyKey: authority.idempotencyKey,
      promptSha256,
      sessionId: fixture.sessionId,
    };
    const payloadCanonical = options.payloadCanonicalTransform?.(JSON.stringify(payload))
      ?? JSON.stringify(payload);
    const result = options.resultTransform?.({
      familyRunResultVersion: 1,
      commandReceiptId: receiptId,
      workflowId: fixture.workflowId,
      sessionId: fixture.sessionId,
      runId: row.runId,
      messageId: authority.messageId,
    }) ?? {
      familyRunResultVersion: 1,
      commandReceiptId: receiptId,
      workflowId: fixture.workflowId,
      sessionId: fixture.sessionId,
      runId: row.runId,
      messageId: authority.messageId,
    };
    await tx`
      INSERT INTO command_receipts(
        id, workflow_id, account_id, command_key, command_type,
        payload_hash, payload_canonical, result_type, result_id, result_payload
      ) VALUES(
        ${receiptId}, ${fixture.workflowId}, ${fixture.accountId}, ${randomUUID()},
        ${options.commandType ?? 'start-run'},
        ${`sha256:${createHash('sha256').update(payloadCanonical).digest('hex')}`},
        ${payloadCanonical}, 'run', ${row.runId}, ${JSON.stringify(result)}::jsonb
      )
    `;
    if (options.withDecoyStartRunReceipt) {
      await tx`
        INSERT INTO command_receipts(
          id, workflow_id, account_id, command_key, command_type,
          payload_hash, payload_canonical, result_type, result_id, result_payload
        ) VALUES(
          ${randomUUID()}, ${fixture.workflowId}, ${fixture.accountId}, ${randomUUID()},
          'start-run',
          ${`sha256:${createHash('sha256').update(payloadCanonical).digest('hex')}`},
          ${payloadCanonical}, 'run', ${row.runId}, ${JSON.stringify(result)}::jsonb
        )
      `;
    }
    await tx`
      INSERT INTO family_runtime_invocations(
      run_id, session_id, invocation_ref, correlation_ref, request_sha256,
      service_ref, product, family_ref, family_person_ref, family_agent_ref,
      local_session_ref, timeout_ms, requested_at, uncertain_until, state,
      requested_external_session_ref, result_external_session_ref,
      safe_error_code, completed_at, command_receipt_id, prompt_message_id,
      prompt_sha256
    ) VALUES(
      ${row.runId}, ${fixture.sessionId}, ${row.invocationRef},
      ${row.correlationRef}, ${row.requestSha256}, ${row.serviceRef},
      ${row.product}, ${row.familyRef}, ${row.familyPersonRef},
      ${row.familyAgentRef}, ${row.localSessionRef}, ${row.timeoutMs},
      ${row.requestedAt}, ${row.uncertainUntil}, ${row.state},
      ${row.requestedExternalSessionRef}, ${row.resultExternalSessionRef},
      ${row.safeErrorCode}, ${row.completedAt}, ${receiptId}, ${authority.messageId},
      ${promptSha256}
    )
    `;
  return receiptId;
}

async function insertAuthorizedRun(
  sql: ReturnType<typeof postgres>,
  fixture: FamilyRuntimeFixture,
  status: 'failed' | 'result_unavailable' | 'succeeded' = 'failed',
  rowPatch: Partial<InvocationRow> = {},
  options: InsertInvocationOptions = {},
): Promise<{ receiptId: string; runId: string }> {
  return sql.begin((tx) => insertAuthorizedRunInTransaction(
    tx,
    fixture,
    status,
    rowPatch,
    options,
  ));
}

async function insertAuthorizedRunInTransaction(
  tx: postgres.TransactionSql,
  fixture: FamilyRuntimeFixture,
  status: 'failed' | 'result_unavailable' | 'succeeded' = 'failed',
  rowPatch: Partial<InvocationRow> = {},
  options: InsertInvocationOptions = {},
): Promise<{ receiptId: string; runId: string }> {
  const runId = await insertRunInTransaction(tx, fixture, status);
  const receiptId = await insertInvocationInTransaction(
    tx,
    fixture,
    { ...validInvocationRow(runId), ...rowPatch, runId },
    options,
  );
  return { receiptId, runId };
}

describe('Family Agent lazy runtime migration', () => {
  it('upgrades 0012 once, preserves enum dependents, and accepts one unbound Session', async () => {
    const legacyFolder = await migrationFolderThrough(12);
    try {
      await withTemporaryDatabase('upgrade', async (sql) => {
        await migrate(drizzle(sql), { migrationsFolder: legacyFolder });
        const accountId = randomUUID();
        const legacyAgentId = randomUUID();
        const legacyBindingId = randomUUID();
        const modelId = randomUUID();
        await sql`
          INSERT INTO accounts(id, auth_subject, display_name)
          VALUES(${accountId}, 'local:lazy-upgrade', 'Lazy upgrade')
        `;
        await sql`
          INSERT INTO agents(id, owner_account_id, name, status)
          VALUES(${legacyAgentId}, ${accountId}, 'Legacy Agent', 'active')
        `;
        await sql`
          INSERT INTO agent_bindings(
            id, agent_id, runtime_kind, isolation_key, status, is_primary
          ) VALUES(
            ${legacyBindingId}, ${legacyAgentId}, 'fake', 'lazy-upgrade', 'ready', true
          )
        `;
        await sql`
          INSERT INTO model_catalog_entries(
            id, runtime_kind, provider_key, model_key, display_name,
            availability, discovery_source, observed_at
          ) VALUES(
            ${modelId}, 'fake', 'fake', 'deterministic-v1', 'Deterministic',
            'available', 'lazy-upgrade', now()
          )
        `;

        await migrate(drizzle(sql), { migrationsFolder });
        await migrate(drizzle(sql), { migrationsFolder });

        const enumValues = await sql<{ enumlabel: string }[]>`
          SELECT enumlabel FROM pg_enum
          JOIN pg_type ON pg_type.oid = pg_enum.enumtypid
          WHERE pg_type.typname = 'runtime_kind'
          ORDER BY enumsortorder
        `;
        expect(enumValues.map(({ enumlabel }) => enumlabel)).toEqual([
          'fake', 'hermes-acp', 'letta', 'langgraph', 'canvas-native',
          'family-federation',
        ]);
        expect(await sql`
          SELECT runtime_kind::text FROM agent_bindings WHERE id = ${legacyBindingId}
        `).toEqual([{ runtime_kind: 'fake' }]);
        expect(await sql`
          SELECT runtime_kind::text FROM model_catalog_entries WHERE id = ${modelId}
        `).toEqual([{ runtime_kind: 'fake' }]);
        const indexes = await sql<{ indexname: string }[]>`
          SELECT indexname FROM pg_indexes
          WHERE indexname IN (
            'model_catalog_entries_runtime_provider_model_unique',
            'agent_bindings_external_unique',
            'agent_bindings_isolation_unique'
          ) ORDER BY indexname
        `;
        expect(indexes.map(({ indexname }) => indexname)).toEqual([
          'agent_bindings_external_unique',
          'agent_bindings_isolation_unique',
          'model_catalog_entries_runtime_provider_model_unique',
        ]);

        const familyAgentId = randomUUID();
        const familyBindingId = randomUUID();
        await sql`
          INSERT INTO agents(id, owner_account_id, authority, name, status)
          VALUES(${familyAgentId}, NULL, 'family', 'Family Agent', 'active')
        `;
        await expect(sql`
          INSERT INTO agents(id, owner_account_id, authority, name, status)
          VALUES(${randomUUID()}, ${accountId}, 'family', 'Invalid owner', 'active')
        `).rejects.toMatchObject({ code: '23514' });
        await sql`
          INSERT INTO agent_bindings(
            id, agent_id, runtime_kind, external_agent_ref, isolation_key,
            status, is_primary
          ) VALUES(
            ${familyBindingId}, ${familyAgentId}, 'family-federation',
            'agent:hermes-zzh', 'family-agent:agent:hermes-zzh', 'ready', true
          )
        `;
        await expect(sql`
          INSERT INTO agent_bindings(
            id, agent_id, runtime_kind, external_agent_ref, isolation_key,
            endpoint_ref, status
          ) VALUES(
            ${randomUUID()}, ${familyAgentId}, 'family-federation',
            'agent:hermes-nsy', 'family-agent:agent:hermes-nsy', 'tcp://forbidden',
            'ready'
          )
        `).rejects.toMatchObject({ code: '23514' });
        await sql`
          INSERT INTO agent_access_grants(
            id, agent_id, account_id, role, granted_by_account_id, source,
            family_service_ref, family_assignment_version,
            family_context_version, validated_at
          ) VALUES(
            ${randomUUID()}, ${familyAgentId}, ${accountId}, 'use', NULL, 'family',
            'service:canvas', 3, 5, now()
          )
        `;

        const workspaceId = randomUUID();
        const workflowId = randomUUID();
        const sessionId = randomUUID();
        await sql`
          INSERT INTO workspaces(id, owner_account_id, name)
          VALUES(${workspaceId}, ${accountId}, 'Family Canvas')
        `;
        await sql`
          INSERT INTO workspace_members(workspace_id, account_id, role)
          VALUES(${workspaceId}, ${accountId}, 'owner')
        `;
        await sql`
          INSERT INTO workflows(id, workspace_id, title, status, created_by_account_id)
          VALUES(${workflowId}, ${workspaceId}, 'Family Workflow', 'active', ${accountId})
        `;
        await sql`
          INSERT INTO family_canvas_spaces(account_id, workspace_id, workflow_id)
          VALUES(${accountId}, ${workspaceId}, ${workflowId})
        `;
        await sql.begin(async (tx) => {
          await tx`
            INSERT INTO sessions(
              id, workflow_id, agent_binding_id, status, created_by_account_id
            ) VALUES(${sessionId}, ${workflowId}, ${familyBindingId}, 'active', ${accountId})
          `;
          await tx`
            INSERT INTO session_nodes(
              id, workflow_id, session_id, title, node_kind, growth_state
            ) VALUES(
              ${randomUUID()}, ${workflowId}, ${sessionId}, 'Family Session',
              'mainline', 'active'
            )
          `;
          await tx`
            INSERT INTO family_runtime_sessions(
              session_id, account_id, agent_binding_id, family_ref,
              family_person_ref, family_agent_ref, local_session_ref, state
            ) VALUES(
              ${sessionId}, ${accountId}, ${familyBindingId}, 'family:lazy',
              'person:lazy', 'agent:hermes-zzh', ${`local-session:${sessionId}`}, 'unbound'
            )
          `;
        });
        expect(await sql`
          SELECT external_session_ref FROM family_runtime_sessions
          WHERE session_id = ${sessionId}
        `).toEqual([{ external_session_ref: null }]);
        expect(await sql`
          SELECT count(*)::integer AS count FROM session_runtime_refs
          WHERE session_id = ${sessionId}
        `).toEqual([{ count: 0 }]);
      });
    } finally {
      await rm(legacyFolder, { force: true, recursive: true });
    }
  }, 30_000);

  it('scrubs one valid legacy Family prompt receipt and leaves non-Family bytes unchanged', async () => {
    const legacyFolder = await migrationFolderThrough(13);
    try {
      await withTemporaryDatabase('privacy', async (sql) => {
        await migrate(drizzle(sql), { migrationsFolder: legacyFolder });
        const fixture = await seedFamilyRuntimeFixture(sql);
        const runId = await insertRun(sql, fixture);
        const legacyPrompt = '"\\\r\n\u0001🚀é e\u0301';
        await sql`
          UPDATE messages SET content = ${JSON.stringify(legacyPrompt)}::jsonb
          WHERE id = (SELECT trigger_message_id FROM runs WHERE id = ${runId})
        `;
        const [run] = await sql<{
          messageId: string; content: string; idempotencyKey: string;
          binding: unknown; model: unknown; toolPolicy: unknown; context: unknown;
        }[]>`
          SELECT run.trigger_message_id AS "messageId", message.content,
            run.idempotency_key AS "idempotencyKey",
            run.runtime_binding_snapshot AS binding, run.model_snapshot AS model,
            run.tool_policy_snapshot AS "toolPolicy",
            run.context_policy_snapshot AS context
          FROM runs run JOIN messages message ON message.id = run.trigger_message_id
          WHERE run.id = ${runId}
        `;
        if (!run) throw new Error('Legacy privacy Run fixture missing');
        const receiptId = randomUUID();
        const legacyCanonical = JSON.stringify({
          content: run.content,
          idempotencyKey: run.idempotencyKey,
          sessionId: fixture.sessionId,
        });
        await sql`
          INSERT INTO command_receipts(
            id, workflow_id, account_id, command_key, command_type,
            payload_hash, payload_canonical, result_type, result_id, result_payload
          ) VALUES(
            ${receiptId}, ${fixture.workflowId}, ${fixture.accountId}, ${randomUUID()},
            'start-run', ${`sha256:${createHash('sha256').update(legacyCanonical).digest('hex')}`},
            ${legacyCanonical}, 'run', ${runId}, ${JSON.stringify({
              commandReceiptId: receiptId,
              phase: 'canvas_prepared', workflowId: fixture.workflowId,
              sessionId: fixture.sessionId, runId, status: 'queued',
              prompt: { canvasMessageId: run.messageId, role: 'user', content: run.content },
              runtime: {
                binding: run.binding, externalSessionRef: null,
                expectedHistoryDigest: null, model: run.model,
                toolPolicy: run.toolPolicy, context: run.context,
              },
              family: {
                serviceRef: 'service:canvas', product: 'canvas',
                familyRef: 'family:matrix', personRef: 'person:matrix',
                agentRef: 'agent:matrix', localSessionRef: 'local-session:matrix',
              },
            })}::jsonb
          )
        `;
        const invocation = validInvocationRow(runId);
        await sql`
          INSERT INTO family_runtime_invocations(
            run_id, session_id, invocation_ref, correlation_ref, request_sha256,
            service_ref, product, family_ref, family_person_ref, family_agent_ref,
            local_session_ref, timeout_ms, state
          ) VALUES(
            ${runId}, ${fixture.sessionId}, ${invocation.invocationRef},
            ${invocation.correlationRef}, ${invocation.requestSha256},
            ${invocation.serviceRef}, 'canvas', ${invocation.familyRef},
            ${invocation.familyPersonRef}, ${invocation.familyAgentRef},
            ${invocation.localSessionRef}, ${invocation.timeoutMs}, 'prepared'
          )
        `;
        const nonFamilyId = randomUUID();
        const nonFamilyCanonical = '{"content":"non-family unchanged"}';
        const nonFamilyResult = { prompt: { content: 'non-family unchanged' } };
        await sql`
          INSERT INTO command_receipts(
            id, workflow_id, account_id, command_key, command_type,
            payload_hash, payload_canonical, result_payload
          ) VALUES(
            ${nonFamilyId}, ${fixture.workflowId}, ${fixture.accountId}, ${randomUUID()},
            'create-root-session', 'sha256:non-family', ${nonFamilyCanonical},
            ${JSON.stringify(nonFamilyResult)}::jsonb
          )
        `;

        await migrate(drizzle(sql), { migrationsFolder });

        const promptSha256 = createHash('sha256')
          .update(JSON.stringify(run.content), 'utf8').digest('hex');
        const [scrubbed] = await sql<{
          payload: string; result: unknown; promptSha256: string;
          commandReceiptId: string; promptMessageId: string;
        }[]>`
          SELECT receipt.payload_canonical AS payload, receipt.result_payload AS result,
            invocation.prompt_sha256 AS "promptSha256",
            invocation.command_receipt_id AS "commandReceiptId",
            invocation.prompt_message_id AS "promptMessageId"
          FROM family_runtime_invocations invocation
          JOIN command_receipts receipt ON receipt.id = invocation.command_receipt_id
          WHERE invocation.run_id = ${runId}
        `;
        expect(scrubbed).toMatchObject({
          promptSha256,
          commandReceiptId: receiptId,
          promptMessageId: run.messageId,
        });
        expect(scrubbed?.result).toEqual({
          familyRunResultVersion: 1,
          commandReceiptId: receiptId,
          workflowId: fixture.workflowId,
          sessionId: fixture.sessionId,
          runId,
          messageId: run.messageId,
        });
        expect(scrubbed?.payload).not.toContain(run.content);
        expect(scrubbed?.result).not.toHaveProperty('prompt');
        expect(await sql`
          SELECT payload_canonical, result_payload FROM command_receipts
          WHERE id = ${nonFamilyId}
        `).toEqual([{ payload_canonical: nonFamilyCanonical, result_payload: nonFamilyResult }]);
      });
    } finally {
      await rm(legacyFolder, { force: true, recursive: true });
    }
  }, 30_000);

  it('scrubs one terminal result-unavailable legacy snapshot without trusting current state', async () => {
    const legacyFolder = await migrationFolderThrough(13);
    try {
      await withTemporaryDatabase('terminallegacy', async (sql) => {
        await migrate(drizzle(sql), { migrationsFolder: legacyFolder });
        const fixture = await seedFamilyRuntimeFixture(sql);
        const externalSessionRef = 'external-session:legacy-result-unavailable';
        let runId = '';
        let receiptId = '';
        let messageId = '';
        await sql.begin(async (tx) => {
          runId = await insertRunInTransaction(tx, fixture, 'result_unavailable');
          const [run] = await tx<{
            messageId: string; content: string; idempotencyKey: string;
            binding: unknown; model: unknown; toolPolicy: unknown; context: unknown;
          }[]>`
            SELECT run.trigger_message_id AS "messageId", message.content,
              run.idempotency_key AS "idempotencyKey",
              run.runtime_binding_snapshot AS binding, run.model_snapshot AS model,
              run.tool_policy_snapshot AS "toolPolicy",
              run.context_policy_snapshot AS context
            FROM runs run JOIN messages message ON message.id = run.trigger_message_id
            WHERE run.id = ${runId}
          `;
          if (!run) throw new Error('Terminal legacy Run fixture missing');
          messageId = run.messageId;
          receiptId = randomUUID();
          const canonical = JSON.stringify({
            content: run.content,
            idempotencyKey: run.idempotencyKey,
            sessionId: fixture.sessionId,
          });
          const invocation = validInvocationRow(runId);
          await tx`
            INSERT INTO command_receipts(
              id, workflow_id, account_id, command_key, command_type,
              payload_hash, payload_canonical, orchestration_phase,
              external_resource_kind, external_resource_ref,
              result_type, result_id, result_payload, completed_at
            ) VALUES(
              ${receiptId}, ${fixture.workflowId}, ${fixture.accountId}, ${randomUUID()},
              'start-run',
              ${`sha256:${createHash('sha256').update(canonical).digest('hex')}`},
              ${canonical}, 'attached', 'run', ${invocation.invocationRef},
              'run', ${runId}, ${JSON.stringify({
                commandReceiptId: receiptId, phase: 'canvas_prepared',
                workflowId: fixture.workflowId, sessionId: fixture.sessionId,
                runId, status: 'queued',
                prompt: { canvasMessageId: run.messageId, role: 'user', content: run.content },
                runtime: {
                  binding: run.binding, externalSessionRef: null,
                  expectedHistoryDigest: null, model: run.model,
                  toolPolicy: run.toolPolicy, context: run.context,
                },
                family: {
                  serviceRef: invocation.serviceRef, product: 'canvas',
                  familyRef: invocation.familyRef, personRef: invocation.familyPersonRef,
                  agentRef: invocation.familyAgentRef,
                  localSessionRef: invocation.localSessionRef,
                },
              })}::jsonb, '2026-08-29T01:00:02.000Z'
            )
          `;
          await tx`
            INSERT INTO family_runtime_invocations(
              run_id, session_id, invocation_ref, correlation_ref, request_sha256,
              service_ref, product, family_ref, family_person_ref, family_agent_ref,
              local_session_ref, timeout_ms, requested_at, uncertain_until, state,
              result_external_session_ref, completed_at
            ) VALUES(
              ${runId}, ${fixture.sessionId}, ${invocation.invocationRef},
              ${invocation.correlationRef}, ${invocation.requestSha256},
              ${invocation.serviceRef}, 'canvas', ${invocation.familyRef},
              ${invocation.familyPersonRef}, ${invocation.familyAgentRef},
              ${invocation.localSessionRef}, ${invocation.timeoutMs},
              '2026-08-29T01:00:00.000Z', '2026-08-29T01:01:05.000Z',
              'result_unavailable', ${externalSessionRef}, '2026-08-29T01:00:02.000Z'
            )
          `;
          const runtimeRefId = randomUUID();
          await tx`
            INSERT INTO session_runtime_refs(
              id, session_id, agent_binding_id, external_session_ref,
              runtime_version, is_primary, status, metadata
            ) VALUES(
              ${runtimeRefId}, ${fixture.sessionId}, ${fixture.bindingId},
              ${externalSessionRef}, 'family-federation-v1', true, 'active',
              '{"historyAuthority":"external","localHistoryDigest":null}'::jsonb
            )
          `;
          await tx`
            UPDATE family_runtime_sessions SET state = 'bound',
              external_session_ref = ${externalSessionRef}
            WHERE session_id = ${fixture.sessionId}
          `;
          await tx`
            UPDATE runs SET runtime_session_ref_id = ${runtimeRefId},
              runtime_session_external_ref = ${externalSessionRef}
            WHERE id = ${runId}
          `;
          await tx`
            INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
            VALUES(
              ${randomUUID()}, ${fixture.sessionId}, ${runId},
              'family_result_unavailable'
            )
          `;
        });

        await migrate(drizzle(sql), { migrationsFolder });
        expect(await sql`
          SELECT run.status::text AS status, invocation.state::text AS invocation_state,
            receipt.result_payload
          FROM runs run
          JOIN family_runtime_invocations invocation ON invocation.run_id = run.id
          JOIN command_receipts receipt ON receipt.id = invocation.command_receipt_id
          WHERE run.id = ${runId}
        `).toEqual([{
          status: 'result_unavailable',
          invocation_state: 'result_unavailable',
          result_payload: {
            familyRunResultVersion: 1,
            commandReceiptId: receiptId,
            workflowId: fixture.workflowId,
            sessionId: fixture.sessionId,
            runId,
            messageId,
          },
        }]);
      });
    } finally {
      await rm(legacyFolder, { force: true, recursive: true });
    }
  }, 30_000);

  it.each([
    'mismatch',
    'missing',
    'duplicate',
    'object',
    'array',
    'json-null',
    'wrong-hash',
    'nested-extra',
    'nested-type',
    'scope',
    'phase',
    'status',
  ] as const)(
    'rolls back 0014 completely for a %s legacy prompt authority chain',
    async (variant) => {
    const legacyFolder = await migrationFolderThrough(13);
    try {
      const suffix = {
        mismatch: 'pmis',
        missing: 'pmiss',
        duplicate: 'pdup',
        object: 'pobj',
        array: 'parr',
        'json-null': 'pnull',
        'wrong-hash': 'phash',
        'nested-extra': 'pextra',
        'nested-type': 'ptype',
        scope: 'pscope',
        phase: 'pphase',
        status: 'pstatus',
      }[variant];
      await withTemporaryDatabase(suffix, async (sql) => {
        await migrate(drizzle(sql), { migrationsFolder: legacyFolder });
        const fixture = await seedFamilyRuntimeFixture(sql);
        const runId = await insertRun(sql, fixture);
        if (variant === 'object' || variant === 'array' || variant === 'json-null') {
          const content = variant === 'object'
            ? { hidden: 'legacy object' }
            : variant === 'array' ? ['legacy array'] : null;
          await sql`
            UPDATE messages SET content = ${JSON.stringify(content)}::jsonb
            WHERE id = (SELECT trigger_message_id FROM runs WHERE id = ${runId})
          `;
        }
        const [run] = await sql<{
          messageId: string; content: unknown; idempotencyKey: string;
          binding: unknown; model: unknown; toolPolicy: unknown; context: unknown;
        }[]>`
          SELECT run.trigger_message_id AS "messageId", message.content,
            run.idempotency_key AS "idempotencyKey",
            run.runtime_binding_snapshot AS binding, run.model_snapshot AS model,
            run.tool_policy_snapshot AS "toolPolicy",
            run.context_policy_snapshot AS context
          FROM runs run JOIN messages message ON message.id = run.trigger_message_id
          WHERE run.id = ${runId}
        `;
        if (!run) throw new Error('Invalid legacy fixture missing');
        const receiptId = randomUUID();
        const badCanonical = JSON.stringify({
          content: variant === 'mismatch' ? `${String(run.content)}-mismatch` : run.content,
          idempotencyKey: run.idempotencyKey,
          sessionId: fixture.sessionId,
        });
        const legacyResult = {
          commandReceiptId: receiptId,
          phase: variant === 'phase' ? 'runtime_dispatched' : 'canvas_prepared',
          workflowId: fixture.workflowId,
          sessionId: fixture.sessionId,
          runId,
          status: variant === 'status' ? 'failed' : 'queued',
          prompt: {
            canvasMessageId: run.messageId,
            role: 'user',
            content: run.content,
            ...(variant === 'nested-extra' ? { hidden: 'legacy nested extra' } : {}),
          },
          runtime: variant === 'nested-type' ? 'invalid-runtime' : {
            binding: run.binding, externalSessionRef: null,
            expectedHistoryDigest: null, model: run.model,
            toolPolicy: run.toolPolicy, context: run.context,
          },
          family: variant === 'scope' ? {
            serviceRef: 'service:canvas', product: 'canvas',
            familyRef: 'family:wrong', personRef: 'person:matrix',
            agentRef: 'agent:matrix', localSessionRef: 'local-session:matrix',
          } : {
            serviceRef: 'service:canvas', product: 'canvas',
            familyRef: 'family:matrix', personRef: 'person:matrix',
            agentRef: 'agent:matrix', localSessionRef: 'local-session:matrix',
          },
        };
        if (variant !== 'missing') await sql`
          INSERT INTO command_receipts(
            id, workflow_id, account_id, command_key, command_type,
            payload_hash, payload_canonical, result_type, result_id, result_payload
          ) VALUES(
            ${receiptId}, ${fixture.workflowId}, ${fixture.accountId}, ${randomUUID()},
            'start-run', ${variant === 'wrong-hash'
              ? 'sha256:legacy-mismatch'
              : `sha256:${createHash('sha256').update(badCanonical).digest('hex')}`},
            ${badCanonical}, 'run', ${runId}, ${JSON.stringify(legacyResult)}::jsonb
          )
        `;
        if (variant === 'duplicate') {
          await sql`
            INSERT INTO command_receipts(
              id, workflow_id, account_id, command_key, command_type,
              payload_hash, payload_canonical, result_type, result_id, result_payload
            ) SELECT ${randomUUID()}, workflow_id, account_id, ${randomUUID()}, command_type,
              payload_hash, payload_canonical, result_type, result_id, result_payload
            FROM command_receipts WHERE id = ${receiptId}
          `;
        }
        const invocation = validInvocationRow(runId);
        await sql`
          INSERT INTO family_runtime_invocations(
            run_id, session_id, invocation_ref, correlation_ref, request_sha256,
            service_ref, product, family_ref, family_person_ref, family_agent_ref,
            local_session_ref, timeout_ms, state
          ) VALUES(
            ${runId}, ${fixture.sessionId}, ${invocation.invocationRef},
            ${invocation.correlationRef}, ${invocation.requestSha256},
            ${invocation.serviceRef}, 'canvas', ${invocation.familyRef},
            ${invocation.familyPersonRef}, ${invocation.familyAgentRef},
            ${invocation.localSessionRef}, ${invocation.timeoutMs}, 'prepared'
          )
        `;

        await expect(migrate(drizzle(sql), { migrationsFolder }))
          .rejects.toMatchObject({ cause: expect.objectContaining({ code: '23514' }) });
        if (variant !== 'missing') {
          expect(await sql`
            SELECT payload_canonical FROM command_receipts WHERE id = ${receiptId}
          `).toEqual([{ payload_canonical: badCanonical }]);
        }
        expect(await sql`
          SELECT count(*)::integer AS count FROM information_schema.columns
          WHERE table_name = 'family_runtime_invocations'
            AND column_name = 'prompt_sha256'
        `).toEqual([{ count: 0 }]);
        expect(await sql`
          SELECT tgenabled FROM pg_trigger
          WHERE tgname = 'command_receipts_validate_update'
        `).toEqual([{ tgenabled: 'O' }]);
      });
    } finally {
      await rm(legacyFolder, { force: true, recursive: true });
    }
  }, 30_000);

  it('rejects a legacy external Session ref collision instead of choosing a lineage', async () => {
    const legacyFolder = await migrationFolderThrough(12);
    try {
      await withTemporaryDatabase('collision', async (sql) => {
        await migrate(drizzle(sql), { migrationsFolder: legacyFolder });
        const externalRef = 'external-session:legacy-collision';
        for (let index = 0; index < 2; index += 1) {
          const accountId = randomUUID();
          const agentId = randomUUID();
          const bindingId = randomUUID();
          const workspaceId = randomUUID();
          const workflowId = randomUUID();
          const sessionId = randomUUID();
          await sql`
            INSERT INTO accounts(id, auth_subject, display_name)
            VALUES(${accountId}, ${`local:collision:${index}`}, 'Collision')
          `;
          await sql`
            INSERT INTO agents(id, owner_account_id, name, status)
            VALUES(${agentId}, ${accountId}, 'Collision Agent', 'active')
          `;
          await sql`
            INSERT INTO agent_bindings(
              id, agent_id, runtime_kind, isolation_key, status, is_primary
            ) VALUES(
              ${bindingId}, ${agentId}, 'fake', ${`collision:${index}`}, 'ready', true
            )
          `;
          await sql`
            INSERT INTO workspaces(id, owner_account_id, name)
            VALUES(${workspaceId}, ${accountId}, 'Collision Workspace')
          `;
          await sql`
            INSERT INTO workspace_members(workspace_id, account_id, role)
            VALUES(${workspaceId}, ${accountId}, 'owner')
          `;
          await sql`
            INSERT INTO workflows(id, workspace_id, title, status, created_by_account_id)
            VALUES(${workflowId}, ${workspaceId}, 'Collision', 'active', ${accountId})
          `;
          await sql.begin(async (tx) => {
            await tx`
              INSERT INTO sessions(
                id, workflow_id, agent_binding_id, status, created_by_account_id
              ) VALUES(${sessionId}, ${workflowId}, ${bindingId}, 'active', ${accountId})
            `;
            await tx`
              INSERT INTO session_nodes(
                id, workflow_id, session_id, title, node_kind, growth_state
              ) VALUES(
                ${randomUUID()}, ${workflowId}, ${sessionId}, 'Collision',
                'mainline', 'active'
              )
            `;
            await tx`
              INSERT INTO session_runtime_refs(
                id, session_id, agent_binding_id, external_session_ref,
                runtime_version, is_primary, status
              ) VALUES(
                ${randomUUID()}, ${sessionId}, ${bindingId}, ${externalRef},
                'legacy', true, 'active'
              )
            `;
          });
        }
        await expect(migrate(drizzle(sql), { migrationsFolder }))
          .rejects.toMatchObject({ cause: { code: '23505' } });
        expect(await sql<{ enumlabel: string }[]>`
          SELECT enumlabel FROM pg_enum
          JOIN pg_type ON pg_type.oid = pg_enum.enumtypid
          WHERE pg_type.typname = 'runtime_kind'
          ORDER BY enumsortorder
        `).toEqual([
          { enumlabel: 'fake' },
          { enumlabel: 'hermes-acp' },
          { enumlabel: 'letta' },
          { enumlabel: 'langgraph' },
          { enumlabel: 'canvas-native' },
        ]);
        expect(await sql`
          SELECT to_regclass('family_runtime_sessions') AS table_name
        `).toEqual([{ table_name: null }]);
      });
    } finally {
      await rm(legacyFolder, { force: true, recursive: true });
    }
  }, 30_000);

  it('rejects incomplete Family grants and malformed Family bindings', async () => {
    await withTemporaryDatabase('authority', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const requiredFamilyFields = [
        ['family_service_ref', null, 3, 5, '2026-08-29T01:00:00.000Z'],
        ['family_assignment_version', 'service:canvas', null, 5, '2026-08-29T01:00:00.000Z'],
        ['family_context_version', 'service:canvas', 3, null, '2026-08-29T01:00:00.000Z'],
        ['validated_at', 'service:canvas', 3, 5, null],
      ] as const;
      for (const [field, serviceRef, assignmentVersion, contextVersion, validatedAt]
        of requiredFamilyFields) {
        const outcome = await sql`
          INSERT INTO agent_access_grants(
            id, agent_id, account_id, role, granted_by_account_id, source,
            family_service_ref, family_assignment_version,
            family_context_version, validated_at, revoked_at
          ) VALUES(
            ${randomUUID()}, ${fixture.agentId}, ${fixture.accountId}, 'use', NULL,
            'family', ${serviceRef}, ${assignmentVersion}, ${contextVersion},
            ${validatedAt}, now()
          )
        `.then(() => 'accepted', (error: { code?: string }) => error.code);
        expect.soft(outcome, `${field} must be required`).toBe('23514');
      }

      const malformedBindings = [
        {
          name: 'external_agent_ref',
          externalAgentRef: null,
          isolationKey: `family-agent:null:${randomUUID()}`,
          secretRef: null,
        },
        {
          name: 'secret_ref',
          externalAgentRef: `agent:secret-${randomUUID()}`,
          isolationKey: null,
          secretRef: 'secret://forbidden',
        },
        {
          name: 'isolation_key',
          externalAgentRef: `agent:isolation-${randomUUID()}`,
          isolationKey: 'family-agent:wrong',
          secretRef: null,
        },
      ];
      for (const malformed of malformedBindings) {
        const isolationKey = malformed.isolationKey
          ?? `family-agent:${malformed.externalAgentRef}`;
        const outcome = await sql`
          INSERT INTO agent_bindings(
            id, agent_id, runtime_kind, external_agent_ref, isolation_key,
            secret_ref, status, is_primary
          ) VALUES(
            ${randomUUID()}, ${fixture.agentId}, 'family-federation',
            ${malformed.externalAgentRef}, ${isolationKey}, ${malformed.secretRef},
            'ready', false
          )
        `.then(() => 'accepted', (error: { code?: string }) => error.code);
        expect.soft(outcome, `${malformed.name} must be constrained`).toBe('23514');
      }
    });
  }, 30_000);

  it('accepts every complete Family invocation state', async () => {
    await withTemporaryDatabase('validstates', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      await sql`
        UPDATE family_runtime_sessions SET state = 'bound',
          external_session_ref = 'external-session:matrix'
        WHERE session_id = ${fixture.sessionId}
      `;
      const requestedAt = '2026-08-29T01:00:00.000Z';
      const uncertainUntil = '2026-08-29T01:05:00.000Z';
      const completedAt = '2026-08-29T01:00:02.000Z';
      const states: Array<Partial<InvocationRow> & Pick<InvocationRow, 'state'>> = [
        { state: 'prepared' },
        { state: 'dispatching', requestedAt, uncertainUntil },
        {
          state: 'succeeded', requestedAt, uncertainUntil, completedAt,
          requestedExternalSessionRef: 'external-session:matrix',
          resultExternalSessionRef: 'external-session:matrix',
        },
        {
          state: 'failed', requestedAt, uncertainUntil, completedAt,
          safeErrorCode: 'AGENT_UNAVAILABLE',
        },
        {
          state: 'result_unavailable', requestedAt, uncertainUntil, completedAt,
          resultExternalSessionRef: 'external-session:matrix',
        },
      ];
      for (const state of states) {
        await insertAuthorizedRun(sql, fixture, 'failed', state);
      }
      expect(await sql<{ count: number }[]>`
        SELECT count(*)::integer AS count FROM family_runtime_invocations
      `).toEqual([{ count: states.length }]);
    });
  }, 30_000);

  it('rejects every invalid Family invocation state, scope, timeout, and result', async () => {
    await withTemporaryDatabase('invalidstates', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const requestedAt = '2026-08-29T01:00:00.000Z';
      const uncertainUntil = '2026-08-29T01:05:00.000Z';
      const completedAt = '2026-08-29T01:00:02.000Z';
      const invalidRows: Array<{
        name: string;
        patch: Partial<InvocationRow>;
      }> = [
        { name: 'prepared requested_at', patch: { requestedAt } },
        { name: 'prepared uncertain_until', patch: { uncertainUntil } },
        {
          name: 'dispatching missing requested_at',
          patch: { state: 'dispatching', uncertainUntil },
        },
        {
          name: 'dispatching missing uncertain_until',
          patch: { state: 'dispatching', requestedAt },
        },
        {
          name: 'succeeded missing result',
          patch: { state: 'succeeded', requestedAt, uncertainUntil, completedAt },
        },
        {
          name: 'succeeded missing completion',
          patch: {
            state: 'succeeded', requestedAt, uncertainUntil,
            resultExternalSessionRef: 'external-session:matrix',
          },
        },
        {
          name: 'failed missing error',
          patch: { state: 'failed', requestedAt, uncertainUntil, completedAt },
        },
        {
          name: 'failed missing completion',
          patch: {
            state: 'failed', requestedAt, uncertainUntil,
            safeErrorCode: 'AGENT_UNAVAILABLE',
          },
        },
        {
          name: 'result unavailable missing result',
          patch: {
            state: 'result_unavailable', requestedAt, uncertainUntil, completedAt,
          },
        },
        {
          name: 'result unavailable missing completion',
          patch: {
            state: 'result_unavailable', requestedAt, uncertainUntil,
            resultExternalSessionRef: 'external-session:matrix',
          },
        },
        {
          name: 'external ref mismatch',
          patch: {
            state: 'succeeded', requestedAt, uncertainUntil, completedAt,
            requestedExternalSessionRef: 'external-session:requested',
            resultExternalSessionRef: 'external-session:different',
          },
        },
        {
          name: 'uncertain window before request',
          patch: {
            state: 'dispatching', requestedAt,
            uncertainUntil: '2026-08-29T00:59:59.999Z',
          },
        },
        { name: 'timeout below minimum', patch: { timeoutMs: 999 } },
        { name: 'timeout above maximum', patch: { timeoutMs: 300_001 } },
        {
          name: 'unsafe error code',
          patch: {
            state: 'failed', requestedAt, uncertainUntil, completedAt,
            safeErrorCode: 'unsafe-code',
          },
        },
        { name: 'request hash', patch: { requestSha256: 'A'.repeat(64) } },
        { name: 'service ref', patch: { serviceRef: 'service:UPPER' } },
        { name: 'product', patch: { product: 'family-ai' } },
        { name: 'family ref', patch: { familyRef: 'family:UPPER' } },
        { name: 'person ref', patch: { familyPersonRef: 'person:UPPER' } },
        { name: 'agent ref', patch: { familyAgentRef: 'agent:UPPER' } },
        { name: 'local Session ref', patch: { localSessionRef: 'local:matrix' } },
        {
          name: 'requested external Session ref',
          patch: { requestedExternalSessionRef: 'external:matrix' },
        },
        {
          name: 'result external Session ref',
          patch: {
            state: 'succeeded', requestedAt, uncertainUntil, completedAt,
            resultExternalSessionRef: 'external:matrix',
          },
        },
      ];
      for (const invalid of invalidRows) {
        const outcome = await insertAuthorizedRun(
          sql,
          fixture,
          'failed',
          invalid.patch,
        ).then(() => 'accepted', (error: { code?: string }) => error.code);
        expect.soft(outcome, invalid.name).toBe('23514');
      }
    });
  }, 30_000);

  it('allows transcript gaps only for one matching result-unavailable Run', async () => {
    await withTemporaryDatabase('gaps', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      let resultUnavailableRunId = '';
      await sql.begin(async (tx) => {
        ({ runId: resultUnavailableRunId } = await insertAuthorizedRunInTransaction(
          tx,
          fixture,
          'result_unavailable',
        ));
        await tx`
          INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
          VALUES(
            ${randomUUID()}, ${fixture.sessionId}, ${resultUnavailableRunId},
            'family_result_unavailable'
          )
        `;
      });

      const { runId: wrongSessionRunId } = await insertAuthorizedRun(sql, fixture);
      const wrongSessionOutcome = await sql`
        INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
        VALUES(
          ${randomUUID()}, ${randomUUID()}, ${wrongSessionRunId},
          'family_result_unavailable'
        )
      `.then(() => 'accepted', (error: { code?: string }) => error.code);
      expect(wrongSessionOutcome).toBe('23503');

      const duplicateOutcome = await sql`
        INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
        VALUES(
          ${randomUUID()}, ${fixture.sessionId}, ${resultUnavailableRunId},
          'family_result_unavailable'
        )
      `.then(() => 'accepted', (error: { code?: string }) => error.code);
      expect(duplicateOutcome).toBe('23505');

      const statusMutationOutcome = await sql`
        UPDATE runs SET status = 'succeeded'
        WHERE id = ${resultUnavailableRunId}
      `.then(() => 'accepted', (error: { code?: string }) => error.code);
      expect(statusMutationOutcome).toBe('23514');

      const { runId: succeededRunId } = await insertAuthorizedRun(
        sql,
        fixture,
        'succeeded',
      );
      const wrongStatusOutcome = await sql`
        INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
        VALUES(
          ${randomUUID()}, ${fixture.sessionId}, ${succeededRunId},
          'family_result_unavailable'
        )
      `.then(() => 'accepted', (error: { code?: string }) => error.code);
      expect(wrongStatusOutcome).toBe('23514');

      const { runId: invalidKindRunId } = await insertAuthorizedRun(sql, fixture);
      const invalidKindOutcome = await sql`
        INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
        VALUES(
          ${randomUUID()}, ${fixture.sessionId}, ${invalidKindRunId},
          'other_gap'
        )
      `.then(() => 'accepted', (error: { code?: string }) => error.code);
      expect(invalidKindOutcome).toBe('22P02');
    });
  }, 30_000);

  it('enforces the transcript-gap equivalence at commit for every mutation order', async () => {
    await withTemporaryDatabase('gapcommit', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);

      await sql.begin(async (tx) => {
        const { runId } = await insertAuthorizedRunInTransaction(
          tx,
          fixture,
          'result_unavailable',
        );
        await tx`
          INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
          VALUES(
            ${randomUUID()}, ${fixture.sessionId}, ${runId},
            'family_result_unavailable'
          )
        `;
      });

      const { runId: gapFirstRunId } = await insertAuthorizedRun(
        sql,
        fixture,
        'succeeded',
      );
      await sql.begin(async (tx) => {
        await tx`
          INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
          VALUES(
            ${randomUUID()}, ${fixture.sessionId}, ${gapFirstRunId},
            'family_result_unavailable'
          )
        `;
        await tx`
          UPDATE runs SET status = 'result_unavailable'
          WHERE id = ${gapFirstRunId}
        `;
      });

      const missingGapOutcome = await sql.begin(async (tx) => {
        await insertAuthorizedRunInTransaction(tx, fixture, 'result_unavailable');
      }).then(() => 'accepted', (error: { code?: string }) => error.code);
      expect.soft(missingGapOutcome, 'result-unavailable Run requires gap').toBe('23514');

      const { runId: gapWithoutStatusRunId } = await insertAuthorizedRun(
        sql,
        fixture,
        'succeeded',
      );
      const gapWithoutStatusOutcome = await sql.begin(async (tx) => {
        await tx`
          INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
          VALUES(
            ${randomUUID()}, ${fixture.sessionId}, ${gapWithoutStatusRunId},
            'family_result_unavailable'
          )
        `;
      }).then(() => 'accepted', (error: { code?: string }) => error.code);
      expect.soft(gapWithoutStatusOutcome, 'gap requires result-unavailable status')
        .toBe('23514');

      let deleteGapRunId = '';
      await sql.begin(async (tx) => {
        ({ runId: deleteGapRunId } = await insertAuthorizedRunInTransaction(
          tx,
          fixture,
          'result_unavailable',
        ));
        await tx`
          INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
          VALUES(
            ${randomUUID()}, ${fixture.sessionId}, ${deleteGapRunId},
            'family_result_unavailable'
          )
        `;
      });
      const deleteSoleGapOutcome = await sql.begin(async (tx) => {
        await tx`DELETE FROM session_transcript_gaps WHERE run_id = ${deleteGapRunId}`;
      }).then(() => 'accepted', (error: { code?: string }) => error.code);
      expect.soft(deleteSoleGapOutcome, 'result-unavailable Run keeps exactly one gap')
        .toBe('23514');

      let driftAwayRunId = '';
      await sql.begin(async (tx) => {
        ({ runId: driftAwayRunId } = await insertAuthorizedRunInTransaction(
          tx,
          fixture,
          'result_unavailable',
        ));
        await tx`
          INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
          VALUES(
            ${randomUUID()}, ${fixture.sessionId}, ${driftAwayRunId},
            'family_result_unavailable'
          )
        `;
      });
      const driftAwayOutcome = await sql.begin(async (tx) => {
        await tx`UPDATE runs SET status = 'succeeded' WHERE id = ${driftAwayRunId}`;
      }).then(() => 'accepted', (error: { code?: string }) => error.code);
      expect.soft(driftAwayOutcome, 'gap forbids status drift away').toBe('23514');

      const { runId: driftTowardRunId } = await insertAuthorizedRun(
        sql,
        fixture,
        'succeeded',
      );
      const driftTowardOutcome = await sql.begin(async (tx) => {
        await tx`
          UPDATE runs SET status = 'result_unavailable'
          WHERE id = ${driftTowardRunId}
        `;
      }).then(() => 'accepted', (error: { code?: string }) => error.code);
      expect.soft(driftTowardOutcome, 'status drift toward requires gap').toBe('23514');

      let reassignedFromRunId = '';
      await sql.begin(async (tx) => {
        ({ runId: reassignedFromRunId } = await insertAuthorizedRunInTransaction(
          tx,
          fixture,
          'result_unavailable',
        ));
        await tx`
          INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
          VALUES(
            ${randomUUID()}, ${fixture.sessionId}, ${reassignedFromRunId},
            'family_result_unavailable'
          )
        `;
      });
      const { runId: reassignedToRunId } = await insertAuthorizedRun(
        sql,
        fixture,
        'succeeded',
      );
      const reassignmentOutcome = await sql.begin(async (tx) => {
        await tx`
          UPDATE runs SET status = 'result_unavailable'
          WHERE id = ${reassignedToRunId}
        `;
        await tx`
          UPDATE session_transcript_gaps SET run_id = ${reassignedToRunId}
          WHERE run_id = ${reassignedFromRunId}
        `;
      }).then(() => 'accepted', (error: { code?: string }) => error.code);
      expect.soft(reassignmentOutcome, 'gap reassignment validates old and new Runs')
        .toBe('23514');

      let cascadeRunId = '';
      await sql.begin(async (tx) => {
        ({ runId: cascadeRunId } = await insertAuthorizedRunInTransaction(
          tx,
          fixture,
          'result_unavailable',
        ));
        await tx`
          INSERT INTO session_transcript_gaps(id, session_id, run_id, kind)
          VALUES(
            ${randomUUID()}, ${fixture.sessionId}, ${cascadeRunId},
            'family_result_unavailable'
          )
        `;
      });
      await expect(sql.begin(async (tx) => {
        await tx`DELETE FROM command_receipts WHERE result_id = ${cascadeRunId}`;
        await tx`DELETE FROM runs WHERE id = ${cascadeRunId}`;
      })).resolves.toBeUndefined();
      expect(await sql<{ count: number }[]>`
        SELECT count(*)::integer AS count FROM session_transcript_gaps
        WHERE run_id = ${cascadeRunId}
      `).toEqual([{ count: 0 }]);
    });
  }, 30_000);

  it('allows exactly one durable Family lineage bind and preserves all other immutability', async () => {
    await withTemporaryDatabase('lineage', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const invocation = {
        state: 'succeeded' as const,
        requestedAt: '2026-08-29T07:00:00.000Z',
        uncertainUntil: '2026-08-29T07:02:35.000Z',
        completedAt: '2026-08-29T07:00:02.000Z',
        resultExternalSessionRef: 'external-session:lineage',
      };
      await sql`
        UPDATE family_runtime_sessions
        SET state = 'bound', external_session_ref = 'external-session:lineage'
        WHERE session_id = ${fixture.sessionId}
      `;
      const { runId } = await insertAuthorizedRun(
        sql,
        fixture,
        'succeeded',
        invocation,
      );
      const runtimeRefId = randomUUID();
      await sql`
        INSERT INTO session_runtime_refs(
          id, session_id, agent_binding_id, external_session_ref,
          runtime_version, is_primary, status, metadata
        ) VALUES(
          ${runtimeRefId}, ${fixture.sessionId}, ${fixture.bindingId},
          'external-session:lineage', 'family-federation-v1', true, 'active',
          '{"historyAuthority":"external","localHistoryDigest":null}'::jsonb
        )
      `;
      await expect(sql`
        UPDATE runs SET runtime_session_ref_id = ${runtimeRefId}
        WHERE id = ${runId}
      `).rejects.toMatchObject({ code: '23514' });
      await expect(sql`
        UPDATE runs SET expected_history_digest = 'forbidden-local-digest'
        WHERE id = ${runId}
      `).rejects.toMatchObject({ code: '23514' });
      await expect(sql`
        UPDATE runs SET runtime_session_ref_id = ${runtimeRefId},
          runtime_session_external_ref = 'external-session:lineage',
          expected_history_digest = NULL
        WHERE id = ${runId}
      `).resolves.toBeDefined();
      await expect(sql`
        UPDATE runs SET runtime_session_external_ref = 'external-session:second'
        WHERE id = ${runId}
      `).rejects.toMatchObject({ code: '23514' });

      const { runId: rollbackRunId } = await insertAuthorizedRun(
        sql,
        fixture,
        'succeeded',
        {
        ...invocation,
        requestedExternalSessionRef: 'external-session:lineage',
        },
      );
      await expect(sql.begin(async (tx) => {
        await tx`
          UPDATE runs SET runtime_session_ref_id = ${runtimeRefId},
            runtime_session_external_ref = 'external-session:lineage',
            expected_history_digest = NULL
          WHERE id = ${rollbackRunId}
        `;
        throw new Error('rollback-lineage');
      })).rejects.toThrow('rollback-lineage');
      expect(await sql`
        SELECT runtime_session_ref_id, runtime_session_external_ref,
          expected_history_digest FROM runs WHERE id = ${rollbackRunId}
      `).toEqual([{
        runtime_session_ref_id: null,
        runtime_session_external_ref: null,
        expected_history_digest: null,
      }]);

      const localAgentId = randomUUID();
      const localBindingId = randomUUID();
      const localSessionId = randomUUID();
      const localConfigId = randomUUID();
      const localMessageId = randomUUID();
      const localRunId = randomUUID();
      const localRuntimeRefId = randomUUID();
      await sql`
        INSERT INTO agents(id, owner_account_id, authority, name, status)
        VALUES(${localAgentId}, ${fixture.accountId}, 'local', 'Local', 'active')
      `;
      await sql`
        INSERT INTO agent_bindings(
          id, agent_id, runtime_kind, isolation_key, status, is_primary
        ) VALUES(${localBindingId}, ${localAgentId}, 'fake', ${`local:${localRunId}`}, 'ready', true)
      `;
      await sql.begin(async (tx) => {
        await tx`
          INSERT INTO sessions(
            id, workflow_id, agent_binding_id, status, created_by_account_id
          ) VALUES(
            ${localSessionId}, ${fixture.workflowId}, ${localBindingId},
            'active', ${fixture.accountId}
          )
        `;
        await tx`
          INSERT INTO session_nodes(
            id, workflow_id, session_id, title, node_kind, growth_state
          ) VALUES(
            ${randomUUID()}, ${fixture.workflowId}, ${localSessionId},
            'Local Session', 'mainline', 'active'
          )
        `;
      });
      await sql`
        INSERT INTO session_config_revisions(
          id, session_id, version, created_by_account_id
        ) VALUES(${localConfigId}, ${localSessionId}, 1, ${fixture.accountId})
      `;
      await sql`
        INSERT INTO messages(
          id, workflow_id, session_id, ordinal, role, actor_account_id,
          content, status
        ) VALUES(
          ${localMessageId}, ${fixture.workflowId}, ${localSessionId}, 0,
          'user', ${fixture.accountId}, '"local"'::jsonb, 'completed'
        )
      `;
      await sql`
        INSERT INTO runs(
          id, session_id, agent_binding_id, config_revision_id,
          trigger_message_id, idempotency_key, status,
          runtime_binding_snapshot, model_snapshot, tool_policy_snapshot,
          context_policy_snapshot
        ) VALUES(
          ${localRunId}, ${localSessionId}, ${localBindingId}, ${localConfigId},
          ${localMessageId}, ${`local:${localRunId}`}, 'succeeded',
          '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb
        )
      `;
      await sql`
        INSERT INTO session_runtime_refs(
          id, session_id, agent_binding_id, external_session_ref,
          runtime_version, is_primary, status
        ) VALUES(
          ${localRuntimeRefId}, ${localSessionId}, ${localBindingId},
          ${`fake-session:${localRunId}`}, 'fake-v1', true, 'active'
        )
      `;
      await expect(sql`
        UPDATE runs SET runtime_session_ref_id = ${localRuntimeRefId},
          runtime_session_external_ref = ${`fake-session:${localRunId}`}
        WHERE id = ${localRunId}
      `).rejects.toMatchObject({ code: '23514' });
    });
  }, 30_000);

  it('enforces Family prompt authority across sharing, reassignment, drift and cascade', async () => {
    await withTemporaryDatabase('authority', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const { runId } = await insertAuthorizedRun(sql, fixture);
      const [authority] = await sql<{ receiptId: string; messageId: string }[]>`
        SELECT command_receipt_id AS "receiptId", prompt_message_id AS "messageId"
        FROM family_runtime_invocations WHERE run_id = ${runId}
      `;
      if (!authority) throw new Error('Prompt authority fixture missing');

      const sharedRunId = randomUUID();
      await expect(sql.begin(async (tx) => {
        await tx`
          INSERT INTO runs(
            id, session_id, agent_binding_id, config_revision_id,
            trigger_message_id, idempotency_key, status,
            runtime_binding_snapshot, model_snapshot, tool_policy_snapshot,
            context_policy_snapshot
          ) SELECT ${sharedRunId}, session_id, agent_binding_id, config_revision_id,
            trigger_message_id, ${`shared:${sharedRunId}`}, status,
            runtime_binding_snapshot, model_snapshot, tool_policy_snapshot,
            context_policy_snapshot FROM runs WHERE id = ${runId}
        `;
        await insertInvocationInTransaction(
          tx,
          fixture,
          validInvocationRow(sharedRunId),
        );
      })).rejects.toMatchObject({ code: '23505' });

      const { runId: secondRunId } = await insertAuthorizedRun(sql, fixture);
      await expect(sql`
        UPDATE family_runtime_invocations
        SET command_receipt_id = ${authority.receiptId}
        WHERE run_id = ${secondRunId}
      `).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_invocation_authority_immutable',
      });
      await expect(sql`
        UPDATE family_runtime_invocations SET run_id = ${runId}
        WHERE run_id = ${secondRunId}
      `).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_invocation_authority_immutable',
      });

      const [content] = await sql<{ value: string }[]>`
        SELECT content AS value FROM messages WHERE id = ${authority.messageId}
      `;
      const sameContentMessageId = randomUUID();
      await sql`
        INSERT INTO messages(
          id, workflow_id, session_id, ordinal, role, actor_account_id,
          content, status
        ) VALUES(
          ${sameContentMessageId}, ${fixture.workflowId}, ${fixture.sessionId}, 999,
          'user', ${fixture.accountId}, ${JSON.stringify(content?.value)}::jsonb,
          'completed'
        )
      `;
      await expect(sql`
        UPDATE family_runtime_invocations
        SET prompt_message_id = ${sameContentMessageId}
        WHERE run_id = ${runId}
      `).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_invocation_authority_immutable',
      });

      await expect(sql`
        UPDATE family_runtime_invocations
        SET prompt_message_id = ${fixture.triggerMessageId}
        WHERE run_id = ${runId}
      `).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_invocation_authority_immutable',
      });

      for (const statement of [
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.runs SET session_id = ${randomUUID()} WHERE id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.runs SET agent_binding_id = ${randomUUID()} WHERE id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.runs SET config_revision_id = ${randomUUID()} WHERE id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.runs SET trigger_message_id = ${fixture.triggerMessageId}
          WHERE id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.runs SET idempotency_key = ${`drift:${runId}`} WHERE id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE messages SET content = ${JSON.stringify('authority drift')}::jsonb
          WHERE id = ${authority.messageId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE messages SET status = 'failed' WHERE id = ${authority.messageId}`,
      ]) {
        await expect(sql.begin(async (tx) => {
          await statement(tx);
          await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        })).rejects.toMatchObject({ code: '23514' });
      }

      const otherAccountId = randomUUID();
      await sql`
        INSERT INTO accounts(id, auth_subject, display_name)
        VALUES(${otherAccountId}, ${`local:authority:${otherAccountId}`}, 'Other authority')
      `;
      for (const [statement, code] of [
        [
          (tx: postgres.TransactionSql) => tx`
            UPDATE messages SET actor_account_id = ${otherAccountId}
            WHERE id = ${authority.messageId}`,
          '23514',
        ],
        [
          (tx: postgres.TransactionSql) => tx`
            UPDATE messages SET role = 'system' WHERE id = ${authority.messageId}`,
          '23514',
        ],
        [
          (tx: postgres.TransactionSql) => tx`
            UPDATE messages SET session_id = ${randomUUID()}
            WHERE id = ${authority.messageId}`,
          '23503',
        ],
        [
          (tx: postgres.TransactionSql) => tx`
            UPDATE messages SET workflow_id = ${randomUUID()}
            WHERE id = ${authority.messageId}`,
          '23503',
        ],
      ] as const) {
        await expect(sql.begin(async (tx) => {
          await statement(tx);
          await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        })).rejects.toMatchObject({ code });
      }

      await expect(sql.begin(async (tx) => {
        await tx`DELETE FROM family_runtime_invocations WHERE run_id = ${runId}`;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).rejects.toMatchObject({ code: '23514' });

      await expect(sql.begin(async (tx) => {
        await tx`DELETE FROM command_receipts WHERE id = ${authority.receiptId}`;
        await tx`DELETE FROM runs WHERE id = ${runId}`;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).resolves.toBeUndefined();
      expect(await sql`
        SELECT
          (SELECT count(*)::integer FROM runs WHERE id = ${runId}) AS runs,
          (SELECT count(*)::integer FROM family_runtime_invocations
            WHERE run_id = ${runId}) AS invocations,
          (SELECT count(*)::integer FROM command_receipts
            WHERE id = ${authority.receiptId}) AS receipts,
          (SELECT count(*)::integer FROM messages
            WHERE id = ${authority.messageId}) AS messages
      `).toEqual([{ runs: 0, invocations: 0, receipts: 0, messages: 1 }]);
    });
  }, 30_000);

  it('rejects an orphaned Family Run after deleting both invocation and receipt', async () => {
    await withTemporaryDatabase('orphanedrun', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const { receiptId, runId } = await insertAuthorizedRun(sql, fixture);

      await expect(sql.begin(async (tx) => {
        await tx`DELETE FROM family_runtime_invocations WHERE run_id = ${runId}`;
        await tx`DELETE FROM command_receipts WHERE id = ${receiptId}`;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_prompt_authority_orphaned',
      });
    });
  }, 30_000);

  it('rejects coordinated authority deletion and binding kind downgrade', async () => {
    await withTemporaryDatabase('bindingdowngrade', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const { receiptId, runId } = await insertAuthorizedRun(sql, fixture);
      expect(await sql`
        SELECT runtime_binding_snapshot ->> 'runtimeKind' AS runtime_kind
        FROM runs WHERE id = ${runId}
      `).toEqual([{ runtime_kind: 'family-federation' }]);

      await expect(sql.begin(async (tx) => {
        await tx`DELETE FROM family_runtime_invocations WHERE run_id = ${runId}`;
        await tx`DELETE FROM command_receipts WHERE id = ${receiptId}`;
        await tx`
          UPDATE agent_bindings SET runtime_kind = 'fake'
          WHERE id = ${fixture.bindingId}
        `;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_prompt_authority_orphaned',
      });
    });
  }, 30_000);

  it('freezes a Family Run snapshot after its invocation is deleted', async () => {
    await withTemporaryDatabase('snapshotdowngrade', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const { runId } = await insertAuthorizedRun(sql, fixture);

      await expect(sql.begin(async (tx) => {
        await tx`DELETE FROM family_runtime_invocations WHERE run_id = ${runId}`;
        await tx`
          UPDATE runs SET model_snapshot = '{"model":"downgraded"}'::jsonb
          WHERE id = ${runId}
        `;
        await tx`
          UPDATE agent_bindings SET runtime_kind = 'fake'
          WHERE id = ${fixture.bindingId}
        `;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_run_authority_immutable',
      });
    });
  }, 30_000);

  it('rejects a direct Family Run that has no invocation or receipt authority', async () => {
    await withTemporaryDatabase('directrun', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);

      await expect(insertRun(sql, fixture)).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_prompt_authority_orphaned',
      });
    });
  }, 30_000);

  it('rejects a Family binding with a direct non-Family Run snapshot', async () => {
    await withTemporaryDatabase('bindingmismatch', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);

      await expect(insertRun(sql, fixture, 'failed', 'fake')).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_run_identity_mismatch',
      });
    });
  }, 30_000);

  it('rejects a direct mismatch before a coordinated binding downgrade', async () => {
    await withTemporaryDatabase('directdowngrade', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);

      await expect(sql.begin(async (tx) => {
        await insertAuthorizedRunInTransaction(tx, fixture);
        await tx`
          UPDATE agent_bindings SET runtime_kind = 'fake'
          WHERE id = ${fixture.bindingId}
        `;
      })).rejects.toMatchObject({ code: '23514' });

      await expect(sql.begin(async (tx) => {
        await insertRunInTransaction(tx, fixture, 'failed', 'fake');
        await tx`
          UPDATE agent_bindings SET runtime_kind = 'fake'
          WHERE id = ${fixture.bindingId}
        `;
      })).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_run_identity_mismatch',
      });
    });
  }, 30_000);

  it('rejects a Family snapshot on a non-Family binding but allows fake with fake', async () => {
    await withTemporaryDatabase('snapshotmismatch', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);

      await sql`
        UPDATE agent_bindings SET runtime_kind = 'fake'
        WHERE id = ${fixture.bindingId}
      `;
      await expect(insertRun(sql, fixture)).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_run_identity_mismatch',
      });
      await expect(insertRun(sql, fixture, 'failed', 'fake')).resolves.toMatch(
        /^[0-9a-f-]{36}$/,
      );
    });
  }, 30_000);

  it('rejects cross-transaction promotion of a referenced fake binding to Family', async () => {
    await withTemporaryDatabase('bindingpromotion', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      await sql`
        UPDATE agent_bindings SET runtime_kind = 'fake'
        WHERE id = ${fixture.bindingId}
      `;
      await insertRun(sql, fixture, 'failed', 'fake');

      await expect(sql`
        UPDATE agent_bindings SET runtime_kind = 'family-federation'
        WHERE id = ${fixture.bindingId}
      `).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_prompt_authority_orphaned',
      });
    });
  }, 30_000);

  it('rejects same-transaction promotion after fake Run constraints were flushed', async () => {
    await withTemporaryDatabase('bindingpromotetx', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      await sql`
        UPDATE agent_bindings SET runtime_kind = 'fake'
        WHERE id = ${fixture.bindingId}
      `;

      await expect(sql.begin(async (tx) => {
        await insertRunInTransaction(tx, fixture, 'failed', 'fake');
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx`
          UPDATE agent_bindings SET runtime_kind = 'family-federation'
          WHERE id = ${fixture.bindingId}
        `;
      })).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_prompt_authority_orphaned',
      });
    });
  }, 30_000);

  it('allows promotion of an unreferenced fake binding to Family', async () => {
    await withTemporaryDatabase('bindingpromoteempty', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const bindingId = randomUUID();
      await sql`
        INSERT INTO agent_bindings(
          id, agent_id, runtime_kind, external_agent_ref, isolation_key,
          status, is_primary
        ) VALUES(
          ${bindingId}, ${fixture.agentId}, 'fake', 'agent:unreferenced',
          'family-agent:agent:unreferenced', 'ready', false
        )
      `;

      await expect(sql`
        UPDATE agent_bindings SET runtime_kind = 'family-federation'
        WHERE id = ${bindingId}
      `).resolves.toBeTruthy();
    });
  }, 30_000);

  it('rejects Family Runtime Session reassignment before the old Run loses authority', async () => {
    await withTemporaryDatabase('sessionreassign', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      await insertAuthorizedRun(sql, fixture);
      const replacementSessionId = randomUUID();
      await sql.begin(async (tx) => {
        await tx`
          INSERT INTO sessions(
            id, workflow_id, agent_binding_id, status, created_by_account_id
          ) VALUES(
            ${replacementSessionId}, ${fixture.workflowId}, ${fixture.bindingId},
            'active', ${fixture.accountId}
          )
        `;
        await tx`
          INSERT INTO session_nodes(
            id, workflow_id, session_id, title, node_kind, growth_state
          ) VALUES(
            ${randomUUID()}, ${fixture.workflowId}, ${replacementSessionId},
            'Replacement', 'mainline', 'active'
          )
        `;
      });

      await expect(sql.begin(async (tx) => {
        await tx`
          UPDATE family_runtime_sessions SET session_id = ${replacementSessionId}
          WHERE session_id = ${fixture.sessionId}
        `;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_prompt_authority_orphaned',
      });
    });
  }, 30_000);

  it('rejects Family Message drift when a hostile caller shadows the invocation table', async () => {
    await withTemporaryDatabase('shadowtable', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const { runId } = await insertAuthorizedRun(sql, fixture);

      await expect(sql.begin(async (tx) => {
        await tx`CREATE TEMP TABLE family_runtime_invocations (
          run_id uuid, prompt_message_id uuid
        ) ON COMMIT DROP`;
        await tx`SET LOCAL search_path = pg_temp, public`;
        await tx`
          UPDATE public.messages SET content = ${JSON.stringify('shadowed drift')}::jsonb
          WHERE id = (SELECT prompt_message_id
            FROM public.family_runtime_invocations WHERE run_id = ${runId})
        `;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).rejects.toMatchObject({ code: '23514' });
    });
  }, 30_000);

  it('rejects Family invocation drift when a hostile caller shadows the assertion function', async () => {
    await withTemporaryDatabase('shadowfunction', async (sql, temporaryDatabaseUrl) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const { runId } = await insertAuthorizedRun(sql, fixture);

      const hostile = postgres(temporaryDatabaseUrl, { max: 1 });
      try {
        await hostile.unsafe(`CREATE FUNCTION pg_temp.assert_family_prompt_authority(uuid)
          RETURNS void LANGUAGE sql AS 'SELECT'`);
        await hostile`SET search_path = pg_temp, public`;
        await expect(hostile.begin(async (tx) => {
          await tx`
            UPDATE public.family_runtime_invocations
            SET prompt_sha256 = ${'b'.repeat(64)} WHERE run_id = ${runId}
          `;
          await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        })).rejects.toMatchObject({ code: '23514' });
      } finally {
        await hostile.end();
      }
    });
  }, 30_000);

  it('pins every Family prompt authority function to the public application namespace', async () => {
    await withTemporaryDatabase('namespacecatalog', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const functions = await sql<{ name: string; settings: string[] | null }[]>`
        SELECT proname AS name, proconfig AS settings
        FROM pg_proc
        JOIN pg_namespace ON pg_namespace.oid = pg_proc.pronamespace
        WHERE pg_namespace.nspname = 'public'
          AND proname IN (
            'assert_family_prompt_authority',
            'validate_family_prompt_invocation_trigger',
            'validate_family_prompt_receipt_trigger',
            'validate_family_prompt_run_trigger',
            'validate_family_prompt_message_trigger',
            'validate_family_prompt_session_trigger',
            'validate_family_prompt_binding_trigger',
            'protect_family_run_authority',
            'protect_family_invocation_authority'
          )
        ORDER BY proname
      `;
      expect(functions).toHaveLength(9);
      expect(functions.every(({ settings }) =>
        settings?.includes('search_path=pg_catalog, public, pg_temp') === true)).toBe(true);
      const reassignmentFunctions = await sql<{ name: string; definition: string }[]>`
        SELECT proname AS name, pg_get_functiondef(pg_proc.oid) AS definition
        FROM pg_proc
        JOIN pg_namespace ON pg_namespace.oid = pg_proc.pronamespace
        WHERE pg_namespace.nspname = 'public'
          AND proname IN (
            'validate_family_prompt_message_trigger',
            'validate_family_prompt_session_trigger',
            'validate_family_prompt_binding_trigger'
          )
        ORDER BY proname
      `;
      expect(reassignmentFunctions).toHaveLength(3);
      const definitions = new Map(reassignmentFunctions.map(({ name, definition }) => [
        name,
        definition.replaceAll(/\s+/g, ' ').toLowerCase(),
      ]));
      expect(definitions.get('validate_family_prompt_message_trigger'))
        .toContain('in (old.id, new.id)');
      expect(definitions.get('validate_family_prompt_session_trigger'))
        .toContain('in (old.session_id, new.session_id)');
      expect(definitions.get('validate_family_prompt_binding_trigger'))
        .toContain('in (old.id, new.id)');
    });
  }, 30_000);

  it.each([
    ['object', { hidden: 'FAMILY_RAW_NESTED_SENTINEL' }],
    ['array', ['FAMILY_RAW_NESTED_SENTINEL']],
    ['json null', null],
  ] as const)('rejects a %s Family prompt Message even with matching hashes', async (_name, value) => {
    await withTemporaryDatabase('promptshape', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      await expect(sql.begin(async (tx) => {
        const runId = await insertRunInTransaction(tx, fixture);
        await tx`
          UPDATE public.messages SET content = ${JSON.stringify(value)}::jsonb
          WHERE id = (SELECT trigger_message_id FROM public.runs WHERE id = ${runId})
        `;
        await insertInvocationInTransaction(tx, fixture, validInvocationRow(runId));
      })).rejects.toMatchObject({ code: '23514' });
    });
  }, 30_000);

  it('rejects nested result, noncanonical payload and duplicate Run receipts', async () => {
    await withTemporaryDatabase('receiptshape', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const hostileOptions: InsertInvocationOptions[] = [
        {
          resultTransform: (result) => ({
            ...result,
            familyRunResultVersion: '1',
          }),
        },
        {
          resultTransform: (result) => ({
            ...result,
            messageId: 7,
          }),
        },
        {
          resultTransform: (result) => ({
            ...result,
            family: { prompt: 'FAMILY_RAW_NESTED_SENTINEL' },
          }),
        },
        {
          resultTransform: (result) => ({
            ...result,
            runtime: { extra: true },
          }),
        },
        {
          resultTransform: (result) => ({
            ...result,
            family: { personRef: 'person:drift' },
          }),
        },
        {
          resultTransform: (result) => ({ ...result, runtime: 'wrong' }),
        },
        { payloadCanonicalTransform: (canonical) => ` ${canonical}` },
        {
          payloadTransform: (payload) => ({
            ...payload,
            familyRunIntentVersion: '1',
          }),
        },
      ];
      for (const options of hostileOptions) {
        await expect(insertAuthorizedRun(
          sql,
          fixture,
          'failed',
          {},
          options,
        )).rejects.toMatchObject({ code: '23514' });
      }

      const { receiptId } = await insertAuthorizedRun(sql, fixture);
      await expect(sql.begin(async (tx) => {
        await tx`
          INSERT INTO public.command_receipts(
            id, workflow_id, account_id, command_key, command_type,
            payload_hash, payload_canonical, result_type, result_id, result_payload
          ) SELECT ${randomUUID()}, workflow_id, account_id, ${randomUUID()},
            'start-run', payload_hash, payload_canonical, 'run', result_id, NULL
          FROM public.command_receipts WHERE id = ${receiptId}
        `;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).rejects.toMatchObject({ code: '23514' });

      await expect(insertAuthorizedRun(sql, fixture, 'failed', {}, {
        commandType: 'other-command', withDecoyStartRunReceipt: true,
      })).rejects.toMatchObject({ code: '23514' });
    });
  }, 30_000);

  it('rejects Family Session and authoritative binding scope drift', async () => {
    await withTemporaryDatabase('scopedrift', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      await insertAuthorizedRun(sql, fixture);
      const otherAccountId = randomUUID();
      await sql`
        INSERT INTO accounts(id, auth_subject, display_name)
        VALUES(${otherAccountId}, ${`local:scope-drift:${otherAccountId}`}, 'Scope drift')
      `;

      const sessionMutations = [
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_sessions SET account_id = ${otherAccountId}
          WHERE session_id = ${fixture.sessionId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_sessions SET family_ref = 'family:drift'
          WHERE session_id = ${fixture.sessionId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_sessions SET family_person_ref = 'person:drift'
          WHERE session_id = ${fixture.sessionId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_sessions SET family_agent_ref = 'agent:drift'
          WHERE session_id = ${fixture.sessionId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_sessions SET local_session_ref = 'local-session:drift'
          WHERE session_id = ${fixture.sessionId}`,
      ];
      for (const mutation of sessionMutations) {
        await expect(sql.begin(async (tx) => {
          await mutation(tx);
          await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        })).rejects.toMatchObject({ code: '23514' });
      }
      await expect(sql.begin(async (tx) => {
        await tx`
          UPDATE public.agent_bindings
          SET external_agent_ref = 'agent:drift',
            isolation_key = 'family-agent:agent:drift'
          WHERE id = ${fixture.bindingId}
        `;
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
      })).rejects.toMatchObject({ code: '23514' });
    });
  }, 30_000);

  it('freezes Family Run snapshots and invocation request authority', async () => {
    await withTemporaryDatabase('stableauthority', async (sql) => {
      await migrate(drizzle(sql), { migrationsFolder });
      const fixture = await seedFamilyRuntimeFixture(sql);
      const { runId } = await insertAuthorizedRun(sql, fixture);

      for (const statement of [
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.runs SET model_snapshot = '{"drift":true}'::jsonb
          WHERE id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.runs SET tool_policy_snapshot = '{"drift":true}'::jsonb
          WHERE id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.runs SET context_policy_snapshot = '{"drift":true}'::jsonb
          WHERE id = ${runId}`,
      ]) {
        await expect(sql.begin(statement)).rejects.toMatchObject({
          code: '23514',
          constraint_name: 'family_run_authority_immutable',
        });
      }

      for (const statement of [
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations
          SET session_id = ${randomUUID()} WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations
          SET correlation_ref = ${`correlation:drift-${runId}`} WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations SET request_sha256 = ${'c'.repeat(64)}
          WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations SET timeout_ms = 31_000
          WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations SET service_ref = 'service:drift'
          WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations SET family_ref = 'family:drift'
          WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations SET family_person_ref = 'person:drift'
          WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations SET family_agent_ref = 'agent:drift'
          WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations
          SET local_session_ref = 'local-session:drift' WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations
          SET requested_external_session_ref = 'external-session:drift'
          WHERE run_id = ${runId}`,
        (tx: postgres.TransactionSql) => tx`
          UPDATE public.family_runtime_invocations
          SET invocation_ref = ${`invocation:drift-${runId}`}
          WHERE run_id = ${runId}`,
      ]) {
        await expect(sql.begin(statement)).rejects.toMatchObject({
          code: '23514',
          constraint_name: 'family_invocation_authority_immutable',
        });
      }
      await sql`
        UPDATE family_runtime_invocations
        SET state = 'dispatching', requested_at = '2026-08-29T01:00:00.000Z',
          uncertain_until = '2026-08-29T01:05:00.000Z'
        WHERE run_id = ${runId}
      `;
      await expect(sql`
        UPDATE family_runtime_invocations
        SET state = 'prepared', requested_at = NULL, uncertain_until = NULL
        WHERE run_id = ${runId}
      `).rejects.toMatchObject({
        code: '23514',
        constraint_name: 'family_invocation_authority_immutable',
      });
    });
  }, 30_000);
});
