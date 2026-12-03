import {graphPalette,type Theme} from '../lib/theme';
import {scopedGraphSliceSchema,scopedWhoGraphSliceSchema,type ScopedGraphSlice,type ScopedWhoGraphSlice} from '@ai-super-canvas/core';
export type GraphDisplaySlice=ScopedGraphSlice|(ScopedWhoGraphSlice&{documentStructure?:never;derivedSummary?:never;reviewedCodeSuggestions?:never});
export type GraphData={nodes:Array<GraphDisplaySlice['graphSlice']['nodes'][number]>;edges:Array<GraphDisplaySlice['graphSlice']['edges'][number]&{displayFromId?:string;displayToId?:string}>;semanticNodes?:Array<GraphDisplaySlice['graphSlice']['nodes'][number]>};
export type GraphSelection={kind:'node'|'edge';id:string}|null;
export interface GraphViewState {mode:'2d'|'3d';selection:GraphSelection;query:string;nodeType:string;edgeType:string}
export const initialGraphView:GraphViewState={mode:'2d',selection:null,query:'',nodeType:'',edgeType:''};
export type GraphViewAction={type:'mode';mode:GraphViewState['mode']}|{type:'select';selection:GraphSelection}|{type:'filter';name:'query'|'nodeType'|'edgeType';value:string}|{type:'invalidate'};
export function graphViewReducer(state:GraphViewState,action:GraphViewAction):GraphViewState{switch(action.type){case 'mode':return {...state,mode:action.mode};case 'select':return {...state,selection:action.selection};case 'filter':return {...state,[action.name]:action.value};case 'invalidate':return {...initialGraphView};}}
export function combinedGraph(graph:GraphDisplaySlice):GraphData {
 // Validate the complete envelope so document membership, endpoints and watermarks agree.
 const checked=graph.graphSlice.graph==='me_who'?scopedWhoGraphSliceSchema.parse(graph):graph.documentStructure||graph.derivedSummary?scopedGraphSliceSchema.parse(graph):graph;
 if(checked.graphSlice.graph==='me_who')return {nodes:[...checked.graphSlice.nodes],edges:[...checked.graphSlice.edges]};
 return {nodes:[...checked.graphSlice.nodes,...(('documentStructure' in checked?checked.documentStructure?.nodes:undefined)??[])],edges:[...checked.graphSlice.edges,...(('documentStructure' in checked?checked.documentStructure?.edges:undefined)??[])]};
}
export function visibleGraph(graph:GraphDisplaySlice,state:GraphViewState):GraphData{
 const display=combinedGraph(graph);
 const index=new Map((graph.derivedSummary?.entries??[]).map(entry=>[entry.objectId,`${entry.text} ${entry.sourceRefs.map(ref=>{const a=ref.source_anchor.value;return `${a.source_id} ${a.source_revision} ${a.snapshot_hash}`;}).join(' ')}`]));
 const query=state.query.trim().toLocaleLowerCase();const match=(text:string)=>text.toLocaleLowerCase().includes(query);
 const allowed=display.nodes.filter(n=>!state.nodeType||n.type===state.nodeType);const ids=new Set(allowed.map(n=>n.id));
 const labels=new Map(allowed.map(n=>[n.id,n.label]));
 const edges=display.edges.filter(e=>ids.has(e.from_id)&&ids.has(e.to_id)&&(!state.edgeType||e.type===state.edgeType)&&(!query||match(`${e.id} ${e.type} ${labels.get(e.from_id)} ${labels.get(e.to_id)} ${index.get(e.id)??''}`)));
 const endpoints=new Set(edges.flatMap(e=>[e.from_id,e.to_id]));
 const nodes=allowed.filter(n=>state.edgeType?endpoints.has(n.id):!query||match(`${n.id} ${n.label} ${n.type} ${index.get(n.id)??''}`)||endpoints.has(n.id));
 return {nodes,edges};
}
export function layoutGraph(data:GraphData){return {nodes:data.nodes.map((node,index)=>({...structuredClone(node),x:360+240*Math.cos(index*2*Math.PI/Math.max(data.nodes.length,1)),y:220+145*Math.sin(index*2*Math.PI/Math.max(data.nodes.length,1)),z:0})),links:data.edges.map(edge=>({...structuredClone(edge),source:edge.displayFromId??edge.from_id,target:edge.displayToId??edge.to_id}))};}
// A visual layout only: dense motion scenes must not stack all fact meshes on
// the fixed 2D ring. Spread centers deterministically without adding hierarchy,
// changing geometry sizes, or altering domain identities and relationships.
export function layoutMotionGraph(data:GraphData){
 const payload=layoutGraph(data),count=payload.nodes.length;
 if(count<=24)return payload;
 const radius=Math.max(240,26*Math.sqrt(count)),angle=Math.PI*(3-Math.sqrt(5));
 payload.nodes.forEach((node,index)=>{const y=1-2*(index+.5)/count,r=Math.sqrt(1-y*y),theta=index*angle;node.x=360+radius*r*Math.cos(theta);node.y=220+radius*y;node.z=radius*r*Math.sin(theta);});
 return payload;
}
export function graphEmphasis(data:GraphData,selection:GraphSelection){const nodes=new Set<string>();const edges=new Set<string>();if(selection?.kind==='node')nodes.add(selection.id);for(const edge of data.edges){if(selection?.kind==='edge'&&edge.id===selection.id||selection?.kind==='node'&&(edge.from_id===selection.id||edge.to_id===selection.id||edge.displayFromId===selection.id||edge.displayToId===selection.id)){nodes.add(edge.displayFromId??edge.from_id);nodes.add(edge.displayToId??edge.to_id);edges.add(edge.id);}}return {nodes,edges};}
export function typeColor(type:string,theme:Theme='dark'){const colors=graphPalette[theme].types;let hash=0;for(const c of type)hash=(hash*31+c.charCodeAt(0))>>>0;return colors[hash%colors.length];}
const relationSemantics:Record<string,{verb:string;caution?:string}>={
 DOCUMENT_CONTAINS:{verb:'文稿结构包含',caution:'仅结构经人工审阅；主张未经验证'},
 AUTHORED_REFERENCE:{verb:'作者显式引用',caution:'引用未经验证；不推断科学关系'},
 STATIC_REFERENCES:{verb:'已校验的静态词法引用',caution:'有限 Python 子集；运行时未观察'},
 STATIC_CALLS:{verb:'静态分析调用关系',caution:'运行时未观察'},
 CODE_CONTAINS:{verb:'静态分析包含关系',caution:'运行时未观察'},
 STATIC_DEPENDS_ON:{verb:'静态分析依赖关系',caution:'运行时未观察'},
 SUGGESTED_CODE_RELATION:{verb:'静态分析跨平台建议关系',caution:'运行时未观察；路径未验证'},
 HAS_DECISION:{verb:'记录决策',caution:'不代表已实施或已执行'},
 HAS_TASK:{verb:'包含任务',caution:'不代表已完成'},
 HAS_ISSUE:{verb:'记录问题'},
 HAS_CONSTRAINT:{verb:'记录约束'},
 PREFERS:{verb:'记录偏好'},
 HAS_COLLABORATION_RULE:{verb:'记录协作规则'},
 SUPERSEDES:{verb:'替代旧记录',caution:'不代表已实施或已执行'},
};
export function relationTypeLabel(type:string){const semantics=relationSemantics[type];return `${type} · ${semantics?.verb??'语义未标注'}${semantics?.caution?`（${semantics.caution}）`:''}`;}
export function sourceKindLabel(type:string){return type==='document_structure'?'版本化文稿结构（document_structure）· unverified':type==='code_structure'?'版本化代码结构（code_structure）':type==='conversation_message'?'版本化会话消息（conversation_message）':`${type}（来源类型未标注）`;}
export function relationLabel(edge:GraphData['edges'][number],data:GraphData){const labels=new Map((data.semanticNodes??data.nodes).map(n=>[n.id,n.label]));const from=labels.get(edge.from_id)??edge.from_id,to=labels.get(edge.to_id)??edge.to_id,semantics=relationSemantics[edge.type];return `起点 ${from} · 关系 ${edge.type} · 终点 ${to} · 方向语义：${from} ${semantics?.verb??'语义未标注'} ${to}${semantics?.caution?`（${semantics.caution}）`:''}`;}

/** Display-only contraction of currently authorized, explicitly confirmed containment.
 * Original IDs, semantic endpoints and source refs remain the evidence authority.
 */
export function collapsedGraph(data:GraphData,collapsed:ReadonlySet<string>){
 const ids=new Set(data.nodes.map(node=>node.id));
 const counts=new Map<string,number>();for(const node of data.nodes)counts.set(node.id,(counts.get(node.id)??0)+1);
 const confirmed=(object:GraphData['nodes'][number]|GraphData['edges'][number])=>object.authority==='human_confirmed'&&object.confirmation_status==='human_confirmed';
 const parents=new Map<string,Set<string>>();
 for(const edge of data.edges){
  if(!confirmed(edge)||!['CODE_CONTAINS','DOCUMENT_CONTAINS'].includes(edge.type)||!ids.has(edge.from_id)||!ids.has(edge.to_id))continue;
  const incoming=parents.get(edge.to_id)??new Set<string>();incoming.add(edge.from_id);parents.set(edge.to_id,incoming);
 }
 const ancestors=new Map<string,string[]>();
 for(const node of data.nodes){
  const path:string[]=[],visited=new Set<string>([node.id]);let current=node.id,valid=counts.get(current)===1;
  while(valid&&parents.has(current)){
   const incoming=parents.get(current)!;if(incoming.size!==1){valid=false;break;}
   const parent=[...incoming][0]!;if(visited.has(parent)||counts.get(parent)!==1){valid=false;break;}
   visited.add(parent);path.push(parent);current=parent;
  }
  if(valid)ancestors.set(node.id,path);
 }
 const groups=data.nodes.filter(node=>confirmed(node)&&(node.type==='DocumentVersion'||node.properties?.native_kind==='Folder')).map(node=>{
  const members=data.nodes.filter(child=>ancestors.get(child.id)?.includes(node.id)).map(child=>child.id);
  const within=new Set([node.id,...members]);return {id:node.id,label:node.label,members,hiddenEdges:data.edges.filter(edge=>within.has(edge.from_id)&&within.has(edge.to_id)&&(edge.from_id!==node.id||edge.to_id!==node.id)).length};
 }).filter(group=>group.members.length>0);
 const eligible=new Set(groups.map(group=>group.id));const hiddenBy=new Map<string,string>();
 for(const node of data.nodes){const owner=[...(ancestors.get(node.id)??[])].reverse().find(id=>eligible.has(id)&&collapsed.has(id));if(owner)hiddenBy.set(node.id,owner);}
 const nodes=data.nodes.filter(node=>!hiddenBy.has(node.id));
 const edges=data.edges.flatMap(edge=>{
  if(!ids.has(edge.from_id)||!ids.has(edge.to_id))return [];
  const from=hiddenBy.get(edge.from_id)??edge.from_id,to=hiddenBy.get(edge.to_id)??edge.to_id;
  if(from===to&&(from!==edge.from_id||to!==edge.to_id))return [];
  return [{...edge,...(from!==edge.from_id?{displayFromId:from}:{}),...(to!==edge.to_id?{displayToId:to}:{})}];
 });
 return {data:{nodes,edges,semanticNodes:data.semanticNodes??data.nodes},groups,hiddenBy,ancestors};
}
