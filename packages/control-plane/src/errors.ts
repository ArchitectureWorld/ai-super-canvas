export type ControlPlaneApplicationErrorCode =
  | 'command_persistence_unconfirmed'
  | 'command_requires_reconciliation'
  | 'runtime_operation_failed'
  | 'runtime_session_unavailable'
  | 'family_result_uncertain'
  | 'family_retry_not_available';

export class ControlPlaneApplicationError extends Error {
  constructor(
    readonly code: ControlPlaneApplicationErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly commandReceiptId?: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ControlPlaneApplicationError';
  }
}

export function commandPersistenceUnconfirmed(
  commandReceiptId: string,
): ControlPlaneApplicationError {
  return new ControlPlaneApplicationError(
    'command_persistence_unconfirmed',
    'Runtime command persistence could not be confirmed',
    true,
    commandReceiptId,
  );
}

export function commandRequiresReconciliation(
  commandReceiptId: string,
  cause?: unknown,
): ControlPlaneApplicationError {
  return new ControlPlaneApplicationError(
    'command_requires_reconciliation',
    'Runtime command requires reconciliation',
    true,
    commandReceiptId,
    { cause },
  );
}

export function runtimeOperationFailed(
  commandReceiptId: string,
  retryable: boolean,
  cause?: unknown,
): ControlPlaneApplicationError {
  return new ControlPlaneApplicationError(
    'runtime_operation_failed',
    'Runtime operation failed',
    retryable,
    commandReceiptId,
    { cause },
  );
}

export function runtimeSessionUnavailable(
  commandReceiptId?: string,
  cause?: unknown,
): ControlPlaneApplicationError {
  return new ControlPlaneApplicationError(
    'runtime_session_unavailable',
    'Runtime Session is unavailable; create a new test Session',
    false,
    commandReceiptId,
    { cause },
  );
}

export function familyResultUncertain(
  commandReceiptId: string,
): ControlPlaneApplicationError {
  return new ControlPlaneApplicationError(
    'family_result_uncertain',
    'Family Run result remains uncertain',
    false,
    commandReceiptId,
  );
}

export function familyRetryNotAvailable(): ControlPlaneApplicationError {
  return new ControlPlaneApplicationError(
    'family_retry_not_available',
    'Confirmed Family retry is not available',
    false,
  );
}
