'use client';

import {
  addBranchMessage,
  createBranchFromSelection,
  createConclusionCard,
  createDemoWorkspace,
  currentTrunkContent,
  integrateConclusionCard,
  projectGrowth,
  reviseTrunk,
  setBranchLifecycle,
  type GrowthEdge,
  type GrowthNode,
  type RichDocumentSelector,
  type WorkspaceState,
} from '@ai-super-canvas/core';
import {DshCapabilityNotice} from './dsh-capability-notice';
import {ProjectAttachmentDraft} from './project-attachment-draft';
import {blocksAttachmentNavigation,blocksAttachmentLink} from './project-attachment-navigation';
import {ChatAttachments,attachmentDownloadHref} from './chat-attachments';
import {projectTextAttachments,projectAttachmentQuestion} from '../lib/project-text-attachments';
import {MAX_ATTACHMENTS_PER_MESSAGE,type AttachmentPublicMetadata} from '@ai-super-canvas/core';
import {ConversationSurface} from './conversation-surface';
import {RuntimeLifecycleControls} from './runtime-lifecycle-controls';
import {lifecycleMutationBlocked,lifecyclePresentation,type RuntimeLifecycleView} from './runtime-lifecycle-view';
import {canvasCodePointSelection} from './workbench-projection';
import type {WorkbenchProject} from '@ai-super-canvas/db';
import {selectMessageFork,type MessageForkSelection} from './message-fork-selection';
import {TrunkDraft,type SavedTrunkReceipt} from './trunk-draft';
import {SessionComposerDraft,runPresentation,type SessionRunState} from './session-run-state';
import type { ModelCatalog } from '@ai-super-canvas/ai';
import {
  fitCanvasViewport,
  composerTargetLabel,
  createCanvasWheelZoomIntent,
  initialCanvasLayout,
  isBranchComposerSubmitDisabled,
  moveCanvasNode,
  panCanvas,
  pruneCanvasNodeModels,
  resolveCanvasNodeModel,
  setCanvasNodeModel,
  zoomCanvas,
  type CanvasLayoutState,
} from './canvas-state';
import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

const storageKey = 'ai-super-canvas.gate-0.workspace.v1';
const layoutStorageKey = 'ai-super-canvas.gate-0.canvas-layout.v1';
const workspaceChangedEvent = 'ai-super-canvas:workspace-changed';
let workspaceSnapshot: WorkspaceState | undefined;

function loadWorkspace(): WorkspaceState {
  if (typeof window === 'undefined') return createDemoWorkspace();
  const saved = window.localStorage.getItem(storageKey);
  if (!saved) return createDemoWorkspace();
  try {
    const parsed = JSON.parse(saved) as WorkspaceState;
    return parsed.version === 1 ? parsed : createDemoWorkspace();
  } catch {
    return createDemoWorkspace();
  }
}

function getWorkspaceSnapshot(): WorkspaceState {
  if (typeof window === 'undefined') return createDemoWorkspace();
  workspaceSnapshot ??= loadWorkspace();
  return workspaceSnapshot;
}

function subscribeToWorkspace(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const refresh = () => {
    workspaceSnapshot = undefined;
    onStoreChange();
  };
  window.addEventListener('storage', refresh);
  window.addEventListener(workspaceChangedEvent, refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener(workspaceChangedEvent, refresh);
  };
}

function persistWorkspace(workspace: WorkspaceState): void {
  workspaceSnapshot = workspace;
  window.localStorage.setItem(storageKey, JSON.stringify(workspace));
  window.dispatchEvent(new Event(workspaceChangedEvent));
}

function lifecycleLabel(lifecycle: string): string {
  return ({ active: '探索中', dormant: '休眠', metabolized: '已代谢' } as Record<string, string>)[lifecycle] ?? lifecycle;
}

function sourceLabel(anchor:WorkbenchProject['anchors'][number]|undefined):string {if(!anchor)return '来源不可用';const state=anchor.state==='orphaned'?'来源已脱离':anchor.state==='historical'?'历史来源':'当前来源';return `${anchor.sourceKind==='message'?'消息':'主干'} · ${state}${anchor.contextState==='historical'?' · 历史上下文':''} · ${anchor.exact}`;}
function nodeIcon(kind: GrowthNode['kind']): string {
  return ({ trunk: '干', branch: '枝', outcome: '果', humus: '壤' } as Record<GrowthNode['kind'], string>)[kind];
}

function edgePath(edge: GrowthEdge, nodeById: Map<string, GrowthNode>): string | null {
  const source = nodeById.get(edge.sourceId);
  const target = nodeById.get(edge.targetId);
  if (!source || !target) return null;
  const sx = source.x + 185;
  const sy = source.y + 96;
  const tx = target.x;
  const ty = target.y + 88;
  const bend = edge.kind === 'feedback' ? -220 : Math.max(90, (tx - sx) * 0.46);
  return `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx} ${ty}`;
}

function readableCardStatus(status: string): string {
  return status === 'integrated' ? '已回写成果' : '待确认成果';
}

function initialStoredCanvasLayout(key = layoutStorageKey): CanvasLayoutState {
  if (typeof window === 'undefined') return initialCanvasLayout();
  const saved = window.localStorage.getItem(key);
  if (!saved) return initialCanvasLayout();
  try {
    const parsed = JSON.parse(saved) as CanvasLayoutState;
    return parsed.viewport && parsed.positions
      ? { ...initialCanvasLayout(), ...parsed, modelByNodeId: parsed.modelByNodeId ?? {} }
      : initialCanvasLayout();
  } catch {
    window.localStorage.removeItem(key);
    return initialCanvasLayout();
  }
}

function nodeIdFromEventTarget(target: EventTarget): string | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>('[data-growth-node-id]')?.dataset.growthNodeId ?? null;
}

export interface PersistentCanvas {
  displayName?:string;
  onAttachmentForbidden?():void;
  onProjectAttachmentsChanged?(blocked:boolean):void;
  assistantChoiceTools?(sessionId:string,hasAttachments:boolean,pending:boolean):ReactNode;
  selectionVersion?:number;
  workspace: WorkspaceState; project: WorkbenchProject; projectId: string; personRef: string; title: string; trunkVersion: number;
  selectedSessionId: string | null; selectedMessageId?:string|null; busy: boolean; configuredSessionIds: string[];
  onSelectSession(sessionId:string|null):void;
  onBranch(selection: {exact:string;start:number;end:number}): Promise<void>;
  onSend(sessionId:string,text:string,previousRunId?:string,attachments?:AttachmentPublicMetadata[]): Promise<boolean>;
  sessionBusyIds?:string[];runs?:Record<string,SessionRunState>;projectRuntimeRequest?:boolean;runtimeRequestSessionIds?:string[];projectRuntimeLifecycle?:RuntimeLifecycleView;sessionRuntimeLifecycles?:Record<string,RuntimeLifecycleView|undefined>;onRuntimeLifecycle?(sessionId:string,operation:'sleep'|'wake'):Promise<void>;onResumeRuntimeLifecycle?(sessionId:string):Promise<void>;
  cancelDisabledSessionIds?:readonly string[];
  dshSessionIds?:readonly string[];
  onCancelRun?(sessionId:string,runId:string):Promise<void>;
  onRetryRun?(sessionId:string,runId:string):Promise<void>;
  onForkMessage(selection:MessageForkSelection):Promise<void>;
  onReviseTrunk(text:string,expectedBaseRevisionId:string):Promise<SavedTrunkReceipt|undefined>;
  onSourceMessage(sessionId:string,messageId:string):void;
  onSourceDocument?(selector:RichDocumentSelector):void;
  onReloadTrunk():Promise<boolean>;
}
export function WorkspacePrototype({ modelCatalog, persistent,toolbar }: { modelCatalog: ModelCatalog; persistent?: PersistentCanvas;toolbar?:ReactNode }) {
  const demoWorkspace = useSyncExternalStore(subscribeToWorkspace, getWorkspaceSnapshot, createDemoWorkspace);
  const workspace = persistent?.workspace ?? demoWorkspace;
  const personalLayoutKey = persistent ? `${layoutStorageKey}:${persistent.personRef}:${persistent.projectId}` : layoutStorageKey;
  const [layout, setLayout] = useState<CanvasLayoutState>(initialCanvasLayout);
  const [storedLayoutLoaded, setStoredLayoutLoaded] = useState(false);
  const [draftOverride, setDraftOverride] = useState<string | null>(()=>{if(!persistent||typeof window==='undefined')return null;try{return new TrunkDraft(window.sessionStorage,persistent.personRef,persistent.projectId).read()?.text??null;}catch{return null;}});
  const [demoBranchMessage, setBranchMessage] = useState('');const [,setComposerRevision]=useState(0);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [messageSelection,setMessageSelection]=useState<MessageForkSelection|null>(null);
  const [previewCardId, setPreviewCardId] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ nodeId: string; startX: number; startY: number; baseX: number; baseY: number } | null>(null);
  const [pan, setPan] = useState<{
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
    startedAt: number;
    nodeId: string | null;
    isPanning: boolean;
  } | null>(null);
  const trunkRef = useRef<HTMLTextAreaElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const draft = draftOverride ?? currentTrunkContent(workspace);
  const trunkDraft=()=>persistent?new TrunkDraft(window.sessionStorage,persistent.personRef,persistent.projectId):null;
  const projection = useMemo(() => {
    const graph = projectGrowth(workspace);
    if (persistent) {graph.nodes=graph.nodes.map((node,index)=>node.kind==='trunk'?{...node,x:80,y:180}:node.kind==='branch'?{...node,x:500+Math.floor((index-1)/2)*370,y:80+((index-1)%2)*330+Math.floor((index-1)/2)*40}:node);const sessionByNode=new Map(persistent.project.blocks.map(block=>[block.nodeId,block.id]));graph.edges=[...graph.edges.filter(edge=>edge.kind!=='derives'),...(persistent.project.edges??[]).flatMap((edge,index)=>{const sourceId=edge.sourceNodeId?sessionByNode.get(edge.sourceNodeId):'trunk';const targetId=sessionByNode.get(edge.targetNodeId);return sourceId&&targetId?[{id:`persisted-derives-${index}`,kind:'derives' as const,sourceId,targetId}]:[];})];}
    return graph;
  }, [workspace, persistent]);
  const initialSessionSelection=useRef(false);
  const previousSelectedSession=useRef(persistent?.selectedSessionId);
  const previousSelectionVersion=useRef(persistent?.selectionVersion);
  const applySessionSelection=useEffectEvent(()=>{if(persistent?.selectedSessionId&&!initialSessionSelection.current){initialSessionSelection.current=true;if(!persistent.selectedMessageId&&!persistent.selectionVersion){previousSelectedSession.current=persistent.selectedSessionId;return;}}if(persistent&&(previousSelectedSession.current!==persistent.selectedSessionId||previousSelectionVersion.current!==persistent.selectionVersion||persistent.selectedMessageId)){previousSelectedSession.current=persistent.selectedSessionId;previousSelectionVersion.current=persistent.selectionVersion;setLayout(state=>({...state,selectedNodeId:persistent.selectedSessionId}));}});
  useEffect(() => {let current=true;queueMicrotask(()=>{if(current)applySessionSelection();});return ()=>{current=false;};}, [persistent?.selectedSessionId,persistent?.selectionVersion]);
  const reloadTrunkDraft=useEffectEvent(()=>{if(persistent)setDraftOverride(trunkDraft()?.read()?.text??null);});
  useEffect(()=>{const refresh=(event:Event)=>{if((event as CustomEvent).detail===personalLayoutKey)reloadTrunkDraft();};window.addEventListener('workbench-trunk-draft-changed',refresh);return ()=>window.removeEventListener('workbench-trunk-draft-changed',refresh);},[personalLayoutKey]);
  const availableModelsKey = JSON.stringify(modelCatalog.models);

  const restorePersonalLayout=useEffectEvent(()=>{const restored=initialStoredCanvasLayout(personalLayoutKey);setLayout(persistent?{...restored,selectedNodeId:persistent.selectedMessageId?persistent.selectedSessionId:null}:restored);setStoredLayoutLoaded(true);if(persistent)setDraftOverride(trunkDraft()?.read()?.text??null);});
  useEffect(() => {
    let isMounted = true;
    queueMicrotask(() => {
      if (isMounted) {
        restorePersonalLayout();
      }
    });
    return () => {
      isMounted = false;
    };
  }, [personalLayoutKey]);

  useEffect(() => {
    const models = JSON.parse(availableModelsKey) as string[];
    let isCurrentCatalog = true;
    queueMicrotask(() => {
      if (isCurrentCatalog) {
        setLayout((state) => pruneCanvasNodeModels(state, { models }));
      }
    });
    return () => {
      isCurrentCatalog = false;
    };
  }, [availableModelsKey]);

  useEffect(() => {
    if (!storedLayoutLoaded) return;
    window.localStorage.setItem(personalLayoutKey, JSON.stringify(layout));
  }, [layout, storedLayoutLoaded, personalLayoutKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const listenerOptions: AddEventListenerOptions = { passive: false };
    const handleCanvasWheel = (event: WheelEvent): void => {
      if (event.target instanceof Element && event.target.closest('.node-popover,textarea,input,select')) return;
      const stageRect = canvas.getBoundingClientRect();
      const intent = createCanvasWheelZoomIntent({
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        clientX: event.clientX,
        clientY: event.clientY,
        stageRectLeft: stageRect.left,
        stageRectTop: stageRect.top,
        stageClientLeft: canvas.clientLeft,
        stageClientTop: canvas.clientTop,
      });
      if (!intent) return;
      event.preventDefault();
      setLayout((state) => zoomCanvas(state, intent.delta, intent.focalPoint));
    };

    canvas.addEventListener('wheel', handleCanvasWheel, listenerOptions);
    return () => canvas.removeEventListener('wheel', handleCanvasWheel, listenerOptions);
  }, []);

  const nodes = projection.nodes.map((node) => {
    const override = layout.positions[node.id];
    return override ? { ...node, x: override.x, y: override.y } : node;
  });
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const selectedNode = layout.selectedNodeId ? nodeById.get(layout.selectedNodeId) : undefined;
  const selectedBranch = selectedNode?.kind === 'branch' && selectedNode.branchId
    ? workspace.branches.find((branch) => branch.id === selectedNode.branchId)
    : undefined;
  const selectedCard = selectedNode?.cardId
    ? workspace.cards.find((card) => card.id === selectedNode.cardId)
    : undefined;
  const [projectUploads,setProjectUploads]=useState<Record<string,{attachments:AttachmentPublicMetadata[];pending:boolean}>>({});
  const [uploadBatch,setUploadBatch]=useState<Record<string,number>>({});
  const projectUploadsRef=useRef(projectUploads);
  const restoredUploads=useRef<Record<string,AttachmentPublicMetadata[]>>({});
  const draftsRestored=useRef(false);
  const attachmentScopeLive=useRef(true);
  useEffect(()=>{attachmentScopeLive.current=true;return()=>{attachmentScopeLive.current=false;};},[]);
  function saveProjectUploads(sessionId:string,attachments:AttachmentPublicMetadata[],pending:boolean){
    if(persistent){try{new ProjectAttachmentDraft(window.sessionStorage,persistent.personRef,persistent.projectId,sessionId).save(attachments);}catch{setError('附件草稿无法保存；请留在项目中发送或移除附件。');}}
    const next={...projectUploadsRef.current,[sessionId]:{attachments,pending}};projectUploadsRef.current=next;
    persistent?.onProjectAttachmentsChanged?.(Object.values(next).some(value=>value.pending||value.attachments.length>0));setProjectUploads(next);
  }
  useEffect(()=>{if(!persistent||draftsRestored.current)return;draftsRestored.current=true;const restored:Record<string,{attachments:AttachmentPublicMetadata[];pending:boolean}>={};for(const block of persistent.project.blocks){try{const attachments=new ProjectAttachmentDraft(window.sessionStorage,persistent.personRef,persistent.projectId,block.id).read();if(attachments.length){restored[block.id]={attachments,pending:false};restoredUploads.current[block.id]=attachments;}}catch{/* Invalid scopes never restore saved data. */}}projectUploadsRef.current=restored;setProjectUploads(restored);persistent.onProjectAttachmentsChanged?.(Object.keys(restored).length>0);},[persistent]);
  async function removeRestoredAttachment(sessionId:string,attachmentRef:string){if(!persistent)return;const before=projectUploadsRef.current[sessionId];if(!before||before.pending)return;saveProjectUploads(sessionId,before.attachments,true);try{const query=new URLSearchParams({workflowId:persistent.projectId,sessionId,attachmentRef});const response=await fetch('/api/workbench/attachments?'+query,{method:'DELETE',credentials:'same-origin',cache:'no-store'});if(!attachmentScopeLive.current)return;if(response.status===401||response.status===403||response.ok&&response.headers.get('X-Workbench-Person-Ref')!==persistent.personRef){attachmentScopeLive.current=false;persistent.onAttachmentForbidden?.();return;}if(!response.ok)throw new Error('移除附件尚未确认，请重试。');restoredUploads.current[sessionId]=(restoredUploads.current[sessionId]??[]).filter(a=>a.attachmentRef!==attachmentRef);saveProjectUploads(sessionId,before.attachments.filter(a=>a.attachmentRef!==attachmentRef),false);}catch(reason){if(!attachmentScopeLive.current)return;saveProjectUploads(sessionId,before.attachments,false);setError(reason instanceof Error?reason.message:'移除附件尚未确认');}}

  const currentAttachments=selectedBranch?projectUploads[selectedBranch.id]?.attachments??[]:[];
  const uploadPending=!!selectedBranch&&!!projectUploads[selectedBranch.id]?.pending;
  const hasProjectUploads=Object.values(projectUploads).some(value=>value.pending||value.attachments.length>0);
  const reportProjectUploads=useEffectEvent(()=>persistent?.onProjectAttachmentsChanged?.(hasProjectUploads));
  useEffect(()=>{reportProjectUploads();},[hasProjectUploads]);
  useEffect(()=>{if(!hasProjectUploads)return;const message='请先发送或移除项目附件，再离开会话。';const click=(event:MouseEvent)=>{const target=(event.target as Element|null)?.closest('a');if(target&&blocksAttachmentLink(true,target.getAttribute('href')??'')){event.preventDefault();event.stopPropagation();setError(message);}};const unload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};document.addEventListener('click',click,true);window.addEventListener('beforeunload',unload);return()=>{document.removeEventListener('click',click,true);window.removeEventListener('beforeunload',unload);};},[hasProjectUploads]);
  const composerStore=(sessionId:string)=>persistent?new SessionComposerDraft(window.sessionStorage,persistent.personRef,persistent.projectId,sessionId):null;
  const branchMessage=persistent&&selectedBranch?composerStore(selectedBranch.id)?.read()?.text??'':demoBranchMessage;
  const selectedRun=selectedBranch?persistent?.runs?.[selectedBranch.id]:undefined;
  const runView=selectedRun?runPresentation(selectedRun):null;
  const selectedFamily=persistent?.project.blocks.find(block=>block.id===selectedBranch?.id)?.runtimeKind==='family-federation';
  const selectedDsh=!!selectedBranch&&!!persistent?.dshSessionIds?.includes(selectedBranch.id);
  const selectedCancelDisabled=!!selectedBranch&&!!persistent?.cancelDisabledSessionIds?.includes(selectedBranch.id);
  const selectedRuntimeLifecycle=selectedBranch?persistent?.sessionRuntimeLifecycles?.[selectedBranch.id]:undefined;
  const runtimeBlocked=!!persistent?.projectRuntimeRequest||!!selectedBranch&&!!persistent?.runtimeRequestSessionIds?.includes(selectedBranch.id)||lifecycleMutationBlocked(persistent?.projectRuntimeLifecycle)||lifecycleMutationBlocked(selectedRuntimeLifecycle);
  const sessionPending=!!selectedBranch&&!!persistent?.sessionBusyIds?.includes(selectedBranch.id);
  const changeComposer=(value:string)=>{if(persistent&&selectedBranch){try{composerStore(selectedBranch.id)!.edit(value);setComposerRevision(value=>value+1);}catch{setError('无法保存会话草稿，发送已暂停');}}else setBranchMessage(value);};
  const refreshComposer=useEffectEvent(()=>setComposerRevision(value=>value+1));
  useEffect(()=>{const changed=(event:Event)=>{if((event as CustomEvent).detail===personalLayoutKey)refreshComposer();};window.addEventListener('workbench-session-draft-changed',changed);return()=>window.removeEventListener('workbench-session-draft-changed',changed);},[personalLayoutKey]);
  const selectedMessages = selectedBranch
    ? workspace.messages.filter((message) => message.branchId === selectedBranch.id)
    : [];
  const growthAnchors = workspace.anchors.filter((anchor) => workspace.branches.some((branch) => branch.anchorId === anchor.id));
  const hasSelection = selection.end > selection.start;
  const composerTarget = selectedBranch
    ? { kind: 'branch' as const, title: selectedBranch.title }
    : { kind: 'trunk' as const, title: '主干活文档' };
  const selectedNodeWidth = selectedNode?.kind === 'trunk' ? 350 : selectedNode?.kind === 'humus' ? 250 : 290;
  const selectedNodeModel = selectedNode
    ? resolveCanvasNodeModel(layout.modelByNodeId[selectedNode.id], modelCatalog)
    : modelCatalog.defaultModel;

  function updateWorkspace(next: WorkspaceState): void {
    if (persistent) return;
    persistWorkspace(next);
    setError('');
  }

  function saveTrunk(): WorkspaceState {
    try {
      const next = reviseTrunk(workspace, draft);
      if (next !== workspace) updateWorkspace(next);
      setDraftOverride(null);
      return next;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存主干失败');
      return workspace;
    }
  }

  function captureSelection(): void {
    const textarea = trunkRef.current;
    if (textarea) setSelection({ start: textarea.selectionStart, end: textarea.selectionEnd });
  }

  function createBranch(): void {
    if (!hasSelection) return;
    if (persistent) {
      try { const exact = canvasCodePointSelection(draft,selection.start,selection.end); void persistent.onBranch(exact).then(() => setSelection({start:0,end:0})).catch(reason => setError(reason instanceof Error ? reason.message : '创建分支失败')); } catch { setError('请选择完整的文字或符号。'); }
      return;
    }
    try {
      const source = draft === currentTrunkContent(workspace) ? workspace : reviseTrunk(workspace, draft);
      const next = createBranchFromSelection(source, {
        selectionStart: selection.start,
        selectionEnd: selection.end,
        title: '',
      });
      updateWorkspace(next);
      setDraftOverride(null);
      setSelection({ start: 0, end: 0 });
      setLayout((current) => ({ ...current, selectedNodeId: next.branches.at(-1)?.id ?? 'trunk' }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '创建分支失败');
    }
  }

  function selectNode(id:string|null):void {if(blocksAttachmentNavigation(hasProjectUploads,id,workspace.branches.map(branch=>branch.id))){setError('请先发送或移除项目附件，再关闭会话。');return;}setLayout(state=>({...state,selectedNodeId:id}));persistent?.onSelectSession(id&&workspace.branches.some(branch=>branch.id===id)?id:null);}

  function submitMessage(): void {
    if (!selectedBranch || selectedBranch.lifecycle !== 'active' || runtimeBlocked || uploadPending || (!branchMessage.trim()&&!currentAttachments.length)) return;
    if (persistent) {const store=composerStore(selectedBranch.id)!;const submitted=store.read()??store.edit(branchMessage);void persistent.onSend(selectedBranch.id,submitted.text,undefined,currentAttachments).then(accepted=>{if(accepted){restoredUploads.current[selectedBranch.id]=[];saveProjectUploads(selectedBranch.id,[],false);setUploadBatch(previous=>({...previous,[selectedBranch.id]:(previous[selectedBranch.id]??0)+1}));store.acknowledge(submitted.version);setComposerRevision(value=>value+1);window.dispatchEvent(new CustomEvent('workbench-session-draft-changed',{detail:personalLayoutKey}));}}).catch(reason => setError(reason instanceof Error ? reason.message : '发送失败')); return; }
    try {
      updateWorkspace(addBranchMessage(workspace, {
        branchId: selectedBranch.id,
        content: branchMessage,
        author: 'user',
      }));
      setBranchMessage('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '写入分支失败');
    }
  }

  function createOutcome(): void {
    if (!selectedBranch) return;
    try {
      const next = createConclusionCard(workspace, {
        branchId: selectedBranch.id,
        title: `关于「${selectedBranch.title}」的结论`,
        content: '将独立讨论保留为证据链；确认后的成果只通过新的主干修订回流。',
      });
      updateWorkspace(next);
      setLayout((current) => ({ ...current, selectedNodeId: next.cards.at(-1)?.id ?? selectedBranch.id }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '提炼成果失败');
    }
  }

  function integrateCard(cardId: string): void {
    try {
      const next = integrateConclusionCard(workspace, {
        cardId,
        commandId: `browser-integrate-${cardId}`,
      });
      updateWorkspace(next);
      setDraftOverride(null);
      setPreviewCardId(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '回写主干失败');
    }
  }

  function changeLifecycle(lifecycle: 'active' | 'dormant' | 'metabolized'): void {
    if (!selectedBranch) return;
    try {
      const next = setBranchLifecycle(workspace, { branchId: selectedBranch.id, lifecycle });
      updateWorkspace(next);
      setLayout((current) => ({
        ...current,
        selectedNodeId: lifecycle === 'metabolized' ? `humus-${selectedBranch.id}` : selectedBranch.id,
      }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '改变分支状态失败');
    }
  }

  function resetDemo(): void {
    window.localStorage.removeItem(storageKey);
    window.localStorage.removeItem(layoutStorageKey);
    const next = createDemoWorkspace();
    updateWorkspace(next);
    setLayout(initialCanvasLayout());
    setDraftOverride(null);
    setBranchMessage('');
    setError('');
    setPreviewCardId(null);
  }

  function beginNodeDrag(event: ReactPointerEvent<HTMLDivElement>, node: GrowthNode): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const current = nodeById.get(node.id) ?? node;
    selectNode(node.id);
    setDrag({ nodeId: node.id, startX: event.clientX, startY: event.clientY, baseX: current.x, baseY: current.y });
  }

  function handleCanvasMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (drag) {
      const x = drag.baseX + (event.clientX - drag.startX) / layout.viewport.zoom;
      const y = drag.baseY + (event.clientY - drag.startY) / layout.viewport.zoom;
      setLayout((state) => moveCanvasNode(state, drag.nodeId, { x, y }));
    }
    if (pan) {
      if (!pan.isPanning && Date.now() - pan.startedAt < 260) return;
      setLayout((state) => panCanvas(state, pan, { x: event.clientX, y: event.clientY }));
      setPan((current) => current ? {
        ...current,
        isPanning: true,
      } : null);
    }
  }

  function finishCanvasPointer(): void {
    if (pan && !pan.isPanning && Date.now() - pan.startedAt < 260) {
      if(pan.nodeId)selectNode(pan.nodeId);
    }
    setDrag(null);
    setPan(null);
  }

  function fitView(){
    const stage=canvasRef.current;if(!stage)return;
    const bounds=nodes.map(node=>{const element=Array.from(stage.querySelectorAll<HTMLElement>('[data-growth-node-id]')).find(element=>element.dataset.growthNodeId===node.id);return {id:node.id,x:node.x,y:node.y,width:element?.offsetWidth??(node.kind==='trunk'?350:290),height:element?.offsetHeight??240};});
    const width=stage.clientWidth-(persistent&&selectedNode&&stage.clientWidth>=1000?640:0);
    const visibleBounds=stage.clientWidth<600?bounds.filter(node=>node.id===(selectedNode?.id??'trunk')):bounds;
    setLayout(state=>fitCanvasViewport(state,visibleBounds,{width,height:stage.clientHeight}));
  }
  const fitOnResize=useEffectEvent(()=>{const stage=canvasRef.current;if(!stage)return;const width=stage.clientWidth-(persistent&&selectedNode&&stage.clientWidth>=1000?640:0);if(!layout.viewportSize||Math.abs(layout.viewportSize.width-width)>10||Math.abs(layout.viewportSize.height-stage.clientHeight)>10)fitView();});
  useEffect(()=>{if(!storedLayoutLoaded||!persistent||!canvasRef.current)return;const observer=new ResizeObserver(()=>fitOnResize());observer.observe(canvasRef.current);return()=>observer.disconnect();},[storedLayoutLoaded,!!persistent]);
  const nodeInspector=selectedNode ? (
            <aside
              className={`node-popover${persistent?' canvas-inspector':''}`}
              data-session-id={selectedBranch?.id}
              aria-label="节点设置"
              style={persistent?undefined:{ transform: `translate(${selectedNode.x + selectedNodeWidth + 16}px, ${selectedNode.y}px)` }}
            >
              <div className="inspector-header"><div><p>NODE CONTROLS</p><h2>{selectedNode.title}</h2></div><button type="button" aria-label="关闭节点详情" onClick={() => selectNode(null)}>×</button></div>
              {!selectedFamily?<label className="node-model-picker">此块使用的模型<select aria-label={`${selectedNode.title} 模型`} value={selectedNodeModel} disabled={!!persistent} onChange={(event) => setLayout((state) => setCanvasNodeModel(state, selectedNode.id, event.target.value))}>{modelCatalog.models.map((model) => <option key={model} value={model}>{model}</option>)}</select></label>:null}
              <p className="node-panel-note">{persistent ? selectedFamily?"使用 Family 当前授权的助理，模型由 Family 管理。":"当前会话使用已配置的运行服务；未配置会话不可发送。" : `仅作用于「${selectedNode.title}」；模型目录由统一环境配置提供。`}</p>
              {selectedBranch ? (
                <>
                  <details className="conversation-context"><summary>来源与会话能力</summary><p className="inspector-source">来源生长锚点：{persistent?selectedBranch.id===persistent.project.rootSessionId?'项目主会话 · 项目创建时建立，保留原始来源':!selectedBranch.anchorId?'独立助理会话 · 保留原项目与历史':sourceLabel(persistent.project.anchors.find(item=>item.id===selectedBranch.anchorId)):workspace.anchors.find((item) => item.id === selectedBranch.anchorId)?.selector.exact ?? '不可用'}</p>{selectedFamily&&selectedBranch.anchorId?<section aria-label="独立内容会话来源"><p>这是独立内容会话，保留来源引用，不复制父会话历史。需要基于原文回答时，请先将摘录加入提问。</p><button type="button" disabled={sessionPending||runtimeBlocked} onClick={()=>{const exact=persistent?.project.anchors.find(item=>item.id===selectedBranch.anchorId)?.exact;if(!exact){setError('来源当前不可读');return;}const prompt=`来源摘录：\n${exact}\n\n${branchMessage}`;if(prompt.length>12000){setError('来源与提问合计超过 12000 字符；请缩短提问，来源未截断。');return;}changeComposer(prompt);}}>将来源摘录加入提问</button></section>:null}
                  {(()=>{const selector=persistent?.project.anchors.find(item=>item.id===selectedBranch.anchorId)?.selector;return selector?<section aria-label="文稿富锚点来源"><p>{selector.kind==='table-cell'?`表格 ${selector.blockId} 第 ${selector.cellPath.row+1} 行第 ${selector.cellPath.column+1} 列`:`图片 ${selector.blockId} 规范化区域 ${JSON.stringify(selector.region)}`} · Artifact V{selector.artifactRevision} · SHA256 {selector.artifactHash}</p><button type="button" disabled={persistent?.busy||!persistent?.onSourceDocument} onClick={()=>persistent?.onSourceDocument?.(selector)}>查看所选版本位置</button></section>:null;})()}
                  {selectedRuntimeLifecycle?<RuntimeLifecycleControls view={selectedRuntimeLifecycle} scope="当前会话" pending={sessionPending||!!persistent?.busy} activeRun={!!runView?.active} onChange={operation=>{void persistent?.onRuntimeLifecycle?.(selectedBranch.id,operation).catch(reason=>setError(reason instanceof Error?reason.message:'运行资源操作失败'));}} onResume={selectedRuntimeLifecycle.operationId?()=>{void persistent?.onResumeRuntimeLifecycle?.(selectedBranch.id).catch(reason=>setError(reason instanceof Error?reason.message:'继续核实失败'));}:undefined}/>:null}
                  {selectedRun&&runView?<section aria-label={`运行状态 ${selectedBranch.id}`} data-run-id={selectedRun.runId} data-run-status={selectedRun.status}><p role="status">{runView.label}</p><small>运行 {selectedRun.runId}{selectedRun.previousRunId?` · 重试来源 ${selectedRun.previousRunId}`:''}</small>{selectedRun.partialText?<pre aria-label="部分输出轨迹">{selectedRun.partialText}</pre>:null}{runView.active&&!selectedCancelDisabled&&persistent?.onCancelRun?<button type="button" disabled={sessionPending||!!selectedRun.cancellation&&selectedRun.cancellation.phase!=='not_applied'} onClick={()=>{void persistent!.onCancelRun?.(selectedBranch.id,selectedRun.runId).catch(reason=>setError(reason instanceof Error?reason.message:'停止失败'));}}>停止当前会话</button>:null}{runView.retry&&!selectedFamily?<button type="button" disabled={sessionPending||runtimeBlocked} onClick={()=>{void persistent!.onRetryRun?.(selectedBranch.id,selectedRun.runId).catch(reason=>setError(reason instanceof Error?reason.message:'重试失败'));}}>重试当前会话</button>:null}{selectedFamily&&!selectedDsh&&selectedRun.familyRecoveryAvailable?<button type="button" disabled={sessionPending} onClick={()=>{void persistent!.onRetryRun?.(selectedBranch.id,selectedRun.runId).catch(reason=>setError(reason instanceof Error?reason.message:'结果查询未完成'));}}>查询上次调用结果</button>:null}{selectedFamily?<p>模型由 Family 当前授权的 Agent 管理，配置版本未知；结果查询不会重新调用模型。</p>:null}</section>:null}
                  </details>
                  <DshCapabilityNotice isDsh={selectedDsh} canCancel={!selectedCancelDisabled}/>
                  <ConversationSurface scopeKey={selectedBranch.id} messages={selectedMessages.map(message=>{const block=persistent?.project.blocks.find(block=>block.id===selectedBranch.id),source=block?.messages.find(item=>item.id===message.id);const canFork=!!persistent&&block?.runtimeKind!=='family-federation'&&source?.role==='assistant'&&!source.inherited&&source.sourceSessionId===block?.id&&!!source.sourceHash;return {id:message.id,role:message.author==='user'?'person':message.author==='demo-ai'?'assistant':'system',author:message.author==='user'?persistent?.displayName??'你':message.author==='demo-ai'?selectedFamily?'Family助理':'AI':'系统',text:projectAttachmentQuestion(message.content),attachments:projectTextAttachments(message.content).length?<ul>{projectTextAttachments(message.content).map(a=><li key={a.attachmentRef}><a href={attachmentDownloadHref(a.attachmentRef,{workflowId:persistent!.projectId})}>{a.fileName}</a> · SHA-256 {a.sha256}</li>)}</ul>:undefined,focused:persistent?.selectedMessageId===message.id,onSelectText:canFork?exact=>{const start=source!.text.indexOf(exact);if(!exact||start<0||source!.text.indexOf(exact,start+1)>=0){setMessageSelection(null);return;}try{setMessageSelection(selectMessageFork({...source!,sourceSessionId:source!.sourceSessionId!,sourceHash:source!.sourceHash!,inherited:false},block!.id,persistent!.project.trunkRevisionId,block!.transcriptVersion,start,start+exact.length));}catch{setMessageSelection(null);}}:undefined,actions:<>{source?.inherited&&source.sourceSessionId&&persistent?.project.blocks.some(item=>item.id===source.sourceSessionId)?<button type="button" onClick={()=>{setMessageSelection(null);persistent.onSourceMessage(source.sourceSessionId!,source.id);}}>回看原消息</button>:null}{canFork&&messageSelection?.sourceMessageId===message.id&&messageSelection.parentSessionId===selectedBranch.id?<button type="button" disabled={persistent?.busy||runtimeBlocked} onMouseDown={event=>event.preventDefault()} onClick={()=>{const selection=messageSelection;void persistent!.onForkMessage(selection).then(()=>setMessageSelection(null)).catch(reason=>setError(reason instanceof Error?reason.message:'创建子分支失败'));}}>从所选消息长出分支</button>:null}</>};})} attachmentsPending={uploadPending} hasAttachments={currentAttachments.length>0} draft={branchMessage} onDraft={changeComposer} onSend={event=>{event.preventDefault();submitMessage();}} onRegenerate={persistent?question=>{void persistent.onSend(selectedBranch.id,question).catch(reason=>setError(reason instanceof Error?reason.message:'重新生成未确认'));}:undefined} onStop={runView?.active&&!selectedCancelDisabled&&(!selectedRun?.cancellation||selectedRun.cancellation.phase==='not_applied')&&persistent?.onCancelRun&&selectedRun?()=>{void persistent.onCancelRun!(selectedBranch.id,selectedRun.runId).catch(reason=>setError(reason instanceof Error?reason.message:'停止未确认'));}:undefined} stopDisabled={sessionPending} busy={sessionPending||!!runView?.active} disabled={runtimeBlocked||selectedBranch.lifecycle!=='active'||!!persistent&&!persistent.configuredSessionIds.includes(selectedBranch.id)} inputLabel="AI Composer" placeholder={selectedBranch.lifecycle==='dormant'?'先恢复会话再继续':'发消息，继续这段探索…'} tools={<><span className="conversation-agent-label">{selectedFamily?'Family 授权助理':selectedNodeModel||'当前助理'}</span>{persistent?.assistantChoiceTools?.(selectedBranch.id,currentAttachments.length>0,uploadPending)}{selectedFamily&&selectedBranch?(restoredUploads.current[selectedBranch.id]??[]).map(attachment=><span className="chat-upload-chip" key={attachment.attachmentRef}>{attachment.fileName} · 已恢复<button type="button" disabled={uploadPending||sessionPending||runtimeBlocked||!!runView?.active} onClick={()=>void removeRestoredAttachment(selectedBranch.id,attachment.attachmentRef)}>移除附件 {attachment.fileName}</button></span>):null}{persistent?persistent.project.blocks.filter(block=>block.runtimeKind==='family-federation').map(block=><span key={block.id} hidden={block.id!==selectedBranch.id} onChangeCapture={event=>{const input=event.target as HTMLInputElement;if(input.type!=='file')return;const existing=projectUploadsRef.current[block.id];if((existing?.attachments.length??0)+(input.files?.length??0)>MAX_ATTACHMENTS_PER_MESSAGE||existing?.pending&&!!restoredUploads.current[block.id]?.length){event.stopPropagation();input.value='';setError('请等待当前上传完成，且每次发送最多 10 个附件。');}}}><ChatAttachments key={`${persistent.personRef}:${block.id}:${uploadBatch[block.id]??0}`} chatRef={null} workflowId={persistent.projectId} sessionId={block.id} personRef={persistent.personRef} disabled={persistent.busy||lifecycleMutationBlocked(persistent.projectRuntimeLifecycle)||lifecycleMutationBlocked(persistent.sessionRuntimeLifecycles?.[block.id])||block.runtimeLifecycle?.state==='dormant'||persistent.sessionBusyIds?.includes(block.id)||!!persistent.runs?.[block.id]&&runPresentation(persistent.runs[block.id]!).active} onChange={(_refs,pending,attachments)=>{const combined=[...(restoredUploads.current[block.id]??[]),...attachments];saveProjectUploads(block.id,[...new Map(combined.map(a=>[a.attachmentRef,a])).values()],pending);}} onForbidden={()=>{setError('身份或权限已变化，请重新连接。');persistent.onAttachmentForbidden?.();}}/></span>):null}</>} note={selectedFamily?<p className="chat-assistant-note">支持 UTF-8 TXT、Markdown、CSV、JSON、XML 文本附件；材料与提问合计最多 12000 字符。不支持图片识别或 OCR，其他文件发送时会明确拒绝。已完成附件可在返回此项目时恢复；未完成上传离开后需重新选择文件。</p>:null}/>

                  {!persistent ? <div className="inspector-actions"><button type="button" onClick={createOutcome} disabled={selectedBranch.lifecycle !== 'active'}>提炼成果</button>{selectedBranch.lifecycle === 'active' ? <button type="button" onClick={() => changeLifecycle('dormant')}>设为休眠</button> : null}{selectedBranch.lifecycle === 'dormant' ? <button type="button" onClick={() => changeLifecycle('active')}>恢复生长</button> : null}{selectedBranch.lifecycle !== 'metabolized' ? <button type="button" onClick={() => changeLifecycle('metabolized')}>代谢为经验</button> : null}</div> : null}
                </>
              ) : null}
              {selectedCard ? <p className="inspector-source">成果状态：{readableCardStatus(selectedCard.status)}</p> : null}
              {previewCardId && selectedCard?.id === previewCardId && selectedCard.status === 'ready' ? <div className="diff-preview"><p>将把以下内容追加为新的主干修订：</p><pre>## {selectedCard.title}{'\n'}{selectedCard.content}</pre><button type="button" onClick={() => integrateCard(selectedCard.id)}>确认回写主干</button></div> : null}
            </aside>
          ) : null;
  return (
    <main className="growth-workspace" data-workflow-id={persistent?.projectId}>
      {toolbar??<header className="canvas-topbar">
        <div className="brand-mark">S</div>
        <div className="breadcrumbs"><span>Garden</span><span>/</span><strong>{persistent?.title ?? 'AI 原生创作工作流'}</strong><span>⌄</span></div>
        <div className="topbar-divider" />
        <div className="view-tabs"><span className="active">生长图</span><span>时间线</span></div>
        <div className="topbar-spacer" />
        <span className="saved-state">{persistent ? "内容保存在服务器 · 布局保存在此浏览器" : "示例已保存在本机"}</span>
        <button className="topbar-button" type="button" onClick={()=>fitView()}>适配视图</button>
        {!persistent ? <button className="topbar-button" type="button" onClick={resetDemo}>重置示例</button> : null}
        <button className="topbar-button primary" type="button" disabled={!!persistent}>分享</button>
      </header>}

      {error ? <p className="canvas-error" role="alert">{error}</p> : null}

      <section
        className={`canvas-stage ${pan?.isPanning ? 'panning' : ''}`}
        ref={canvasRef}
        aria-label="结构化生长画布"
        onPointerDown={(event) => {
          if(event.button!==2&&!(event.pointerType==='touch'&&event.target instanceof Element&&!event.target.closest('.growth-node,.node-popover,button,input,textarea')))return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setPan({
            startX: event.clientX,
            startY: event.clientY,
            baseX: layout.viewport.x,
            baseY: layout.viewport.y,
            startedAt: Date.now(),
            nodeId: nodeIdFromEventTarget(event.target),
            isPanning:event.pointerType==='touch',
          });
        }}
        onPointerMove={handleCanvasMove}
        onPointerUp={finishCanvasPointer}
        onPointerLeave={() => { setDrag(null); setPan(null); }}
        onContextMenu={(event) => event.preventDefault()}
      >
        {!persistent?<aside className="canvas-rail" aria-label="画布工具">
          <button className="active" type="button" aria-label="选择工具">↖</button>
          <button type="button" aria-label="添加">＋</button>
          <button type="button" aria-label="搜索">⌕</button>
          <button type="button" aria-label="历史">◷</button>
        </aside>:null}
        <div className="growth-mode"><i /> <strong>生长视图</strong><span>聚焦当前主问题</span><span>⌄</span></div>

        <div
          className="canvas-plane"
          data-testid="canvas-plane"
          style={{ transform: `translate(${layout.viewport.x}px, ${layout.viewport.y}px) scale(${layout.viewport.zoom})` }}
        >
          <svg className="growth-edges" viewBox="0 0 1500 900" aria-hidden="true">
            {projection.edges.map((edge) => {
              const path = edgePath(edge, nodeById);
              return path ? <path className={`growth-edge ${edge.kind}`} d={path} key={edge.id} /> : null;
            })}
          </svg>

          {nodes.map((node) => {
            const isSelected = node.id === layout.selectedNodeId;
            const branch = node.branchId ? workspace.branches.find((item) => item.id === node.branchId) : undefined;
            const card = node.cardId ? workspace.cards.find((item) => item.id === node.cardId) : undefined;
            return (
              <article
                className={`growth-node ${node.kind} ${isSelected ? 'selected' : ''} ${node.status ?? ''}`}
                key={node.id}
                data-growth-node-id={node.id}
                style={{ transform: `translate(${node.x}px, ${node.y}px)` }}
                onClick={() => selectNode(node.id)}
              >
                <div className="node-drag-handle" role="button" tabIndex={0} aria-label={`打开节点 ${node.title}`} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();selectNode(node.id);}}} onPointerDown={(event) => beginNodeDrag(event, node)}>
                  <span className="node-icon">{nodeIcon(node.kind)}</span>
                  <strong>{node.kind === 'trunk' ? '主干 · 活文档' : node.kind === 'outcome' ? readableCardStatus(node.status ?? 'ready') : node.kind === 'humus' ? '经验 · 已沉淀' : persistent&&branch?.id===persistent.project.rootSessionId?'主会话 · 项目起点':'分支 · 独立探索'}</strong>
                  <span className="node-menu">•••</span>
                </div>
                <div className="node-content">
                  {node.kind === 'trunk' ? (
                    <>
                      <p className="node-kicker">CURRENT UNDERSTANDING · V{persistent?.trunkVersion ?? workspace.trunk.revisions.length}</p>
                      {growthAnchors.length ? <div className="anchor-rail" aria-label="主干生长点">{growthAnchors.map((anchor) => <button className="anchor-token" key={anchor.id} type="button" onClick={(event) => { event.stopPropagation(); selectNode(workspace.branches.find((branch) => branch.anchorId === anchor.id)?.id ?? 'trunk'); }}><i />生长锚点 · “{anchor.selector.exact}”</button>)}</div> : null}
                      <textarea
                        ref={trunkRef}
                        aria-label="主干活文档"
                        className="trunk-editor"
                        value={draft}
                        readOnly={false}
                        onChange={(event) => {setDraftOverride(event.target.value);try{if(persistent)trunkDraft()?.edit(event.target.value,persistent.project.trunkRevisionId);}catch{setError('无法保存本机草稿，请恢复存储后再保存修订。');}}}
                        onSelect={captureSelection}
                        onKeyUp={captureSelection}
                        onMouseUp={captureSelection}
                      />
                      <div className="trunk-node-actions">
                        <button type="button" disabled={persistent?.busy || (persistent && draft===currentTrunkContent(workspace))} onClick={()=>{if(persistent){const store=trunkDraft()!;const submitted=store.read()??store.edit(draft,persistent.project.trunkRevisionId);void persistent.onReviseTrunk(submitted.text,submitted.baseRevisionId).then(result=>{if(result){setDraftOverride(store.acknowledge(submitted.version,result)?.text??null);window.dispatchEvent(new CustomEvent('workbench-trunk-draft-changed',{detail:personalLayoutKey}));}}).catch(reason=>setError(reason instanceof Error?reason.message:'保存修订失败'));}else saveTrunk();}}>保存修订</button>{persistent&&draftOverride!==null?<button type="button" disabled={persistent.busy} onClick={()=>{const store=trunkDraft()!;const before=store.read()?.version;void persistent.onReloadTrunk().then(loaded=>{if(!loaded||store.read()?.version!==before)return;store.clear();setDraftOverride(null);window.dispatchEvent(new CustomEvent('workbench-trunk-draft-changed',{detail:personalLayoutKey}));}).catch(reason=>setError(reason instanceof Error?reason.message:'重新加载失败'));}}>重新加载主干</button>:null}
                        {hasSelection ? <button className="sprout-button" type="button" disabled={persistent?.busy||runtimeBlocked} onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); createBranch(); }}>＋ 长出分支</button> : <span>选中一段文字，长出独立探索</span>}
                      </div>
                    </>
                  ) : node.kind === 'branch' && branch ? (
                    <>
                      <p className="node-kicker">{persistent?branch.id===persistent.project.rootSessionId?'项目原始会话 · 无需分支锚点':sourceLabel(persistent.project.anchors.find(item=>item.id===branch.anchorId)):`源自锚点 · ${workspace.anchors.find(item=>item.id===branch.anchorId)?.selector.exact??'已失效'}`}</p>
                      <h2>{branch.title}</h2>
                      {persistent?.sessionRuntimeLifecycles?.[branch.id]?<p aria-label={`会话资源 ${branch.id}`} data-runtime-state={persistent.sessionRuntimeLifecycles[branch.id]!.state}>{persistent.sessionRuntimeLifecycles[branch.id]!.supported||persistent.sessionRuntimeLifecycles[branch.id]!.state!=='active'?lifecyclePresentation(persistent.sessionRuntimeLifecycles[branch.id]!).label:persistent.configuredSessionIds.includes(branch.id)?'助理会话已连接':'会话待配置'}</p>:null}
                      {persistent?.runs?.[branch.id]?<p aria-label={`会话进度 ${branch.id}`} data-run-node-state={persistent.runs[branch.id].status}>{branch.title} · {runPresentation(persistent.runs[branch.id]).label}</p>:null}
                      <p className="node-message-preview">{workspace.messages.filter((item) => item.branchId === branch.id).at(-1)?.content ?? '选择此会话，开始探索。'}</p>
                      <div className="node-meta"><span className={`lifecycle-dot ${branch.lifecycle}`} />{lifecycleLabel(branch.lifecycle)}<span>{workspace.messages.filter((item) => item.branchId === branch.id).length} 条消息</span></div>
                    </>
                  ) : node.kind === 'outcome' && card ? (
                    <>
                      <p className="node-kicker">CONCLUSION CARD</p>
                      <h2>{card.title}</h2>
                      <p>{card.content}</p>
                      <button className="outcome-action" type="button" onClick={() => setPreviewCardId(card.id)}>{card.status === 'ready' ? '预览 Diff · 滋养主干 →' : '已回写为主干修订'}</button>
                    </>
                  ) : (
                    <>
                      <p className="node-kicker">METABOLIZED</p>
                      <h2>{node.title}</h2>
                      <p>保留来源与经验摘要，退出当前生长视图。</p>
                    </>
                  )}
                </div>
              </article>
            );
          })}

          {!persistent?nodeInspector:null}
        </div>

        {persistent?nodeInspector:null}
        <div className="zoom-controls" aria-label="画布缩放"><button aria-label="缩小画布" type="button" onClick={() => setLayout((state) => zoomCanvas(state, -1))}>−</button><span>{Math.round(layout.viewport.zoom * 100)}%</span><button aria-label="放大画布" type="button" onClick={() => setLayout((state) => zoomCanvas(state, 1))}>＋</button><button type="button" aria-label="适应画布" onClick={()=>fitView()}>适应</button></div>
      </section>

      {!persistent?<section className="growth-timeline" aria-label="生长时间线"><strong>生长时间线</strong>{[...workspace.events].reverse().slice(0, 4).map((event) => <span key={event.id}>{event.summary}</span>)}</section>:null}
    </main>
  );
}
