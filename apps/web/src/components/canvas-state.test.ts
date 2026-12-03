import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fitCanvasViewport,
  composerTargetLabel,
  createCanvasWheelZoomIntent,
  initialCanvasLayout,
  isBranchComposerSubmitDisabled,
  moveCanvasNode,
  normalizeWheelZoomDelta,
  panCanvas,
  pruneCanvasNodeModels,
  resolveCanvasNodeModel,
  setCanvasNodeModel,
  zoomCanvas,
} from './canvas-state';

describe('canvas interaction state', () => {
  const readRoutePages = (directory: string): string => readdirSync(
    directory,
    { withFileTypes: true },
  ).map((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return readRoutePages(path);
    return entry.name === 'page.tsx' ? readFileSync(path, 'utf8') : '';
  }).join('\n');
  const appDirectory = join(dirname(fileURLToPath(import.meta.url)), '..', 'app');
  const routePageSource = readRoutePages(appDirectory);
  const legacyPageSource = readFileSync(
    join(appDirectory, 'legacy-prototype', 'page.tsx'),
    'utf8',
  );
  const entrySource = readFileSync(
    new URL('./server-session-entry.tsx', import.meta.url),
    'utf8',
  );
  const workspaceSource = readFileSync(
    new URL('./server-session-workspace.tsx', import.meta.url),
    'utf8',
  );
  const clientSource = readFileSync(
    new URL('../lib/control-plane-client.ts', import.meta.url),
    'utf8',
  );
  const stylesSource = readFileSync(
    new URL('./server-session-workspace.module.css', import.meta.url),
    'utf8',
  );

  it('keeps administration in its restricted entry and exposes no allocation/runtime controls', () => {
    expect(entrySource).toContain('管理入口不会通过产品站公开');
    expect(entrySource).not.toContain('https://gateway-host.tail000000.ts.net:8793/admin/');
    const productionSurface = `${entrySource}\n${workspaceSource}\n${clientSource}\n${routePageSource}`;
    expect(productionSurface).not.toMatch(
      /bootstrapLocalAlpha|createRootSession|agentBindingId|workflowId|mountAgent|unmountAgent|setDefaultAgent|approveAgent|revokeAgent|setSessionModel|setSessionToolPolicy|forkSession|exportSnapshot|restoreSnapshot|listSessions/,
    );
  });

  it('keeps the legacy prototype test/development-only before loading its controls', () => {
    expect(legacyPageSource).toMatch(/NODE_ENV.*production|NODE_ENV.*development/);
    expect(legacyPageSource).toContain('notFound()');
    expect(legacyPageSource.indexOf('notFound()')).toBeLessThan(
      legacyPageSource.indexOf("import('@ai-super-canvas/ai')"),
    );
    expect(legacyPageSource).not.toMatch(/^import .*WorkspacePrototype/m);
    expect(legacyPageSource).not.toMatch(/^import .*getModelCatalog/m);
  });

  it('renders text and accessible recovery controls without internal technical labels', () => {
    expect(`${entrySource}\n${workspaceSource}`).toMatch(/role="alert"/);
    expect(`${entrySource}\n${workspaceSource}`).toMatch(/aria-live="polite"/);
    expect(`${entrySource}\n${workspaceSource}`).not.toMatch(
      /POSTGRESQL|DETERMINISTIC RUNTIME|SERVER SESSION|HTTP|SQL|Profile|Provider|shortSessionId/,
    );
    expect(stylesSource).toMatch(/min-height:\s*44px/);
    expect(stylesSource).toMatch(/@media \(max-width: 420px\)/);
  });

  it('renders safe Family identity and separates historical gap copy from current blocking', () => {
    expect(entrySource).toMatch(/personDisplayName/);
    expect(entrySource).toMatch(/familyDisplayName/);
    expect(entrySource).toMatch(/familyRole/);
    expect(workspaceSource).toContain(
      '回复未恢复，但外部 Agent 会话可在 Family AI 继续',
    );
    expect(workspaceSource).not.toMatch(/gaps\.length\s*\|\|/);
    expect(workspaceSource.match(/describeFamilySessionAvailability/g)?.length ?? 0)
      .toBeGreaterThanOrEqual(5);
    expect(workspaceSource).not.toMatch(
      /result_unavailable[\s\S]{0,240}setStatus\('上次结果仍不确定'\)/,
    );
  });

  it('exposes confirmed same-request retry only for retry-available state', () => {
    expect(workspaceSource).toContain('family-retry-available');
    expect(workspaceSource).toContain('确认重试同一请求');
    expect(workspaceSource).toContain('retryFamilyRun({ runId: retryRunId })');
    expect(workspaceSource).not.toMatch(/retryFamilyRun\([\s\S]{0,160}(prompt|content):/);
  });

  it('selects the trunk by default instead of exposing a branch Composer', () => {
    expect(initialCanvasLayout().selectedNodeId).toBe('trunk');
  });

  it.each([
    { lifecycle: 'active' as const, message: '继续生长', disabled: false },
    { lifecycle: 'active' as const, message: '   ', disabled: true },
    { lifecycle: 'dormant' as const, message: '继续生长', disabled: true },
    { lifecycle: 'metabolized' as const, message: '继续生长', disabled: true },
  ])(
    'returns $disabled for a $lifecycle branch with message "$message"',
    ({ lifecycle, message, disabled }) => {
      expect(isBranchComposerSubmitDisabled(lifecycle, message)).toBe(disabled);
    },
  );

  it('keeps a branch selection explicit in the Composer target', () => {
    expect(composerTargetLabel({ kind: 'branch', title: '回流策略' })).toBe('分支：回流策略');
    expect(composerTargetLabel({ kind: 'trunk', title: '主干活文档' })).toBe('主干');
  });

  it('records manual node placement independently from the domain object', () => {
    const initial = initialCanvasLayout();
    const moved = moveCanvasNode(initial, 'branch-1', { x: 718, y: 212 });

    expect(initial.positions).toEqual({});
    expect(moved.positions['branch-1']).toEqual({ x: 718, y: 212, pinned: true });
  });

  it('clamps canvas zoom to a usable desktop range', () => {
    expect(zoomCanvas(initialCanvasLayout(), 10).viewport.zoom).toBe(1.45);
    expect(zoomCanvas(initialCanvasLayout(), -10).viewport.zoom).toBe(0.05);
  });

  it('returns zero when a wheel event has no vertical movement', () => {
    expect(normalizeWheelZoomDelta(0, 0)).toBe(0);
  });

  it('keeps small pixel wheel deltas proportional', () => {
    expect(normalizeWheelZoomDelta(-8, 0)).toBeCloseTo(0.08);
    expect(normalizeWheelZoomDelta(8, 0)).toBeCloseTo(-0.08);
  });

  it('normalizes line wheel deltas to pixel-sized zoom steps', () => {
    expect(normalizeWheelZoomDelta(-3, 1)).toBeCloseTo(0.48);
  });

  it('clamps page wheel deltas to one zoom step per event', () => {
    expect(normalizeWheelZoomDelta(-1, 2)).toBe(1);
    expect(normalizeWheelZoomDelta(1, 2)).toBe(-1);
  });

  it('creates no canvas zoom intent without vertical movement', () => {
    expect(createCanvasWheelZoomIntent({
      deltaY: 0,
      deltaMode: 0,
      clientX: 461,
      clientY: 309,
      stageRectLeft: 120,
      stageRectTop: 70,
      stageClientLeft: 2,
      stageClientTop: 3,
    })).toBeNull();
  });

  it('maps a wheel focal point to the bordered stage content coordinates', () => {
    expect(createCanvasWheelZoomIntent({
      deltaY: -25,
      deltaMode: 0,
      clientX: 461,
      clientY: 309,
      stageRectLeft: 120,
      stageRectTop: 70,
      stageClientLeft: 2,
      stageClientTop: 3,
    })).toEqual({
      delta: 0.25,
      focalPoint: { x: 339, y: 236 },
    });
  });

  it('keeps the focal world point fixed while zooming a translated canvas', () => {
    const initial = {
      ...initialCanvasLayout(),
      viewport: { x: 120, y: -80, zoom: 0.8 },
    };
    const focalPoint = { x: 420, y: 260 };
    const worldBefore = {
      x: (focalPoint.x - initial.viewport.x) / initial.viewport.zoom,
      y: (focalPoint.y - initial.viewport.y) / initial.viewport.zoom,
    };

    const zoomed = zoomCanvas(initial, 1, focalPoint);
    const worldAfter = {
      x: (focalPoint.x - zoomed.viewport.x) / zoomed.viewport.zoom,
      y: (focalPoint.y - zoomed.viewport.y) / zoomed.viewport.zoom,
    };

    expect(zoomed.viewport.zoom).toBeCloseTo(0.9);
    expect(worldAfter.x).toBeCloseTo(worldBefore.x);
    expect(worldAfter.y).toBeCloseTo(worldBefore.y);
  });

  it.each([
    { zoom: 1.45, delta: 1 },
    { zoom: 0.05, delta: -1 },
  ])('does not move the viewport when zoom stays clamped at $zoom', ({ zoom, delta }) => {
    const initial = {
      ...initialCanvasLayout(),
      viewport: { x: 73, y: -41, zoom },
    };

    const zoomed = zoomCanvas(initial, delta, { x: 360, y: 240 });

    expect(zoomed.viewport).toEqual(initial.viewport);
  });

  it('derives consecutive pan positions from the fixed gesture origin', () => {
    const initial = {
      ...initialCanvasLayout(),
      viewport: { x: 40, y: -20, zoom: 1 },
    };
    const gesture = { startX: 100, startY: 80, baseX: 40, baseY: -20 };

    const afterFirstMove = panCanvas(initial, gesture, { x: 112, y: 88 });
    const afterSecondMove = panCanvas(afterFirstMove, gesture, { x: 130, y: 105 });

    expect(afterFirstMove.viewport).toEqual({ x: 52, y: -12, zoom: 1 });
    expect(afterSecondMove.viewport).toEqual({ x: 70, y: 5, zoom: 1 });
    expect(initial.viewport).toEqual({ x: 40, y: -20, zoom: 1 });
  });

  it('stores a model override on its own block', () => {
    const initial = initialCanvasLayout();

    expect(setCanvasNodeModel(initial, 'branch-1', 'gpt-5-mini').modelByNodeId).toEqual({
      'branch-1': 'gpt-5-mini',
    });
  });

  it('accepts a stored node model only while it remains in the runtime catalog', () => {
    const catalog = {
      models: ['deepseek-chat', 'qwen-max'],
      defaultModel: 'deepseek-chat',
    };

    expect(resolveCanvasNodeModel('qwen-max', catalog)).toBe('qwen-max');
    expect(resolveCanvasNodeModel('retired-model', catalog)).toBe('deepseek-chat');
  });

  it('removes stored node models that are no longer in the runtime catalog', () => {
    const initial = {
      ...initialCanvasLayout(),
      modelByNodeId: {
        trunk: 'deepseek-chat',
        'branch-1': 'retired-model',
      },
    };

    expect(pruneCanvasNodeModels(initial, { models: ['deepseek-chat', 'qwen-max'] }))
      .toEqual({
        ...initial,
        modelByNodeId: { trunk: 'deepseek-chat' },
      });
  });

  it('preserves the state reference when every stored node model remains available', () => {
    const initial = {
      ...initialCanvasLayout(),
      modelByNodeId: { trunk: 'deepseek-chat' },
    };

    expect(pruneCanvasNodeModels(initial, { models: ['deepseek-chat'] })).toBe(initial);
  });
});

describe('fit canvas to the actual visible viewport',()=>{
 it('keeps moved nodes and models while centering all bounds inside the usable stage',()=>{
  const state={...initialCanvasLayout(),positions:{trunk:{x:900,y:700,pinned:true}},modelByNodeId:{branch:'chosen'},selectedNodeId:'branch'};
  const next=fitCanvasViewport(state,[{x:900,y:700,width:350,height:360},{x:1320,y:450,width:320,height:210}],{width:980,height:560});
  expect(next.positions).toEqual(state.positions);expect(next.modelByNodeId).toEqual(state.modelByNodeId);expect(next.selectedNodeId).toBe('branch');
  for(const node of [{x:900,y:700,width:350,height:360},{x:1320,y:450,width:320,height:210}]){expect(next.viewport.x+node.x*next.viewport.zoom).toBeGreaterThanOrEqual(64);expect(next.viewport.y+node.y*next.viewport.zoom).toBeGreaterThanOrEqual(64);expect(next.viewport.x+(node.x+node.width)*next.viewport.zoom).toBeLessThanOrEqual(980-64);expect(next.viewport.y+(node.y+node.height)*next.viewport.zoom).toBeLessThanOrEqual(560-64);}
 });
 it('fits a narrow viewport without upscaling a single node or mutating saved positions',()=>{const state=initialCanvasLayout();const next=fitCanvasViewport(state,[{x:80,y:160,width:350,height:360}],{width:390,height:550});expect(next.viewport.zoom).toBeLessThan(1);expect(next.viewport.x+80*next.viewport.zoom).toBeGreaterThanOrEqual(24);expect(next.viewport.x+430*next.viewport.zoom).toBeLessThanOrEqual(390-24);expect(fitCanvasViewport(state,[],{width:1000,height:700})).toEqual(state);});
});
