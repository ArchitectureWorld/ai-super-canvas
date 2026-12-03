export const DB_PACKAGE_NAME = '@ai-super-canvas/db' as const;

export function requireDatabaseUrl(
  value: string | undefined = process.env.DATABASE_URL,
): string {
  if (!value) {
    throw new Error('DATABASE_URL is required');
  }

  return value;
}

export * from './repositories/control-plane-repository';
export * from './repositories/control-plane-run-types';
export * from './repositories/run-lifecycle-types';
export * from './repositories/postgres-control-plane-repository';
export * from './repositories/process-source-repository';

export * from './repositories/process-access-repository';

// Reuse the existing DB dependency for isolated server integration composition.
export { default as createProcessSql } from 'postgres';

export * from "./repositories/workbench-repository";

export * from './repositories/canvas-proposal-repository';
export * from './repositories/canvas-event-repository';

export * from './repositories/runtime-lifecycle-types';

export * from './repositories/shared-project-repository';

export * from './repositories/code-source-repository';

export * from './repositories/document-import-repository';
