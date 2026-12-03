 'use client';
import React,{useEffect,useMemo,useReducer,useState} from 'react';
import type {GraphDisplaySlice} from './graph-view-model';
import type {GraphMode} from './graph-mode-preference';
import {GraphEvidencePanel,type ExactEvidence,type ExactEvidenceRequest,type CodeEvidenceResolver,type DocumentEvidenceResolver,type DocumentVersionTarget,type WhoEvidenceResolver} from './graph-evidence-panel';
import {useResolvedTheme} from './theme-preference';
import {Graph2D} from './graph-2d';
import {Graph3D} from './graph-3d';
import {GraphMotionControls} from './graph-motion-controls';
import {normalizeMotion} from './graph-motion';
import {graphViewReducer,initialGraphView,combinedGraph,visibleGraph,collapsedGraph,typeColor,relationLabel,relationTypeLabel,sourceKindLabel,type GraphSelection} from './graph-view-model';
export function GraphExplorer({graph,preferredMode,onModeChange,resolve,resolveWho,resolveCode,resolveDocument,isCurrentScope,onOpenDocumentVersion,onCurrentMessage}:{graph:GraphDisplaySlice;preferredMode?:GraphMode;onModeChange?:(mode:GraphMode)=>void;resolve:(request:ExactEvidenceRequest)=>Promise<ExactEvidence|undefined>;resolveWho?:WhoEvidenceResolver;resolveCode?:CodeEvidenceResolver;resolveDocument?:DocumentEvidenceResolver;isCurrentScope?:()=>boolean;onOpenDocumentVersion?:(target:DocumentVersionTarget)=>void;onCurrentMessage:(sessionId:string,messageId:string)=>void}){
 const theme=useResolvedTheme();
 const [state,dispatch]=useReducer(graphViewReducer,initialGraphView);const [failure,setFailure]=useState(false);
 const displayMode=failure?'2d':preferredMode??state.mode;
 const [motionState,setMotion]=useState(()=>normalizeMotion());const [systemReduced,setSystemReduced]=useState(false);
 useEffect(()=>{if(typeof window==='undefined'||typeof window.matchMedia!=='function')return;const media=window.matchMedia('(prefers-reduced-motion: reduce)');const update=()=>setSystemReduced(media.matches);update();media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
 const settings=normalizeMotion(motionState);const motion=useMemo(()=>normalizeMotion({...motionState,reduced:motionState.reduced||systemReduced}),[motionState,systemReduced]);
 const [collapsed,setCollapsed]=useState<ReadonlySet<string>>(()=>new Set());
 const {query,nodeType,edgeType}=state;
 const filtered=useMemo(()=>visibleGraph(graph,{...initialGraphView,query,nodeType,edgeType}),[graph,query,nodeType,edgeType]);
 const projection=useMemo(()=>collapsedGraph(filtered,collapsed),[filtered,collapsed]);const data=projection.data;
 const select=(selection:GraphSelection)=>{if(isCurrentScope?.()!==false)dispatch({type:'select',selection});};
 const toggleGroup=(id:string)=>{if(isCurrentScope?.()===false)return;setCollapsed(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;});};
 const revealNode=(id:string)=>{if(isCurrentScope?.()===false||!filtered.nodes.some(node=>node.id===id))return;setCollapsed(previous=>{const next=new Set(previous);for(const ancestor of projection.ancestors.get(id)??[])next.delete(ancestor);return next;});select({kind:'node',id});};
 const combined=useMemo(()=>combinedGraph(graph),[graph]);
 const nodeTypes=[...new Set(combined.nodes.map(n=>n.type))].sort();const edgeTypes=[...new Set(combined.edges.map(e=>e.type))].sort();
 const filter=(name:'nodeType'|'edgeType',label:string,types:string[])=>React.createElement('label',{key:name},label,React.createElement('select',{'aria-label':label,value:state[name],onChange:(event:React.ChangeEvent<HTMLSelectElement>)=>dispatch({type:'filter',name,value:event.target.value})},React.createElement('option',{value:''},'全部'),...types.map(type=>React.createElement('option',{key:type,value:type},type))));
 const sourceTypes=[...new Set([...combined.nodes,...combined.edges].flatMap(object=>object.source_refs.map(ref=>ref.source_anchor.type)))].sort();
 const selectedRelation=state.selection?.kind==='edge'?combined.edges.find(edge=>edge.id===state.selection!.id):undefined;
 const selectedVisible=state.selection?(state.selection.kind==='node'?data.nodes:data.edges).some(o=>o.id===state.selection!.id):true;
 return React.createElement('section',{className:'graph-explorer','aria-label':'项目图谱与代码建议浏览','data-graph-mode':displayMode,'data-render-theme':theme,'data-graph-revision':graph.graphRevision},
 React.createElement('h3',null,graph.documentStructure?'项目事实与文稿结构图':'事实关系图'),React.createElement('p',null,`图谱版本 ${graph.graphRevision} · 来源版本 ${graph.sourceWatermarks.map(s=>s.sourceRevision).join(', ')||'尚无'}`),
 React.createElement('p',{'data-testid':'graph-supported-scope'},graph.graphSlice.graph==='me_who'?'本人当前项目的私有 Who：身份来源为已验证 Family 主体；偏好与协作规则仅由明确陈述和人工审核形成。待审候选不等于事实。':`${graph.documentStructure?'项目事实和文稿结构按来源分别说明':'当前默认事实图只展示项目事实'}。私有 Who 在独立视图读取；待审候选不等于事实。`),
 graph.documentStructure?React.createElement('p',null,'文稿结构已由本人确认；内容与引用仍未验证（unverified）'):null,
 graph.derivedSummary?React.createElement('section',{'aria-label':'来源摘要与派生检索','data-derived-generation':graph.derivedSummary.generationId},
 React.createElement('h4',null,'来源摘要 · 未验证（unverified）'),React.createElement('p',null,graph.derivedSummary.text),
 React.createElement('p',null,'摘要仅整理当前有支持的来源记录；选择条目可核对该版本证据。'),
 React.createElement('ul',null,...graph.derivedSummary.entries.map(entry=>React.createElement('li',{key:entry.objectId},
 React.createElement('button',{type:'button','data-derived-object-id':entry.objectId,onClick:()=>{if(!isCurrentScope||isCurrentScope())select({kind:entry.objectKind,id:entry.objectId});}},`摘要定位：${entry.text}`),
 ...entry.sourceRefs.map((ref,i)=>React.createElement('p',{key:i},`${ref.source_anchor.value.source_id} · 来源版本 ${ref.source_anchor.value.source_revision} · 校验值 ${ref.source_anchor.value.snapshot_hash}`)))))):null,

 React.createElement('p',null,'批准的 Decision 是决策事实，不代表已实施或已执行。关系类型与起点、终点按来源记录展示。'),
 React.createElement('div',{className:'graph-toolbar'},...(['2d','3d'] as const).map(mode=>React.createElement('button',{key:mode,type:'button','aria-pressed':displayMode===mode,onClick:()=>{if(mode==='3d')setFailure(false);dispatch({type:'mode',mode});onModeChange?.(mode);}},mode==='2d'?'二维 2D':'三维 3D')),
 React.createElement('label',null,'图谱文本筛选',React.createElement('input',{'aria-label':'图谱文本筛选',value:state.query,onChange:(event:React.ChangeEvent<HTMLInputElement>)=>dispatch({type:'filter',name:'query',value:event.target.value})})),filter('nodeType','节点类型筛选',nodeTypes),filter('edgeType','关系类型筛选',edgeTypes)),
 projection.groups.length?React.createElement('section',{'aria-label':'已确认包含关系组团'},React.createElement('h4',null,'已确认包含关系组团'),React.createElement('p',null,'仅折叠已确认的 Folder 或文稿版本包含结构。跨组线保留每条原关系和方向；组内关系暂时隐藏，展开后恢复。组团不是新知识事实，也不表示跨项目关系。'),...projection.groups.map(group=>React.createElement('div',{key:group.id},React.createElement('button',{type:'button','data-collapse-group-id':group.id,'data-collapsed':collapsed.has(group.id)?'true':'false','aria-expanded':!collapsed.has(group.id),onClick:()=>toggleGroup(group.id)},`${collapsed.has(group.id)?'展开':'折叠'}组团 ${group.label}`),React.createElement('span',null,` · 内部节点 ${group.members.length} · 组内关系 ${group.hiddenEdges}${projection.hiddenBy.has(group.id)?' · 当前在其他折叠组内':''}`))),React.createElement('button',{type:'button',onClick:()=>{if(isCurrentScope?.()!==false)setCollapsed(new Set());}},'展开全部组团')):null,
 React.createElement(GraphMotionControls,{settings,systemReduced,onChange:setMotion}),
 failure?React.createElement('p',{role:'status'},'三维视图暂不可用，已回到二维视图。可继续选择事实与查看证据。'):null,
 React.createElement('div',{className:'graph-legend','aria-label':'图谱类型图例'},...nodeTypes.map(type=>React.createElement('span',{key:`n:${type}`,style:{color:typeColor(type,theme)}},`● 节点 ${type}`)),...edgeTypes.map(type=>React.createElement('span',{key:`e:${type}`,style:{color:typeColor(type,theme)}},`━ 关系 ${relationTypeLabel(type)}`))),
 React.createElement('p',null,'关系方向从起点到终点，以文字表达；线条不使用箭头。'),
 React.createElement('div',{'aria-label':'图谱来源图例'},React.createElement('strong',null,'来源图例：'),...sourceTypes.map(type=>React.createElement('span',{key:type},sourceKindLabel(type))),React.createElement('p',null,'选择事实后可查看来源版本、校验值、确认状态与该版本证据；待审建议独立展示。')),
 !combined.nodes.length&&!combined.edges.length?React.createElement('p',null,'暂无已确认事实'):!data.nodes.length?React.createElement('p',{role:'status'},'当前筛选没有匹配的事实。'):displayMode==='2d'?React.createElement(Graph2D,{data,selection:state.selection,onSelect:select,theme,glow:settings.glow}):React.createElement(Graph3D,{data,selection:state.selection,onSelect:select,theme,motion,onFailure:()=>{setFailure(true);dispatch({type:'mode',mode:'2d'});}}),
 React.createElement('div',{className:'graph-selection-controls','aria-label':'事实选择控件'},React.createElement('h4',null,'选择节点'),...data.nodes.map(node=>React.createElement('button',{key:node.id,type:'button','data-select-node-id':node.id,'aria-pressed':state.selection?.kind==='node'&&state.selection.id===node.id,onClick:()=>select({kind:'node',id:node.id})},`${node.label} · ${node.type}`)),React.createElement('h4',null,'选择关系'),...data.edges.map(edge=>React.createElement('button',{key:edge.id,type:'button','data-select-edge-id':edge.id,'aria-pressed':state.selection?.kind==='edge'&&state.selection.id===edge.id,onClick:()=>select({kind:'edge',id:edge.id})},relationLabel(edge,combined))),React.createElement('button',{type:'button',onClick:()=>select(null)},'清除选择')),
 selectedRelation?React.createElement('section',{'aria-label':'关系内部节点定位','data-relation-id':selectedRelation.id},React.createElement('h4',null,'原关系的实际节点'),React.createElement('p',null,relationLabel(selectedRelation,combined)),React.createElement('p',null,`关系 ID ${selectedRelation.id} · 起点 ID ${selectedRelation.from_id} · 终点 ID ${selectedRelation.to_id}`),...([{id:selectedRelation.from_id,label:'起点'},{id:selectedRelation.to_id,label:'终点'}] as const).map(endpoint=>React.createElement('button',{key:endpoint.label,type:'button','data-reveal-endpoint-id':endpoint.id,disabled:!filtered.nodes.some(node=>node.id===endpoint.id),onClick:()=>revealNode(endpoint.id)},`展开并定位实际${endpoint.label}`)),React.createElement('p',null,'定位仅展开该节点的明确祖先组团，保留其他组团；下方查看该具体节点的既有版本证据。筛选不含端点时请先调整筛选。')):null,
 !selectedVisible?React.createElement('p',{role:'status'},'已选事实被折叠组团或当前筛选隐藏；下方保留其准确证据。'):null,
 React.createElement(GraphEvidencePanel,{graph,reviewedSuggestionsOnly:true,resolve,resolveWho,resolveCode,resolveDocument,isCurrentScope,onOpenDocumentVersion,onCurrentMessage}),
 state.selection?React.createElement(GraphEvidencePanel,{key:`${state.selection.kind}:${state.selection.id}`,graph,selection:state.selection,resolve,resolveWho,resolveCode,resolveDocument,isCurrentScope,onOpenDocumentVersion,onCurrentMessage}):React.createElement('p',null,'选择节点或关系，查看该事实的版本来源与准确证据。'));
}
