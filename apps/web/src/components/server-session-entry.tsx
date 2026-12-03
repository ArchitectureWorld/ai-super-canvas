'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  ControlPlaneClientError,
  createFamilySession,
  getFamilyAgents,
  type FamilyAgentDirectory,
  type FamilyAgentOption,
} from '@/lib/control-plane-client';
import { secureRandomUuid } from '@/lib/browser-random';

import {
  canCreateFamilySession,
  nextStableCommandId,
} from './server-session-state';
import styles from './server-session-workspace.module.css';

function safeError(reason: unknown): string {
  return reason instanceof ControlPlaneClientError
    ? reason.message
    : 'Agent 列表暂时无法读取，请稍后重试。';
}

function availabilityText(agent: FamilyAgentOption): string {
  if (agent.status === 'available') return '可用';
  if (agent.status === 'disabled') return '已停用';
  return '当前不可用';
}

function familyRoleText(role: FamilyAgentDirectory['identity']['familyRole']): string {
  if (role === 'owner') return '家庭所有者';
  if (role === 'adult') return '成年成员';
  if (role === 'child') return '儿童成员';
  return '长辈成员';
}

export function ServerSessionEntry() {
  const router = useRouter();
  const commandId = useRef<string | null>(null);
  const [agents, setAgents] = useState<FamilyAgentOption[]>([]);
  const [identity, setIdentity] = useState<FamilyAgentDirectory['identity'] | null>(null);
  const [selectedAgentRef, setSelectedAgentRef] = useState('');
  const [status, setStatus] = useState('正在读取可用 Agent');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const loadAgents = useCallback(async () => {
    setLoading(true);
    setError('');
    setStatus('正在读取可用 Agent');
    try {
      const next = await getFamilyAgents();
      setAgents(next.agents);
      setIdentity(next.identity);
      setSelectedAgentRef((current) => {
        if (next.agents.some(
          (agent) => agent.agentRef === current && agent.status === 'available',
        )) {
          return current;
        }
        commandId.current = null;
        return '';
      });
      setStatus(
        next.agents.some((agent) => agent.status === 'available')
          ? '请选择一个可用 Agent'
          : '当前没有可用 Agent',
      );
    } catch (reason) {
      setAgents([]);
      setIdentity(null);
      setSelectedAgentRef('');
      commandId.current = null;
      setError(safeError(reason));
      setStatus('Agent 列表读取失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void getFamilyAgents()
      .then((next) => {
        if (!active) return;
        setAgents(next.agents);
        setIdentity(next.identity);
        setStatus(
          next.agents.some((agent) => agent.status === 'available')
            ? '请选择一个可用 Agent'
            : '当前没有可用 Agent',
        );
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setIdentity(null);
        setError(safeError(reason));
        setStatus('Agent 列表读取失败');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const createSession = useCallback(async () => {
    if (creating || !canCreateFamilySession({
      agents,
      selectedAgentRef,
      busy: creating,
    })) return;
    const stableCommandId = nextStableCommandId(commandId.current, secureRandomUuid);
    commandId.current = stableCommandId;
    setCreating(true);
    setError('');
    setStatus('正在创建 Canvas 会话');
    try {
      const session = await createFamilySession({
        agentRef: selectedAgentRef,
        commandId: stableCommandId,
        title: '主会话',
      });
      router.push(`/session-alpha/${session.sessionId}`);
    } catch (reason) {
      setError(safeError(reason));
      setStatus('会话创建未完成，可使用同一请求重试');
      setCreating(false);
    }
  }, [agents, creating, router, selectedAgentRef]);

  const canCreate = canCreateFamilySession({
    agents,
    selectedAgentRef,
    busy: creating,
  });

  return (
    <main className={styles.entryPage}>
      <section className={styles.entryCard} aria-labelledby="session-entry-title">
        <div className={styles.brandLockup} aria-hidden="true">
          <span className={styles.brandGlyph}>A</span>
          <span>AI Super Canvas</span>
        </div>
        <p className={styles.eyebrow}>FAMILY AGENT</p>
        <h1 id="session-entry-title" className={styles.entryTitle}>选择 Agent</h1>
        <p className={styles.entryCopy}>
          Canvas 只显示 Family AI 已分配给你的 Agent。请选择一个可用 Agent 后创建会话。
        </p>
        {identity ? (
          <div className={styles.familyIdentity} aria-label="当前 Family AI 身份">
            <strong>{identity.personDisplayName}</strong>
            <span>{familyRoleText(identity.familyRole)}</span>
            <small>{identity.familyDisplayName}</small>
          </div>
        ) : null}

        <div className={styles.entryStatus} role="status" aria-live="polite">
          <span className={styles.statusDot} />
          {status}
        </div>
        {error ? <p className={styles.entryError} role="alert">{error}</p> : null}

        <fieldset className={styles.agentChooser} disabled={loading || creating}>
          <legend>可用 Agent</legend>
          <div className={styles.agentList}>
            {agents.map((agent) => {
              const available = agent.status === 'available';
              return (
                <label className={styles.agentOption} key={agent.agentRef}>
                  <input
                    type="radio"
                    name="family-agent"
                    value={agent.agentRef}
                    checked={selectedAgentRef === agent.agentRef}
                    disabled={!available}
                    onChange={() => {
                      setSelectedAgentRef(agent.agentRef);
                      commandId.current = null;
                      setError('');
                    }}
                  />
                  <span>
                    <strong>{agent.displayName}</strong>
                    <small>{availabilityText(agent)}</small>
                  </span>
                </label>
              );
            })}
            {!loading && agents.length === 0 ? (
              <p className={styles.empty}>暂无已分配的 Agent。</p>
            ) : null}
          </div>
        </fieldset>

        <div className={styles.entryActions}>
          <button
            className={styles.primaryButton}
            type="button"
            disabled={!canCreate || creating}
            onClick={() => void createSession()}
          >
            {creating ? '正在创建…' : '创建 Canvas 会话'}
          </button>
          <button
            className={styles.secondaryButton}
            type="button"
            disabled={loading || creating}
            onClick={() => void loadAgents()}
          >
            刷新 Agent
          </button>
        </div>

        <p>暂无可用 Agent 时，请管理员在受限的 Family 管理入口完成个人 Agent 分配并设置默认，再刷新列表。管理入口不会通过产品站公开。</p>
      </section>
    </main>
  );
}
