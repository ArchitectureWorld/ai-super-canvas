import { randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import { createPostgresControlPlaneRepository } from '../repositories/postgres-control-plane-repository';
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

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for transcript migration integration tests');
}

assertDisposableTestDatabase(databaseUrl);

const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url));

async function createLegacyMigrationsFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'canvas-transcript-migrations-'));
  try {
    const metaFolder = join(folder, 'meta');
    await mkdir(metaFolder);

    const journal = JSON.parse(
      await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
    ) as MigrationJournal;
    const legacyEntries = journal.entries.filter(({ idx }) => idx <= 7);
    if (
      legacyEntries.length !== 8
      || legacyEntries.at(-1)?.tag !== '0007_motionless_black_queen'
    ) {
      throw new Error('Expected the legacy migration chain to end at 0007');
    }

    await Promise.all(
      legacyEntries.map(({ tag }) =>
        copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
      ),
    );
    await writeFile(
      join(metaFolder, '_journal.json'),
      `${JSON.stringify({ ...journal, entries: legacyEntries }, null, 2)}\n`,
    );

    return folder;
  } catch (error) {
    try {
      await rm(folder, { force: true, recursive: true });
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Failed to prepare and clean the legacy migrations folder',
      );
    }
    throw error;
  }
}

async function runCleanupOperations(
  operations: readonly (() => Promise<unknown>)[],
): Promise<void> {
  const errors: unknown[] = [];

  for (const operation of operations) {
    try {
      await operation();
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(
      errors,
      'Failed to clean transcript migration test resources',
    );
  }
}

describe('transcript_version migration', () => {
  it('upgrades legacy message frontiers without lowering empty or advanced Sessions', async () => {
    const databaseName =
      `canvas_s1_upgrade_${randomUUID().replaceAll('-', '')}`;
    const temporaryDatabaseUrl = new URL(databaseUrl);
    temporaryDatabaseUrl.pathname = `/${databaseName}`;
    const adminSql = postgres(databaseUrl, { max: 1 });
    let legacyMigrationsFolder: string | undefined;
    let databaseCreated = false;
    let upgradeSql: ReturnType<typeof postgres> | undefined;
    let repository:
      | ReturnType<typeof createPostgresControlPlaneRepository>
      | undefined;

    try {
      if (!/^canvas_s1_upgrade_[0-9a-f]{32}$/.test(databaseName)) {
        throw new Error('Unsafe temporary database name');
      }
      legacyMigrationsFolder = await createLegacyMigrationsFolder();
      await adminSql.unsafe(`CREATE DATABASE "${databaseName}"`);
      databaseCreated = true;
      upgradeSql = postgres(temporaryDatabaseUrl.toString(), { max: 2 });
      await migrate(drizzle(upgradeSql), {
        migrationsFolder: legacyMigrationsFolder,
      });
      // Seed the actual 0007 schema directly; current authorization APIs only
      // run after the real migration, so no future guard tables are fabricated.
      const fixture={accountId:randomUUID(),agentId:randomUUID(),agentBindingId:randomUUID(),workspaceId:randomUUID(),workflowId:randomUUID(),modelId:randomUUID(),authSubject:`local:transcript-upgrade:${databaseName}`};
      const actor={accountId:fixture.accountId,authSubject:fixture.authSubject};
      await upgradeSql.begin(async tx=>{
        await tx`INSERT INTO accounts(id,auth_subject,display_name) VALUES(${fixture.accountId},${fixture.authSubject},'Transcript migration owner')`;
        await tx`INSERT INTO agents(id,owner_account_id,name,default_model_key) VALUES(${fixture.agentId},${fixture.accountId},'Historical Fake','deterministic-v1')`;
        await tx`UPDATE accounts SET default_agent_id=${fixture.agentId} WHERE id=${fixture.accountId}`;
        await tx`INSERT INTO agent_bindings(id,agent_id,runtime_kind,isolation_key,status,is_primary) VALUES(${fixture.agentBindingId},${fixture.agentId},'fake','historical-transcript-fixture','ready',true)`;
        await tx`INSERT INTO workspaces(id,owner_account_id,name) VALUES(${fixture.workspaceId},${fixture.accountId},'Historical workspace')`;
        await tx`INSERT INTO workspace_members(workspace_id,account_id,role) VALUES(${fixture.workspaceId},${fixture.accountId},'owner')`;
        await tx`INSERT INTO workflows(id,workspace_id,title,created_by_account_id) VALUES(${fixture.workflowId},${fixture.workspaceId},'Historical workflow',${fixture.accountId})`;
        await tx`INSERT INTO model_catalog_entries(id,runtime_kind,provider_key,model_key,display_name,availability,discovery_source,observed_at) VALUES(${fixture.modelId},'fake','fake','deterministic-v1','Historical deterministic','available','isolated-migration-fixture',now())`;
      });
      const createSession=async(title:string)=>{const sessionId=randomUUID();await upgradeSql!.begin(async tx=>{
        await tx`INSERT INTO sessions(id,workflow_id,agent_binding_id,status,created_by_account_id) VALUES(${sessionId},${fixture.workflowId},${fixture.agentBindingId},'active',${fixture.accountId})`;
        await tx`INSERT INTO session_nodes(id,workflow_id,session_id,title,node_kind,growth_state) VALUES(${randomUUID()},${fixture.workflowId},${sessionId},${title},'mainline','active')`;
        await tx`INSERT INTO session_config_revisions(id,session_id,version,model_entry_id,tool_policy,context_policy,created_by_account_id) VALUES(${randomUUID()},${sessionId},1,${fixture.modelId},${JSON.stringify({allowedToolKeys:[],deniedToolKeys:[],approvalRequiredToolKeys:[]})}::jsonb,'{}'::jsonb,${fixture.accountId})`;
      });return {sessionId};};
      const legacySession=await createSession('Legacy transcript');const emptySession=await createSession('Empty transcript');const advancedSession=await createSession('Advanced transcript counter');
      await upgradeSql`INSERT INTO session_runtime_refs(id,session_id,agent_binding_id,external_session_ref,runtime_version,is_primary,status,metadata) VALUES(${randomUUID()},${legacySession.sessionId},${fixture.agentBindingId},${`fake-session:${legacySession.sessionId}`},'deterministic-v1',true,'active',${JSON.stringify({historyDigest:'sha256:legacy-transcript',fixture:'transcript-version-upgrade'})}::jsonb)`;

      const appendLegacyMessage = async (
        sessionId: string,
        content: string,
      ): Promise<void> => {
        await upgradeSql!`
          INSERT INTO messages (
            id, workflow_id, session_id, ordinal, role,
            actor_account_id, content, status
          )
          SELECT
            ${randomUUID()}, ${fixture.workflowId}, ${sessionId},
            (COALESCE(MAX(ordinal), -1) + 1)::integer, 'user',
            ${fixture.accountId}, jsonb_build_object('text', ${content}::text), 'completed'
          FROM messages
          WHERE session_id = ${sessionId}
        `;
      };

      await appendLegacyMessage(legacySession.sessionId, 'legacy zero');
      await appendLegacyMessage(legacySession.sessionId, 'legacy one');
      await appendLegacyMessage(advancedSession.sessionId, 'advanced zero');
      await upgradeSql`
        UPDATE sessions
        SET transcript_version = 7
        WHERE id = ${advancedSession.sessionId}
      `;

      const loadCounters = async () => {
        const rows = await upgradeSql!<{
          id: string;
          transcript_version: number;
        }[]>`
          SELECT id, transcript_version
          FROM sessions
          WHERE id IN (
            ${legacySession.sessionId},
            ${emptySession.sessionId},
            ${advancedSession.sessionId}
          )
        `;
        return Object.fromEntries(
          rows.map(({ id, transcript_version }) => [id, transcript_version]),
        );
      };

      expect(await loadCounters()).toEqual({
        [legacySession.sessionId]: 0,
        [emptySession.sessionId]: 0,
        [advancedSession.sessionId]: 7,
      });

      await migrate(drizzle(upgradeSql), { migrationsFolder });
      repository=createPostgresControlPlaneRepository(temporaryDatabaseUrl.toString());

      expect(await loadCounters()).toEqual({
        [legacySession.sessionId]: 2,
        [emptySession.sessionId]: 0,
        [advancedSession.sessionId]: 7,
      });

      const prepared = await repository.prepareRun({
        actor,
        commandId: randomUUID(),
        idempotencyKey: `run:${randomUUID()}`,
        sessionId: legacySession.sessionId,
        content: 'first message after upgrade',
      });
      const [writeState] = await upgradeSql<{
        ordinal: number;
        transcript_version: number;
      }[]>`
        SELECT message.ordinal::integer AS ordinal, session.transcript_version
        FROM messages AS message
        JOIN sessions AS session ON session.id = message.session_id
        WHERE message.id = ${prepared.prompt.canvasMessageId}
      `;
      expect(writeState).toEqual({
        ordinal: 2,
        transcript_version: 3,
      });

      await migrate(drizzle(upgradeSql), { migrationsFolder });
      expect(await loadCounters()).toEqual({
        [legacySession.sessionId]: 3,
        [emptySession.sessionId]: 0,
        [advancedSession.sessionId]: 7,
      });
    } finally {
      await runCleanupOperations([
        async () => {
          if (repository) await repository.close();
        },
        async () => {
          if (upgradeSql) await upgradeSql.end();
        },
        async () => {
          if (databaseCreated) {
            await adminSql.unsafe(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
          }
        },
        async () => {
          await adminSql.end();
        },
        async () => {
          if (legacyMigrationsFolder) {
            await rm(legacyMigrationsFolder, { force: true, recursive: true });
          }
        },
      ]);
    }
  }, 120_000);
});
