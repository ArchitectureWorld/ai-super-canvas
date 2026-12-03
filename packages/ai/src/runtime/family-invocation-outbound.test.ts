import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { RuntimeAdapterError } from './contract';
import { parseFamilyOutboundInvocation } from './family-invocation-outbound';

const authority = {
  product: 'canvas' as const,
  actorContextRef: 'actor-context:outbound',
  familyRef: 'family:outbound',
  personRef: 'person:outbound',
};
const context = {
  product: 'canvas' as const,
  actorContextRef: authority.actorContextRef,
  familyRef: authority.familyRef,
  familyPersonRef: authority.personRef,
  agentRef: 'agent:jarvis',
  localSessionRef: 'local-session:77777777-7777-4777-8777-777777777777',
};
const dispatch = {
  runId: '88888888-8888-4888-8888-888888888888',
  invocationRef: 'invocation:outbound',
  correlationRef: 'correlation:outbound',
  requestSha256: '0ee499d4e0db3c63f993e3d38c51bcf759b20595d06e1e6d5b5cb0ff4f28a4d2',
  serviceRef: 'service:canvas',
  product: 'canvas' as const,
  familyRef: authority.familyRef,
  personRef: authority.personRef,
  agentRef: context.agentRef,
  localSessionRef: context.localSessionRef,
  requestedExternalSessionRef: null,
  prompt: '  exact prompt  ',
  timeoutMs: 120_000,
  requestedAt: '2026-08-29T00:00:00.000Z',
  uncertainUntil: '2026-08-29T00:02:35.000Z',
};
const request = {
  protocolVersion: 1 as const,
  invocationRef: dispatch.invocationRef,
  correlationRef: dispatch.correlationRef,
  product: 'canvas' as const,
  actorContextRef: context.actorContextRef,
  agentRef: context.agentRef,
  localSessionRef: context.localSessionRef,
  prompt: dispatch.prompt,
  timeoutMs: dispatch.timeoutMs,
};

describe('parseFamilyOutboundInvocation', () => {
  it('preserves exact request prompt value before persistence', () => {
    const parsed = parseFamilyOutboundInvocation({
      stage: 'request',
      context: authority,
      request: { prompt: '  exact prompt  ' },
    });
    expect(parsed).toEqual({
      stage: 'request',
      context: authority,
      request: { prompt: '  exact prompt  ' },
    });
  });

  it.each([
    ['all whitespace', '   '],
    ['oversize', 'x'.repeat(12_001)],
    ['NUL', 'before\0after'],
    ['lone high surrogate', `before${String.fromCharCode(0xd800)}after`],
    ['lone low surrogate', `before${String.fromCharCode(0xdc00)}after`],
  ])('rejects %s prompt before persistence', (_name, prompt) => {
    expect(() => parseFamilyOutboundInvocation({
      stage: 'request',
      context: authority,
      request: { prompt },
    })).toThrow(RuntimeAdapterError);
  });

  it('accepts exactly 12000 prompt code units without trimming', () => {
    const prompt = ` ${'x'.repeat(11_998)} `;
    const parsed = parseFamilyOutboundInvocation({
      stage: 'request',
      context: authority,
      request: { prompt },
    });
    expect(parsed.request.prompt).toBe(prompt);
    expect(parsed.request.prompt).toHaveLength(12_000);
  });

  it.each([
    ['controls and emoji', '"\\\r\n\u0001🚀é'],
    ['NFD', 'e\u0301'],
  ])('preserves exact %s prompt without normalization', (_name, prompt) => {
    const parsed = parseFamilyOutboundInvocation({
      stage: 'request', context: authority, request: { prompt },
    });
    expect(parsed.request.prompt).toBe(prompt);
  });

  it('locks JSON-string UTF-8 prompt hash literals before surrogate rejection', () => {
    const digest = (value: string) => createHash('sha256')
      .update(JSON.stringify(value), 'utf8').digest('hex');
    expect(digest('"\\\r\n\u0001🚀é')).toBe(
      'b9e69af0066da543a6fd6816bef7008b6ffa773c9aa4a8b866063bdeffd9f14e',
    );
    expect(digest('e\u0301')).toBe(
      '3d68ce21f2899a475713cdbe7562ba9bdb6b1dfde8af1f221bdff4a0935b53b2',
    );
    expect(digest(String.fromCharCode(0xd800))).toBe(
      '8c0c59dd0d275aadcd462a5fe12eb352cbdfeaf961eae4f85a4660521df7d2f5',
    );
    expect(digest(String.fromCharCode(0xdc00))).toBe(
      '353c7370beca95e64c258c908edac60c2ab30d355ca1b5b7fc31c5bce4a4c65a',
    );
  });

  it('validates and rebuilds exact persisted dispatch intent and request hash', () => {
    const parsed = parseFamilyOutboundInvocation({
      stage: 'dispatch',
      context,
      dispatch,
      request,
    });
    expect(parsed.request.prompt).toBe('  exact prompt  ');
    expect(parsed).not.toBe(request);
    expect(parsed.dispatch.requestSha256).toBe(dispatch.requestSha256);
  });

  it.each([
    ['hash', { dispatch: { ...dispatch, requestSha256: '0'.repeat(64) } }],
    ['timestamp', { dispatch: { ...dispatch, requestedAt: '2026-08-29T00:00:00+00:00' } }],
    ['uncertain window', { dispatch: { ...dispatch, uncertainUntil: '2026-08-29T00:02:34.999Z' } }],
    ['scope', { context: { ...context, familyRef: 'family:other' } }],
    ['prompt', { request: { ...request, prompt: 'exact prompt' } }],
    ['external', { request: { ...request, externalSessionRef: 'external-session:forged' } }],
  ])('rejects mismatched dispatch %s', (_name, override) => {
    const typed = override as Partial<{
      context: typeof context;
      dispatch: typeof dispatch;
      request: typeof request & { externalSessionRef?: string };
    }>;
    expect(() => parseFamilyOutboundInvocation({
      stage: 'dispatch',
      context: typed.context ?? context,
      dispatch: typed.dispatch ?? dispatch,
      request: typed.request ?? request,
    })).toThrow(RuntimeAdapterError);
  });
});
