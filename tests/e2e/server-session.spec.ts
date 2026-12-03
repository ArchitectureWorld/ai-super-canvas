import { expect, test } from '@playwright/test';

const ids = {
  accountId: '11111111-1111-4111-8111-111111111111',
  agentId: '22222222-2222-4222-8222-222222222222',
  agentBindingId: '33333333-3333-4333-8333-333333333333',
  workspaceId: '44444444-4444-4444-8444-444444444444',
  workflowId: '55555555-5555-4555-8555-555555555555',
  trunkRevisionId: '66666666-6666-4666-8666-666666666666',
  sessionId: '77777777-7777-4777-8777-777777777777',
  nodeId: '88888888-8888-4888-8888-888888888888',
  runId: '99999999-9999-4999-8999-999999999999',
  userMessageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  assistantMessageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  secondSessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  secondNodeId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  secondMessageId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
};

const data = (value: unknown) => ({ ok: true, data: value });

test('creates a URL-owned Session, sends, polls, refreshes, and keeps localStorage clean', async ({
  page,
}) => {
  test.setTimeout(60_000);
  let runStarted = false;
  let runCompleted = false;
  const eventAfters: string[] = [];

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (status: number, body: unknown) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });

    if (url.pathname === '/api/ready') {
      await json(200, { status: 'ready', database: 'ready' });
      return;
    }
    if (request.method() === 'POST' && url.pathname === '/api/v1/local-alpha/bootstrap') {
      await json(200, data({
        accountId: ids.accountId,
        agentId: ids.agentId,
        agentBindingId: ids.agentBindingId,
        workspaceId: ids.workspaceId,
        workflowId: ids.workflowId,
        trunkRevisionId: ids.trunkRevisionId,
      }));
      return;
    }
    if (request.method() === 'POST' && url.pathname === `/api/v1/workflows/${ids.workflowId}/sessions`) {
      await json(201, data({
        sessionId: ids.sessionId,
        nodeId: ids.nodeId,
        status: 'active',
      }));
      return;
    }
    if (request.method() === 'POST' && url.pathname === `/api/v1/sessions/${ids.sessionId}/runs`) {
      runStarted = true;
      await json(202, data({ runId: ids.runId, status: 'running' }));
      return;
    }
    if (request.method() === 'GET' && url.pathname === `/api/v1/runs/${ids.runId}/events`) {
      const after = url.searchParams.get('after') ?? '';
      eventAfters.push(after);
      if (after === '0') {
        await json(200, data({
          events: [{
            sequence: 1,
            eventType: 'run.started',
            payload: {},
            occurredAt: '2026-08-27T00:00:00.000Z',
          }],
          nextAfter: 1,
          terminal: null,
        }));
        return;
      }
      runCompleted = true;
      await json(200, data({
        events: [{
          sequence: 2,
          eventType: 'run.completed',
          payload: {},
          occurredAt: '2026-08-27T00:00:01.000Z',
        }],
        nextAfter: 2,
        terminal: { status: 'succeeded' },
      }));
      return;
    }
    if (request.method() === 'GET' && url.pathname === `/api/v1/sessions/${ids.sessionId}/transcript`) {
      await json(200, data({
        sessionId: ids.sessionId,
        status: 'active',
        messages: runCompleted
          ? [{
              messageId: ids.userMessageId,
              runId: null,
              ordinal: 0,
              role: 'user',
              content: '浏览器持久化闭环',
              status: 'completed',
            }, {
              messageId: ids.assistantMessageId,
              runId: ids.runId,
              ordinal: 1,
              role: 'assistant',
              content: 'fake fake ',
              status: 'completed',
            }]
          : [],
        activeRun: runStarted && !runCompleted
          ? { runId: ids.runId, status: 'running' }
          : null,
        reconciliationState: null,
        runtimeAvailability: 'available',
      }));
      return;
    }
    if (request.method() === 'GET' && url.pathname === `/api/v1/integrations/family-workflows/sessions/${ids.sessionId}`) {
      await json(200, data({
        schemaVersion: 'family-workflow-source/1.0',
        sourceWork: {
          schemaVersion: 'resource-ref/1.0',
          system: 'family-ai',
          kind: 'work',
          id: 'work:lighting',
          uri: 'ai://family-ai/work/work:lighting',
        },
        sourceSequence: 42,
        goal: '完成照明方案',
        summary: '当前已确认范围。',
      }));
      return;
    }
    await json(404, {
      ok: false,
      error: {
        code: 'CANVAS_RESOURCE_NOT_FOUND',
        category: 'not_found',
        message: 'not found',
        retryable: false,
        requestId: 'request:test',
      },
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page).toHaveURL(`/session-alpha/${ids.sessionId}`, {
    timeout: 15_000,
  });
  await expect(page.getByRole('heading', { name: '主会话' })).toBeVisible();
  await expect(page.getByText(/来源：Family AI \/ WorkConversation/)).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole('textbox', { name: '发送消息' }).fill('浏览器持久化闭环');
  await page.getByRole('button', { name: '发送' }).click();

  await expect(page.getByText('浏览器持久化闭环', { exact: true })).toBeVisible();
  await expect(page.getByText('fake fake ', { exact: true })).toBeVisible();
  await expect(page.getByText('回复已持久化', { exact: true })).toBeVisible();
  expect(eventAfters).toEqual(['0', '1']);

  await page.reload();
  await expect(page.getByText('浏览器持久化闭环', { exact: true })).toBeVisible();
  await expect(page.getByText('fake fake ', { exact: true })).toBeVisible();

  const stored = await page.evaluate(() => Object.entries(localStorage));
  expect(stored).toEqual([]);
  await expect.poll(() => page.evaluate(() => (
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  ))).toBe(true);
});

test('shows unavailable history without starting or recreating a Run', async ({ page }) => {
  let writes = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') writes += 1;
    if (url.pathname === `/api/v1/sessions/${ids.sessionId}/transcript`) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(data({
          sessionId: ids.sessionId,
          status: 'active',
          messages: [],
          activeRun: null,
          reconciliationState: {
            kind: 'runtime-unavailable',
            message: 'Runtime Session is unavailable; create a new Session',
          },
          runtimeAvailability: 'unavailable',
        })),
      });
      return;
    }
    await route.abort();
  });

  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(`/session-alpha/${ids.sessionId}`);

  await expect(page.getByRole('alert').filter({
    hasText: '原运行会话不可用',
  })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '发送消息' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '发送' })).toBeDisabled();
  expect(writes).toBe(0);
  await expect.poll(() => page.evaluate(() => (
    document.documentElement.scrollWidth <= document.documentElement.clientWidth
  ))).toBe(true);
});

test('creates two URL Sessions without mixing their transcripts', async ({ page }) => {
  let created = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (status: number, body: unknown) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
    if (url.pathname === '/api/ready') {
      await json(200, { status: 'ready', database: 'ready' });
      return;
    }
    if (url.pathname === '/api/v1/local-alpha/bootstrap') {
      await json(200, data({
        accountId: ids.accountId,
        agentId: ids.agentId,
        agentBindingId: ids.agentBindingId,
        workspaceId: ids.workspaceId,
        workflowId: ids.workflowId,
        trunkRevisionId: ids.trunkRevisionId,
      }));
      return;
    }
    if (request.method() === 'POST' && url.pathname === `/api/v1/workflows/${ids.workflowId}/sessions`) {
      const second = created > 0;
      created += 1;
      await json(201, data({
        sessionId: second ? ids.secondSessionId : ids.sessionId,
        nodeId: second ? ids.secondNodeId : ids.nodeId,
        status: 'active',
      }));
      return;
    }
    const requestedSessionId = url.pathname.split('/').at(-2);
    if (request.method() === 'GET' && url.pathname.endsWith('/transcript')) {
      const second = requestedSessionId === ids.secondSessionId;
      await json(200, data({
        sessionId: second ? ids.secondSessionId : ids.sessionId,
        status: 'active',
        messages: [{
          messageId: second ? ids.secondMessageId : ids.userMessageId,
          runId: null,
          ordinal: 0,
          role: 'user',
          content: second ? '第二会话独立消息' : '第一会话独立消息',
          status: 'completed',
        }],
        activeRun: null,
        reconciliationState: null,
        runtimeAvailability: 'available',
      }));
      return;
    }
    await route.abort();
  });

  await page.goto('/session-alpha');
  await expect(page).toHaveURL(`/session-alpha/${ids.sessionId}`, {
    timeout: 15_000,
  });
  await expect(page.getByText('第一会话独立消息', { exact: true })).toBeVisible();

  await page.goto('/session-alpha');
  await expect(page).toHaveURL(`/session-alpha/${ids.secondSessionId}`, {
    timeout: 15_000,
  });
  await expect(page.getByText('第二会话独立消息', { exact: true })).toBeVisible();
  await expect(page.getByText('第一会话独立消息', { exact: true })).toHaveCount(0);
});

test('retries an uncertain send with the same idempotency identity', async ({ page }) => {
  let runAttempts = 0;
  let completed = false;
  const bodies: unknown[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (status: number, body: unknown) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
    if (request.method() === 'GET' && url.pathname === `/api/v1/sessions/${ids.sessionId}/transcript`) {
      await json(200, data({
        sessionId: ids.sessionId,
        status: 'active',
        messages: completed ? [{
          messageId: ids.userMessageId,
          runId: null,
          ordinal: 0,
          role: 'user',
          content: '保持同一幂等身份',
          status: 'completed',
        }, {
          messageId: ids.assistantMessageId,
          runId: ids.runId,
          ordinal: 1,
          role: 'assistant',
          content: 'fake fake ',
          status: 'completed',
        }] : [],
        activeRun: null,
        reconciliationState: null,
        runtimeAvailability: 'available',
      }));
      return;
    }
    if (request.method() === 'POST' && url.pathname === `/api/v1/sessions/${ids.sessionId}/runs`) {
      runAttempts += 1;
      bodies.push(request.postDataJSON());
      if (runAttempts === 1) {
        await json(503, {
          ok: false,
          error: {
            code: 'CANVAS_RUNTIME_UNAVAILABLE',
            category: 'availability',
            message: 'temporary',
            retryable: true,
            requestId: 'request:retry-test',
          },
        });
      } else {
        await json(202, data({ runId: ids.runId, status: 'running' }));
      }
      return;
    }
    if (request.method() === 'GET' && url.pathname === `/api/v1/runs/${ids.runId}/events`) {
      completed = true;
      await json(200, data({
        events: [{
          sequence: 1,
          eventType: 'run.completed',
          payload: {},
          occurredAt: '2026-08-27T00:00:01.000Z',
        }],
        nextAfter: 1,
        terminal: { status: 'succeeded' },
      }));
      return;
    }
    await route.abort();
  });

  await page.goto(`/session-alpha/${ids.sessionId}`);
  await page.getByRole('textbox', { name: '发送消息' }).fill('保持同一幂等身份');
  await page.getByRole('button', { name: '发送' }).click();
  await expect(page.getByRole('button', { name: '重试发送' })).toBeVisible();
  await page.getByRole('button', { name: '重试发送' }).click();

  await expect(page.getByText('回复已持久化', { exact: true })).toBeVisible();
  expect(runAttempts).toBe(2);
  expect(bodies[1]).toEqual(bodies[0]);
  await expect(page.getByText('fake fake ', { exact: true })).toHaveCount(1);
});
