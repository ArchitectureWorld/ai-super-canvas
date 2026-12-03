import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import {
  agentAuthority,
  agentGrantSource,
  bindingStatus,
  runtimeKind,
} from './enums';

const timestampColumns = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey(),
    authSubject: text('auth_subject').notNull().unique(),
    email: text('email'),
    displayName: text('display_name').notNull(),
    defaultAgentId: uuid('default_agent_id'),
    familyPersonRef: text('family_person_ref'),
    familyRef: text('family_ref'),
    familyDisplayName: text('family_display_name'),
    familyRole: text('family_role'),
    familyContextVersion: bigint('family_context_version', { mode: 'number' }),
    familyStatus: text('family_status'),
    ...timestampColumns(),
  },
  (table) => [
    uniqueIndex('accounts_email_lower_unique')
      .on(sql`lower(${table.email})`)
      .where(sql`${table.email} IS NOT NULL`),
    uniqueIndex('accounts_family_person_ref_unique')
      .on(table.familyPersonRef)
      .where(sql`${table.familyPersonRef} IS NOT NULL`),
    check(
      'accounts_family_projection_complete',
      sql`(
        (
          ${table.familyPersonRef} IS NULL
          AND ${table.familyRef} IS NULL
          AND ${table.familyDisplayName} IS NULL
          AND ${table.familyRole} IS NULL
          AND ${table.familyContextVersion} IS NULL
          AND ${table.familyStatus} IS NULL
        )
        OR
        (
          ${table.familyPersonRef} IS NOT NULL
          AND ${table.familyRef} IS NOT NULL
          AND ${table.familyDisplayName} IS NOT NULL
          AND ${table.familyRole} IS NOT NULL
          AND ${table.familyContextVersion} IS NOT NULL
          AND ${table.familyStatus} = 'active'
          AND ${table.familyContextVersion} > 0
          AND ${table.familyContextVersion} <= 9007199254740991
        )
      )`,
    ),
  ],
);

export const agents = pgTable(
  'agents',
  {
    id: uuid('id').primaryKey(),
    ownerAccountId: uuid('owner_account_id')
      .references(() => accounts.id),
    authority: agentAuthority('authority').notNull().default('local'),
    name: text('name').notNull(),
    status: text('status').notNull().default('active'),
    defaultModelKey: text('default_model_key'),
    memoryPolicy: jsonb('memory_policy').notNull().default({}),
    ...timestampColumns(),
  },
  (table) => [
    check('agents_status_check', sql`${table.status} IN ('active', 'disabled', 'archived')`),
    check(
      'agents_authority_owner_check',
      sql`(
        ${table.authority} = 'local' AND ${table.ownerAccountId} IS NOT NULL
      ) OR (
        ${table.authority} = 'family' AND ${table.ownerAccountId} IS NULL
      )`,
    ),
    index('agents_owner_status_idx').on(table.ownerAccountId, table.status),
    unique('agents_owner_id_unique').on(table.ownerAccountId, table.id),
  ],
);

export const agentAccessGrants = pgTable(
  'agent_access_grants',
  {
    id: uuid('id').primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    role: text('role').notNull(),
    grantedByAccountId: uuid('granted_by_account_id')
      .references(() => accounts.id),
    source: agentGrantSource('source').notNull().default('local'),
    familyServiceRef: text('family_service_ref'),
    familyAssignmentVersion: bigint('family_assignment_version', { mode: 'number' }),
    familyContextVersion: bigint('family_context_version', { mode: 'number' }),
    validatedAt: timestamp('validated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    check('agent_access_grants_role_check', sql`${table.role} IN ('use', 'admin')`),
    check(
      'agent_access_grants_source_check',
      sql`(
        ${table.source} = 'local'
        AND ${table.grantedByAccountId} IS NOT NULL
        AND ${table.familyServiceRef} IS NULL
        AND ${table.familyAssignmentVersion} IS NULL
        AND ${table.familyContextVersion} IS NULL
        AND ${table.validatedAt} IS NULL
      ) OR (
        ${table.source} = 'family'
        AND ${table.grantedByAccountId} IS NULL
        AND ${table.familyServiceRef} IS NOT NULL
        AND ${table.familyServiceRef} ~ '^service:[a-z0-9][a-z0-9._:-]{1,126}$'
        AND ${table.familyAssignmentVersion} IS NOT NULL
        AND ${table.familyAssignmentVersion} BETWEEN 1 AND 9007199254740991
        AND ${table.familyContextVersion} IS NOT NULL
        AND ${table.familyContextVersion} BETWEEN 1 AND 9007199254740991
        AND ${table.validatedAt} IS NOT NULL
      )`,
    ),
    uniqueIndex('agent_access_active_unique')
      .on(table.agentId, table.accountId)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

export const agentBindings = pgTable(
  'agent_bindings',
  {
    id: uuid('id').primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    runtimeKind: runtimeKind('runtime_kind').notNull(),
    externalAgentRef: text('external_agent_ref'),
    isolationKey: text('isolation_key').notNull(),
    endpointRef: text('endpoint_ref'),
    secretRef: text('secret_ref'),
    runtimeVersion: text('runtime_version'),
    capabilities: jsonb('capabilities').notNull().default({}),
    status: bindingStatus('status').notNull().default('provisioning'),
    isPrimary: boolean('is_primary').notNull().default(false),
    ...timestampColumns(),
  },
  (table) => [
    index('agent_bindings_agent_status_idx').on(table.agentId, table.status),
    check(
      'agent_bindings_family_runtime_check',
      sql`${table.runtimeKind} <> 'family-federation' OR (
        ${table.externalAgentRef} IS NOT NULL
        AND ${table.externalAgentRef} ~ '^agent:[a-z0-9][a-z0-9._:-]{1,126}$'
        AND ${table.endpointRef} IS NULL
        AND ${table.secretRef} IS NULL
        AND ${table.isolationKey} = ('family-agent:' || ${table.externalAgentRef})
      )`,
    ),
    uniqueIndex('agent_bindings_primary_unique')
      .on(table.agentId)
      .where(sql`${table.isPrimary} = true AND ${table.status} IN ('ready', 'degraded')`),
    uniqueIndex('agent_bindings_external_unique')
      .on(table.runtimeKind, table.externalAgentRef)
      .where(sql`${table.externalAgentRef} IS NOT NULL AND ${table.status} <> 'disabled'`),
    uniqueIndex('agent_bindings_isolation_unique')
      .on(table.runtimeKind, table.isolationKey)
      .where(sql`${table.status} <> 'disabled'`),
  ],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey(),
    ownerAccountId: uuid('owner_account_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    ...timestampColumns(),
  },
  (table) => [
    index('workspaces_owner_updated_idx').on(
      table.ownerAccountId,
      table.updatedAt.desc(),
    ),
  ],
);

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'workspace_members_pk',
      columns: [table.workspaceId, table.accountId],
    }),
    check(
      'workspace_members_role_check',
      sql`${table.role} IN ('owner', 'editor', 'runner', 'viewer')`,
    ),
  ],
);
