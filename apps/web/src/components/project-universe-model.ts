import {multiplyQuaternion,rotateVector,spinQuaternion} from './graph-motion';
import type {ProjectSummaryView} from '../lib/project-summary';
export type UniverseProject={workflowId:string;title:string};
export type UniverseVec3=[number,number,number];
export type UniverseQuaternion=[number,number,number,number];
export const UNIVERSE_BUDGET={projects:12,sessions:120,links:120} as const;
export function universeId(workflowId:string,sessionId?:string){return JSON.stringify(sessionId===undefined?['project',workflowId]:['session',workflowId,sessionId]);}
function projectTilt(workflowId:string):UniverseQuaternion{let hash=0;for(const char of workflowId)hash=(hash*31+char.charCodeAt(0))>>>0;const x=(12+hash%24)*Math.PI/360,y=(-18+(hash>>>8)%37)*Math.PI/360;return [...multiplyQuaternion([Math.sin(x),0,0,Math.cos(x)],[0,Math.sin(y),0,Math.cos(y)])];}
export function buildProjectUniverse(projects:UniverseProject[],summaries:Record<string,ProjectSummaryView>,selectedWorkflowId:string|null,page=0){
 const visible=projects.slice(Math.max(0,page)*12,Math.max(0,page)*12+12);
 const sessions:Array<{id:string;workflowId:string;sessionId:string;title:string;parentId:string|null;depth:number;local:UniverseVec3;world:UniverseVec3;quaternion:UniverseQuaternion;trunkRevisionId:string}>=[];
 const links:Array<{id:string;source:string;target:string;workflowId:string;trunkRevisionId:string}>=[];
 const share=Math.floor(120/Math.max(visible.length,1));
 const allocations=new Map(visible.map(p=>{const v=summaries[p.workflowId];return [p.workflowId,v?.status==='ready'&&v.data.workflowId===p.workflowId?Math.min(share,v.data.sessions.length):0];}));
 const spare=120-[...allocations.values()].reduce((a,b)=>a+b,0);if(selectedWorkflowId&&allocations.has(selectedWorkflowId))allocations.set(selectedWorkflowId,allocations.get(selectedWorkflowId)!+spare);
 const containers=visible.map((project,index)=>{
  const angle=index*2*Math.PI/Math.max(visible.length,1),distance=Math.max(260,visible.length*130/Math.PI),world:UniverseVec3=[distance*Math.cos(angle),distance*Math.sin(angle),distance*.48*Math.sin(angle*2+.4)];
  const quaternion=projectTilt(project.workflowId);
  const view=summaries[project.workflowId];const ready=view?.status==='ready'&&view.data.workflowId===project.workflowId?view.data:null;
  const status=ready?'ready':view?.status==='loading'&&view.workflowId===project.workflowId?'loading':view?.status==='error'&&view.workflowId===project.workflowId?'error':'unknown';
  let quarantined=0,shown=0;
  if(ready){
   const counts=new Map<string,number>();for(const s of ready.sessions)counts.set(s.sessionId,(counts.get(s.sessionId)??0)+1);
   const byId=new Map(ready.sessions.map(s=>[s.sessionId,s]));
   const validity=new Map<string,boolean>();
   const valid=(id:string)=>{if(validity.has(id))return validity.get(id)!;const path:string[]=[],seen=new Set<string>();let current:string|null=id,result=true;while(current!==null){if(validity.has(current)){result=validity.get(current)!;break;}if(seen.has(current)||counts.get(current)!==1){result=false;break;}seen.add(current);path.push(current);const item=byId.get(current);if(!item){result=false;break;}current=item.parentSessionId;}for(const item of path)validity.set(item,result);return result;};
   const accepted=ready.sessions.filter(s=>valid(s.sessionId));quarantined=ready.sessions.length-accepted.length;
   const children=new Map<string|null,typeof accepted>();for(const s of accepted){const siblings=children.get(s.parentSessionId)??[];siblings.push(s);children.set(s.parentSessionId,siblings);}for(const list of children.values())list.sort((a,b)=>a.sessionId.localeCompare(b.sessionId));
   const queue=(children.get(null)??[]).map(s=>({s,depth:0,parentWorld:world}));
   while(queue.length&&sessions.length<120&&shown<(allocations.get(project.workflowId)??0)){const {s,depth,parentWorld}=queue.shift()!;const siblings=children.get(s.parentSessionId)!,ordinal=siblings.indexOf(s),theta=ordinal*2*Math.PI/Math.max(siblings.length,1)+depth*.45;
    const radius=depth===0?65:Math.max(6,36/(depth+1));const local:UniverseVec3=[radius*Math.cos(theta),radius*Math.sin(theta),depth===0?0:radius*.4*Math.sin(theta)];const relative=rotateVector(quaternion,local);const position:UniverseVec3=[parentWorld[0]+relative[0],parentWorld[1]+relative[1],parentWorld[2]+relative[2]];
    const id=universeId(project.workflowId,s.sessionId),parentId=s.parentSessionId===null?null:universeId(project.workflowId,s.parentSessionId);
    sessions.push({id,workflowId:project.workflowId,sessionId:s.sessionId,title:s.title,parentId,depth,local,world:position,quaternion:[...quaternion],trunkRevisionId:ready.trunkRevisionId});shown++;
    if(parentId&&links.length<120)links.push({id:JSON.stringify(['branch',project.workflowId,s.parentSessionId,s.sessionId]),source:parentId,target:id,workflowId:project.workflowId,trunkRevisionId:ready.trunkRevisionId});
    for(const child of children.get(s.sessionId)??[])queue.push({s:child,depth:depth+1,parentWorld:position});
   }
  }
  return {...project,id:universeId(project.workflowId),world,quaternion,radius:100,status,quarantined:ready?quarantined:null,shownSessions:shown,omittedSessions:ready?ready.sessions.length-shown:null,trunkRevisionId:ready?.trunkRevisionId??null,totalSessions:ready?.sessions.length??null};
 });
 return {projects:containers,sessions,links,omittedProjects:projects.length-visible.length,pages:Math.ceil(projects.length/12),page,center:{kind:'presentation_only' as const,world:[0,0,0] as UniverseVec3}};
}

export function universePoses(model:ReturnType<typeof buildProjectUniverse>,time:number){
 const poses=new Map<string,{world:UniverseVec3;quaternion:UniverseQuaternion}>();
 for(const project of model.projects){const orbit:UniverseQuaternion=[0,0,Math.sin(time*.025),Math.cos(time*.025)];poses.set(project.id,{world:[...rotateVector(orbit,project.world)],quaternion:[...multiplyQuaternion(project.quaternion,spinQuaternion('ring',time))]});}
 for(const session of model.sessions){const parent=poses.get(session.parentId??universeId(session.workflowId));if(!parent)continue;const orbit:UniverseQuaternion=[0,0,Math.sin(time*.1),Math.cos(time*.1)];const relative=rotateVector(parent.quaternion,rotateVector(orbit,session.local));poses.set(session.id,{world:[parent.world[0]+relative[0],parent.world[1]+relative[1],parent.world[2]+relative[2]],quaternion:[...multiplyQuaternion(parent.quaternion,spinQuaternion(session.depth===0?'bar':'sphere',time))]});}
 return poses;
}

/** Renderer-owned sampling state; no component-render closure is mutated by frame callbacks. */
export class UniversePoseSampler {
 private sampledTime=0;
 private sampled:ReturnType<typeof universePoses>;
 constructor(private model:ReturnType<typeof buildProjectUniverse>){this.sampled=universePoses(model,0);}
 pose=(id:string,time:number)=>{if(time!==this.sampledTime){this.sampled=universePoses(this.model,time);this.sampledTime=time;}return this.sampled.get(id);};
}
