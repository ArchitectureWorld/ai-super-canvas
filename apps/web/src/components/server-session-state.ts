export interface BrowserRunEvent {
  sequence: number;
  eventType: string;
  payload: unknown;
  occurredAt: string;
}

export interface BrowserRunEventPage {
  events: BrowserRunEvent[];
  nextAfter: number;
  terminal: null | {
    status: 'succeeded' | 'failed' | 'cancelled';
  };
}

export interface SelectableFamilyAgent {
  agentRef: string;
  status: 'available' | 'unavailable' | 'disabled';
}

export const RESULT_UNCERTAIN_GUIDANCE =
  '上次调用结果仍不确定。为避免重复执行，不能继续此会话；你可以明确新建一个 Canvas 会话，旧请求不会重放。';
export const RESULT_UNAVAILABLE_STATUS = '回复未恢复，会话可继续。';
export const FAMILY_RETRY_AVAILABLE_GUIDANCE =
  'Family AI 未找到上次请求记录。你可以确认重试完全相同的请求；Canvas 不会从浏览器重新发送提示词。';

export function blocksFamilySessionTurns(input: {
  gaps: readonly unknown[];
  reconciliationState: null | { kind: string; message?: string };
}): boolean {
  return input.reconciliationState?.kind === 'family-result-uncertain' || input.reconciliationState?.kind === 'family-recovery-available';
}

export function describeFamilySessionAvailability(input: {
  reconciliationState: null | { kind: string; message?: string };
  resultUnavailableSource:
    | null
    | 'persisted-gap'
    | 'run-event'
    | 'direct-response';
}): { blocksTurns: boolean; status: string | null } {
  const blocksTurns = blocksFamilySessionTurns({
    gaps: [],
    reconciliationState: input.reconciliationState,
  });
  if(input.reconciliationState?.kind === 'family-recovery-available') return {blocksTurns,status:'可恢复已保存的回复'};
  if (blocksTurns) return { blocksTurns, status: '上次结果仍不确定' };
  if (input.reconciliationState?.kind === 'family-retry-available') {
    return { blocksTurns, status: '可确认重试上次请求' };
  }
  return {
    blocksTurns,
    status: input.resultUnavailableSource === null
      ? null
      : RESULT_UNAVAILABLE_STATUS,
  };
}

export function canCreateFamilySession(input: {
  agents: SelectableFamilyAgent[];
  selectedAgentRef: string;
  busy: boolean;
}): boolean {
  if (input.busy || !input.selectedAgentRef) return false;
  return input.agents.some((agent) => (
    agent.agentRef === input.selectedAgentRef && agent.status === 'available'
  ));
}

export function nextStableCommandId(
  current: string | null,
  generate: () => string,
): string {
  return current ?? generate();
}

export function isResultUnavailableEvent(event: BrowserRunEvent): boolean {
  return event.eventType === 'run.result_unavailable'
    && typeof event.payload === 'object'
    && event.payload !== null
    && (event.payload as { status?: unknown }).status === 'result_unavailable';
}

export function mergeRunEventPage(
  current: BrowserRunEvent[],
  currentAfter: number,
  page: BrowserRunEventPage,
): BrowserRunEventPage {
  const greatestPageSequence = page.events.reduce(
    (greatest, item) => Math.max(greatest, item.sequence),
    currentAfter,
  );
  if (
    page.nextAfter < currentAfter
    || page.nextAfter < greatestPageSequence
  ) {
    throw new Error('Run event cursor regressed');
  }

  const bySequence = new Map(
    current.map((item) => [item.sequence, item]),
  );
  for (const item of page.events) {
    if (!bySequence.has(item.sequence)) bySequence.set(item.sequence, item);
  }

  return {
    events: [...bySequence.values()].sort(
      (left, right) => left.sequence - right.sequence,
    ),
    nextAfter: page.nextAfter,
    terminal: page.terminal,
  };
}

export function canSubmitSessionMessage(input: {
  busy: boolean;
  content: string;
  hasActiveRun: boolean;
  hasReconciliation: boolean;
  runtimeAvailability: 'available' | 'unavailable';
}): boolean {
  const content = input.content.trim();
  return (
    !input.busy
    && !input.hasActiveRun
    && !input.hasReconciliation
    && input.runtimeAvailability === 'available'
    && content.length > 0
    && content.length <= 12_000
  );
}
