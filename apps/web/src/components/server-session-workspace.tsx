'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';

import {
  ControlPlaneClientError,
  getFamilyWorkflowSource,
  getRunEvents,
  getSessionTranscript,
  retryFamilyRun,
  startSessionRun,
  type FamilyWorkflowSource,
  type SessionMessage,
  type SessionTranscript,
} from '@/lib/control-plane-client';
import { secureRandomUuid } from '@/lib/browser-random';

import {
  canSubmitSessionMessage,
  blocksFamilySessionTurns,
  describeFamilySessionAvailability,
  isResultUnavailableEvent,
  mergeRunEventPage,
  RESULT_UNCERTAIN_GUIDANCE,
  FAMILY_RETRY_AVAILABLE_GUIDANCE,
  type BrowserRunEvent,
} from './server-session-state';
import styles from './server-session-workspace.module.css';

interface PendingSend {
  commandId: string;
  content: string;
  idempotencyKey: string;
}

function safeError(reason: unknown): string {
  return reason instanceof ControlPlaneClientError
    ? reason.message
    : '操作未完成，请刷新会话后重试。';
}

function displayContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object' && 'text' in content) {
    const text = (content as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '[结构化消息]';
}

function roleLabel(role: SessionMessage['role']): string {
  if (role === 'user') return '你';
  if (role === 'assistant') return 'Family Agent';
  if (role === 'system') return '系统';
  return '工具结果';
}

function terminalLabel(status: 'succeeded' | 'failed' | 'cancelled'): string {
  if (status === 'succeeded') return '回复已保存';
  if (status === 'cancelled') return '本次请求已取消';
  return '本次请求未完成';
}

function activeRunLabel(status: string | undefined): string {
  if (!status) return '暂无进行中的请求';
  if (status === 'queued') return '等待 Agent 处理';
  if (status === 'running') return 'Agent 正在处理';
  if (status === 'reconciling') return '正在确认上次结果';
  return '正在处理';
}

function eventLabel(eventType: string): string {
  if (eventType.includes('completed')) return '回复完成';
  if (eventType.includes('failed')) return '请求未完成';
  if (eventType.includes('result_unavailable')) return '结果暂时无法确认';
  if (eventType.includes('message')) return '收到回复进展';
  return '处理进展已更新';
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

export function ServerSessionWorkspace({ sessionId }: { sessionId: string }) {
  const [transcript, setTranscript] = useState<SessionTranscript | null>(null);
  const [events, setEvents] = useState<BrowserRunEvent[]>([]);
  const [content, setContent] = useState('');
  const [status, setStatus] = useState('正在恢复会话');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [polling, setPolling] = useState(false);
  const [familySource, setFamilySource] = useState<FamilyWorkflowSource | null>(null);
  const [pendingSend, setPendingSend] = useState<PendingSend | null>(null);
  const pollingGeneration = useRef(0);
  const resumedRunIds = useRef(new Set<string>());

  const refreshTranscript = useCallback(async () => {
    const next = await getSessionTranscript(sessionId);
    if (next.sessionId !== sessionId) {
      throw new Error('Session scope mismatch');
    }
    setTranscript(next);
    return next;
  }, [sessionId]);

  const stopPolling = useCallback(() => {
    pollingGeneration.current += 1;
    setPolling(false);
    setBusy(false);
    setStatus('已暂停更新，可随时继续');
  }, []);

  const pollRun = useCallback(async (runId: string) => {
    const generation = pollingGeneration.current + 1;
    pollingGeneration.current = generation;
    setPolling(true);
    setBusy(true);
    setEvents([]);
    setStatus('Agent 正在处理');
    let after = 0;
    let mergedEvents: BrowserRunEvent[] = [];

    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (pollingGeneration.current !== generation) return;
      const page = await getRunEvents({ runId, after });
      const merged = mergeRunEventPage(mergedEvents, after, page);
      mergedEvents = merged.events;
      after = merged.nextAfter;
      setEvents(merged.events);
      const next = await refreshTranscript();
      const persistedGap = next.gaps.some((gap) => gap.runId === runId);
      const resultUnavailableEvent = merged.events.some(isResultUnavailableEvent);
      const availability = describeFamilySessionAvailability({
        reconciliationState: next.reconciliationState,
        resultUnavailableSource: persistedGap
          ? 'persisted-gap'
          : resultUnavailableEvent ? 'run-event' : null,
      });

      if (availability.blocksTurns || availability.status !== null) {
        if (pollingGeneration.current === generation) {
          setPolling(false);
          setBusy(false);
          if (availability.blocksTurns) {
            setPendingSend(null);
            setContent('');
          }
          setStatus(availability.status ?? '处理状态已更新');
        }
        return;
      }

      if (merged.terminal) {
        if (pollingGeneration.current === generation) {
          setPolling(false);
          setBusy(false);
          setStatus(terminalLabel(merged.terminal.status));
        }
        return;
      }
      await sleep(250);
    }
    throw new Error('Polling timeout');
  }, [refreshTranscript]);

  const load = useCallback(async () => {
    setError('');
    setStatus('正在恢复会话');
    try {
      const next = await refreshTranscript();
      const availability = describeFamilySessionAvailability({
        reconciliationState: next.reconciliationState,
        resultUnavailableSource: next.gaps.length > 0 ? 'persisted-gap' : null,
      });
      setStatus(
        availability.status
          ?? (next.activeRun ? activeRunLabel(next.activeRun.status) : '会话已恢复'),
      );
    } catch (reason) {
      setError(safeError(reason));
      setStatus('会话暂时不可用');
    }
  }, [refreshTranscript]);

  useEffect(() => {
    let active = true;
    void getSessionTranscript(sessionId)
      .then((next) => {
        if (!active) return;
        if (next.sessionId !== sessionId) throw new Error('Session scope mismatch');
        setTranscript(next);
        const availability = describeFamilySessionAvailability({
          reconciliationState: next.reconciliationState,
          resultUnavailableSource: next.gaps.length > 0 ? 'persisted-gap' : null,
        });
        setStatus(
          availability.status
            ?? (next.activeRun ? activeRunLabel(next.activeRun.status) : '会话已恢复'),
        );
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setError(safeError(reason));
        setStatus('会话暂时不可用');
      });
    return () => {
      active = false;
      pollingGeneration.current += 1;
    };
  }, [sessionId]);

  useEffect(() => {
    let active = true;
    void getFamilyWorkflowSource(sessionId)
      .then((source) => {
        if (active) setFamilySource(source);
      })
      .catch(() => {
        if (active) setFamilySource(null);
      });
    return () => {
      active = false;
    };
  }, [sessionId]);

  useEffect(() => {
    const runId = transcript?.activeRun?.runId;
    if (
      !runId
      || transcript.runtimeAvailability !== 'available'
      || transcript.reconciliationState
      || resumedRunIds.current.has(runId)
    ) {
      return;
    }
    resumedRunIds.current.add(runId);
    void pollRun(runId).catch((reason: unknown) => {
      setPolling(false);
      setBusy(false);
      setStatus('处理状态暂时无法更新');
      setError(safeError(reason));
    });
  }, [pollRun, transcript]);

  const send = useCallback(async (explicitPending?: PendingSend) => {
    if (!transcript) return;
    const pending = explicitPending ?? pendingSend ?? {
      commandId: secureRandomUuid(),
      idempotencyKey: secureRandomUuid(),
      content,
    };
    if (!pending.content.trim() || pending.content.length > 12_000) return;

    setPendingSend(pending);
    setBusy(true);
    setError('');
    setStatus('正在交给 Agent');
    try {
      const result = await startSessionRun({
        sessionId,
        commandId: pending.commandId,
        idempotencyKey: pending.idempotencyKey,
        content: pending.content,
      });
      if (result.status === 'result_unavailable') {
        setPendingSend(null);
        setContent('');
        setBusy(false);
        const next = await refreshTranscript();
        const availability = describeFamilySessionAvailability({
          reconciliationState: next.reconciliationState,
          resultUnavailableSource: 'direct-response',
        });
        setStatus(availability.status ?? '处理状态已更新');
        return;
      }
      setPendingSend(null);
      setContent('');
      resumedRunIds.current.add(result.runId);
      await pollRun(result.runId);
    } catch (reason) {
      setPolling(false);
      setBusy(false);
      let next: SessionTranscript | null = null;
      try {
        next = await refreshTranscript();
      } catch {
        // The fixed client error below is safe when refresh is also unavailable.
      }
      if (next?.reconciliationState?.kind === 'family-result-uncertain') {
        setPendingSend(null);
        setContent('');
        const availability = describeFamilySessionAvailability({
          reconciliationState: next.reconciliationState,
          resultUnavailableSource: null,
        });
        setStatus(availability.status ?? '上次结果仍不确定');
        return;
      }
      setStatus('发送未完成');
      setError(safeError(reason));
      if (reason instanceof ControlPlaneClientError && !reason.retryable) {
        setPendingSend(null);
      }
    }
  }, [content, pendingSend, pollRun, refreshTranscript, sessionId, transcript]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!transcript) return;
    if (canSubmitSessionMessage({
      busy,
      content,
      hasActiveRun: Boolean(transcript.activeRun),
      hasReconciliation: Boolean(transcript.reconciliationState),
      runtimeAvailability: transcript.runtimeAvailability,
    })) void send();
  };

  const canSend = Boolean(transcript && canSubmitSessionMessage({
    busy,
    content,
    hasActiveRun: Boolean(transcript.activeRun),
    hasReconciliation: Boolean(transcript.reconciliationState),
    runtimeAvailability: transcript.runtimeAvailability,
  }));
  const runtimeBlocked = transcript?.runtimeAvailability === 'unavailable';
  const familyResultUncertain = transcript
    ? blocksFamilySessionTurns(transcript)
    : false;
  const reconciliation = transcript?.reconciliationState;
  const durableRecovery = reconciliation?.kind === 'family-recovery-available';
  const familyRetryAvailable = reconciliation?.kind === 'family-retry-available' || durableRecovery;
  const retryRunId = familyRetryAvailable ? transcript?.activeRun?.runId : undefined;
  const generalBlocked = Boolean(
    runtimeBlocked
    || (reconciliation && !familyResultUncertain && !familyRetryAvailable),
  );

  const retryConfirmedFamilyRun = async () => {
    if (!retryRunId || busy) return;
    setBusy(true);
    setError('');
    setStatus(durableRecovery ? '正在读取已保存的回复' : '正在确认并重试同一请求');
    try {
      await retryFamilyRun({ runId: retryRunId });
      await refreshTranscript();
      setStatus(durableRecovery ? '回复恢复状态已更新' : '重试状态已更新');
    } catch (reason) {
      setError(safeError(reason));
      setStatus(durableRecovery ? '结果查询未完成' : '确认重试未完成');
      await refreshTranscript().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className={styles.page}>
      <div className={styles.shell}>
        <header className={styles.topbar}>
          <Link className={styles.brandLockup} href="/session-alpha" aria-label="新建 Canvas 会话">
            <span className={styles.brandGlyph}>A</span>
            <span>AI Super Canvas</span>
          </Link>
          <Link className={styles.secondaryButton} href="/session-alpha">新建会话</Link>
        </header>

        <section className={styles.hero}>
          <div>
            <p className={styles.eyebrow}>FAMILY AGENT</p>
            <h1>Canvas 会话</h1>
            <p>消息会安全保存。刷新页面后可以继续查看当前会话。</p>
            <p>模型版本：未知，由 Family AI 当前助理配置管理。</p>
            {familySource ? <p className={styles.sourceLine}>来源：Family AI 工作流</p> : null}
          </div>
          <div className={styles.heroStatus} role="status" aria-live="polite">
            <span className={styles.statusDot} />
            {status}
          </div>
        </section>

        {familyResultUncertain ? (
          <section className={styles.warning} role="alert" aria-live="assertive">
            <div>
              <strong>结果仍不确定</strong>
              <p>{RESULT_UNCERTAIN_GUIDANCE}</p>
            </div>
            <Link className={styles.secondaryButton} href="/session-alpha">新建 Canvas 会话</Link>
          </section>
        ) : null}

        {familyRetryAvailable && retryRunId ? (
          <section className={styles.warning} role="alert" aria-live="assertive">
            <div>
              <strong>{durableRecovery ? '查询上次调用结果' : '可以确认重试同一请求'}</strong>
              <p>{durableRecovery ? '读取这次调用已保存的结果，不会再次调用模型。尚未完成时可稍后再查询。' : FAMILY_RETRY_AVAILABLE_GUIDANCE}</p>
            </div>
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={busy}
              onClick={() => void retryConfirmedFamilyRun()}
            >
              {busy ? '正在查询…' : durableRecovery ? '查询上次调用结果' : '确认重试同一请求'}
            </button>
          </section>
        ) : null}

        {generalBlocked ? (
          <section className={styles.warning} role="alert" aria-live="assertive">
            <div>
              <strong>当前会话暂时不能继续</strong>
              <p>历史记录保持不变。请刷新状态，或明确新建一个 Canvas 会话。</p>
            </div>
            <Link className={styles.secondaryButton} href="/session-alpha">新建 Canvas 会话</Link>
          </section>
        ) : null}

        {error ? (
          <section className={styles.errorNotice} role="alert" aria-live="assertive">
            <div>
              <strong>操作未完成</strong>
              <p>{error}</p>
            </div>
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={busy}
              onClick={() => {
                if (pendingSend && !familyResultUncertain) void send(pendingSend);
                else void load();
              }}
            >
              {pendingSend && !familyResultUncertain ? '重试发送' : '刷新会话'}
            </button>
          </section>
        ) : null}

        <div className={styles.workspaceGrid}>
          <section className={styles.conversationPanel} aria-labelledby="transcript-title">
            <div className={styles.panelHeading}>
              <div>
                <p className={styles.eyebrow}>CONVERSATION</p>
                <h2 id="transcript-title">消息时间线</h2>
              </div>
              <span className={styles.countBadge}>{transcript?.messages.length ?? 0} 条</span>
            </div>

            <div className={styles.transcript} aria-live="polite">
              {!transcript ? <p className={styles.empty}>正在读取会话…</p> : null}
              {transcript && transcript.messages.length === 0 && transcript.gaps.length === 0 ? (
                <div className={styles.emptyState}>
                  <strong>从一个明确的问题开始</strong>
                  <p>选择 Agent 后，你可以直接描述希望 Canvas 帮你推进的任务。</p>
                </div>
              ) : null}
              {transcript?.messages.map((message) => (
                <article
                  className={`${styles.message} ${message.role === 'assistant' ? styles.assistantMessage : ''}`}
                  key={message.messageId}
                >
                  <div className={styles.messageMeta}>
                    <strong>{roleLabel(message.role)}</strong>
                    <span>消息 {message.ordinal + 1}</span>
                  </div>
                  <p>{displayContent(message.content)}</p>
                </article>
              ))}
              {transcript?.gaps.map((gap) => (
                <aside className={styles.transcriptGap} key={gap.runId} role="note">
                  <strong>回复未恢复，但外部 Agent 会话可在 Family AI 继续</strong>
                  <p>Canvas 不会用占位内容替代，也不会重放原请求。</p>
                </aside>
              ))}
            </div>

            <form className={styles.composer} onSubmit={submit}>
              <label htmlFor="server-session-message">发送消息</label>
              <textarea
                id="server-session-message"
                value={content}
                maxLength={12_000}
                disabled={!transcript || runtimeBlocked || Boolean(reconciliation)}
                placeholder="描述你希望 Canvas 帮你推进的任务…"
                onChange={(event) => {
                  setContent(event.target.value);
                  if (pendingSend?.content !== event.target.value) setPendingSend(null);
                }}
              />
              <div className={styles.composerFooter}>
                <span>{content.length.toLocaleString('zh-CN')} / 12,000</span>
                <button className={styles.primaryButton} type="submit" disabled={!canSend}>发送</button>
              </div>
            </form>
          </section>

          <aside className={styles.sidePanel} aria-label="处理状态">
            <section className={styles.statusCard}>
              <p className={styles.eyebrow}>STATUS</p>
              <h2>处理状态</h2>
              <dl>
                <div><dt>会话</dt><dd>{transcript ? '已恢复' : '正在读取'}</dd></div>
                <div><dt>Agent</dt><dd>{runtimeBlocked ? '暂不可用' : '可用'}</dd></div>
                <div><dt>当前请求</dt><dd>{activeRunLabel(transcript?.activeRun?.status)}</dd></div>
                <div><dt>更新</dt><dd>{events.length ? `${events.length} 条` : '暂无'}</dd></div>
              </dl>
              <div className={styles.sideActions}>
                <button className={styles.secondaryButton} type="button" disabled={!polling} onClick={stopPolling}>
                  暂停更新
                </button>
                <button
                  className={styles.secondaryButton}
                  type="button"
                  disabled={polling || !transcript?.activeRun || runtimeBlocked || Boolean(reconciliation)}
                  onClick={() => {
                    const runId = transcript?.activeRun?.runId;
                    if (runId) void pollRun(runId);
                  }}
                >
                  继续更新
                </button>
              </div>
            </section>

            <section className={styles.eventCard} aria-label="处理进展">
              <div className={styles.panelHeading}>
                <div>
                  <p className={styles.eyebrow}>UPDATES</p>
                  <h2>处理进展</h2>
                </div>
                <span className={styles.countBadge}>{events.length}</span>
              </div>
              {events.length ? (
                <ol className={styles.eventList}>
                  {events.map((event, index) => (
                    <li key={event.sequence}>
                      <span>{index + 1}</span>
                      <strong>{eventLabel(event.eventType)}</strong>
                    </li>
                  ))}
                </ol>
              ) : <p className={styles.empty}>发送消息后，这里会显示安全的处理进展。</p>}
            </section>
          </aside>
        </div>
      </div>
    </main>
  );
}
