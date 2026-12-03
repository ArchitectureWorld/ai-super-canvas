import { describe, expect, it } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';

import * as executionSchema from './execution';

import {
  accounts,
  agentAuthority,
  agentAccessGrants,
  agentBindings,
  agentGrantSource,
  agents,
  bindingStatus,
  bootstrapReceipts,
  branchAnchors,
  commandReceipts,
  contextRefs,
  contextScope,
  contextVisibility,
  domainEvents,
  familyWorkflowIntegrations,
  familyCanvasSpaces,
  familyInvocationState,
  familyRuntimeInvocations,
  familyRuntimeSessions,
  familyRuntimeSessionState,
  growthState,
  messageRole,
  messages,
  modelCatalogEntries,
  runEvents,
  runStatus,
  runs,
  runtimeCompensations,
  runtimeKind,
  sessionConfigRevisions,
  sessionEdgeKind,
  sessionEdges,
  sessionNodes,
  sessionRuntimeRefs,
  sessionTranscriptGaps,
  sessionStatus,
  sessions,
  toolApprovalDecisions,
  toolGrantEffect,
  toolGrantScope,
  toolGrants,
  transcriptGapKind,
  trunkRevisions,
  workflowStatus,
  workflows,
  workspaceMembers,
  workspaces,
} from './index';

describe('control-plane schema exports', () => {
  it('exports every S1 aggregate table', () => {
    expect([
      accounts,
      agents,
      agentAccessGrants,
      agentBindings,
      workspaces,
      workflows,
      trunkRevisions,
      branchAnchors,
      bootstrapReceipts,
      sessions,
      sessionNodes,
      sessionEdges,
      sessionRuntimeRefs,
      modelCatalogEntries,
      sessionConfigRevisions,
      messages,
      runs,
      commandReceipts,
      runEvents,
      toolGrants,
      toolApprovalDecisions,
      contextRefs,
      domainEvents,
      familyWorkflowIntegrations,
      runtimeCompensations,
      workspaceMembers,
      familyCanvasSpaces,
      familyRuntimeSessions,
      familyRuntimeInvocations,
      sessionTranscriptGaps,
    ]).toHaveLength(30);
  });

  it('exports the complete S1 enum catalog', () => {
    expect([
      runtimeKind,
      bindingStatus,
      workflowStatus,
      sessionStatus,
      growthState,
      sessionEdgeKind,
      runStatus,
      messageRole,
      toolGrantEffect,
      toolGrantScope,
      contextScope,
      contextVisibility,
      agentAuthority,
      agentGrantSource,
      familyRuntimeSessionState,
      familyInvocationState,
      transcriptGapKind,
    ]).toHaveLength(17);
    expect(runtimeKind.enumValues).toEqual([
      'fake',
      'hermes-acp',
      'letta',
      'langgraph',
      'canvas-native',
      'family-federation',
    ]);
    expect(runStatus.enumValues).toContain('result_unavailable');
  });

  it('persists byte-comparable command payloads and Runtime attach metadata', () => {
    const commandColumns = getTableColumns(commandReceipts);
    const bootstrapColumns = getTableColumns(bootstrapReceipts);
    const runtimeRefColumns = getTableColumns(sessionRuntimeRefs);
    const compensationColumns = getTableColumns(runtimeCompensations);

    expect(commandColumns).toHaveProperty('payloadCanonical');
    expect(commandColumns).toHaveProperty('externalLookupMetadata');
    expect(bootstrapColumns).toHaveProperty('payloadCanonical');
    expect(runtimeRefColumns).toHaveProperty('runtimeVersion');
    expect(compensationColumns).toHaveProperty('resolutionEvidence');
    expect(compensationColumns).toHaveProperty('resolvedAt');
  });

  it('declares the complete nullable Family Person projection contract', () => {
    const accountColumns = getTableColumns(accounts);
    const accountConfig = getTableConfig(accounts);

    expect(accountColumns).toMatchObject({
      familyPersonRef: { name: 'family_person_ref', notNull: false },
      familyRef: { name: 'family_ref', notNull: false },
      familyDisplayName: { name: 'family_display_name', notNull: false },
      familyRole: { name: 'family_role', notNull: false },
      familyContextVersion: { name: 'family_context_version', notNull: false },
      familyStatus: { name: 'family_status', notNull: false },
    });
    expect(accountConfig.indexes.map((index) => index.config.name)).toContain(
      'accounts_family_person_ref_unique',
    );
    expect(accountConfig.checks.map((constraint) => constraint.name)).toContain(
      'accounts_family_projection_complete',
    );
  });

  it('declares immutable Runtime input snapshots on Runs', () => {
    const runColumns = getTableColumns(runs);
    const foreignKeyNames = getTableConfig(runs)
      .foreignKeys
      .map((foreignKey) => foreignKey.getName());

    expect(runColumns).toHaveProperty('runtimeSessionRefId');
    expect(runColumns).toHaveProperty('runtimeBindingSnapshot');
    expect(runColumns).toHaveProperty('runtimeSessionExternalRef');
    expect(runColumns).toHaveProperty('expectedHistoryDigest');
    expect(runColumns.runtimeSessionRefId.notNull).toBe(false);
    expect(runColumns.runtimeSessionExternalRef.notNull).toBe(false);
    expect(runColumns.expectedHistoryDigest.notNull).toBe(false);
    expect(getTableConfig(runs).checks.map((constraint) => constraint.name)).toContain(
      'runs_runtime_session_ref_pair',
    );
    expect(foreignKeyNames).toContain('runs_runtime_session_ref_fk');
  });

  it('declares Family-owned Agent projections without a local grantor', () => {
    const agentColumns = getTableColumns(agents);
    const grantColumns = getTableColumns(agentAccessGrants);
    const bindingChecks = getTableConfig(agentBindings).checks.map(({ name }) => name);

    expect(agentColumns).toMatchObject({
      ownerAccountId: { name: 'owner_account_id', notNull: false },
      authority: { name: 'authority', notNull: true },
    });
    expect(getTableConfig(agents).checks.map(({ name }) => name)).toContain(
      'agents_authority_owner_check',
    );
    expect(grantColumns).toMatchObject({
      grantedByAccountId: { name: 'granted_by_account_id', notNull: false },
      source: { name: 'source', notNull: true },
      familyServiceRef: { name: 'family_service_ref', notNull: false },
      familyAssignmentVersion: { name: 'family_assignment_version', notNull: false },
      familyContextVersion: { name: 'family_context_version', notNull: false },
      validatedAt: { name: 'validated_at', notNull: false },
    });
    expect(getTableConfig(agentAccessGrants).checks.map(({ name }) => name)).toContain(
      'agent_access_grants_source_check',
    );
    expect(bindingChecks).toContain('agent_bindings_family_runtime_check');
  });

  it('declares exact lazy Family Session invocation and transcript-gap state', () => {
    const runtimeRefIndexes = getTableConfig(sessionRuntimeRefs).indexes
      .map((index) => index.config.name);
    const invocationColumns = getTableColumns(familyRuntimeInvocations);
    const invocationConfig = getTableConfig(familyRuntimeInvocations);
    const receiptConfig = getTableConfig(commandReceipts);

    expect(runtimeRefIndexes).toContain('session_runtime_external_ref_unique');
    expect(getTableColumns(familyCanvasSpaces)).toMatchObject({
      accountId: { name: 'account_id', notNull: true },
      workspaceId: { name: 'workspace_id', notNull: true },
      workflowId: { name: 'workflow_id', notNull: true },
    });
    expect(getTableColumns(familyRuntimeSessions)).toMatchObject({
      sessionId: { name: 'session_id', notNull: true },
      state: { name: 'state', notNull: true },
      externalSessionRef: { name: 'external_session_ref', notNull: false },
    });
    expect(getTableConfig(familyRuntimeSessions).checks.map(({ name }) => name))
      .toEqual(expect.arrayContaining([
        'family_runtime_sessions_scope_check',
        'family_runtime_sessions_state_check',
      ]));
    expect(invocationColumns).toMatchObject({
      requestedAt: { name: 'requested_at', notNull: false },
      uncertainUntil: { name: 'uncertain_until', notNull: false },
      requestedExternalSessionRef: {
        name: 'requested_external_session_ref',
        notNull: false,
      },
      resultExternalSessionRef: {
        name: 'result_external_session_ref',
        notNull: false,
      },
    });
    expect(invocationConfig.checks.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'family_runtime_invocations_scope_check',
        'family_runtime_invocations_timeout_check',
        'family_runtime_invocations_state_check',
        'family_runtime_invocations_external_ref_check',
      ]),
    );
    expect(invocationConfig.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'family_runtime_invocations_state_uncertain_idx',
        'family_runtime_invocations_session_created_idx',
      ]),
    );
    expect(receiptConfig.uniqueConstraints.map(({ name }) => name)).toContain(
      'command_receipts_id_result_unique',
    );
    expect(executionSchema).toHaveProperty(
      'familyRuntimeInvocationsReceiptRunForeignKeySql',
      'CONSTRAINT "family_runtime_invocations_receipt_run_fk" '
        + 'FOREIGN KEY("command_receipt_id", "run_id") '
        + 'REFERENCES public."command_receipts"("id", "result_id") '
        + 'DEFERRABLE INITIALLY DEFERRED',
    );
    expect(getTableColumns(sessionTranscriptGaps)).toMatchObject({
      sessionId: { name: 'session_id', notNull: true },
      runId: { name: 'run_id', notNull: true },
      kind: { name: 'kind', notNull: true },
    });
  });

  it('uses explicit PostgreSQL-safe names for SessionConfigRevision foreign keys', () => {
    const foreignKeyNames = getTableConfig(sessionConfigRevisions)
      .foreignKeys
      .map((foreignKey) => foreignKey.getName());

    expect(foreignKeyNames).toContain('session_config_model_entry_fk');
    expect(foreignKeyNames.every((name) => name.length <= 63)).toBe(true);
  });

  it('declares scope-specific indexes for authorized ContextRef loading', () => {
    const indexNames = getTableConfig(contextRefs).indexes
      .map((index) => index.config.name)
      .sort();

    expect(indexNames).toEqual([
      'context_refs_account_authorized_idx',
      'context_refs_agent_authorized_idx',
      'context_refs_session_authorized_idx',
      'context_refs_workflow_authorized_idx',
    ]);
  });
});
