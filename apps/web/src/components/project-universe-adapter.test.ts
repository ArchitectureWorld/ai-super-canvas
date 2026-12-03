import {expect,it,vi} from 'vitest';
import {mountGraph3D,cameraShowsPoint,type ForceGraphInstance} from './graph-3d-adapter';
import {buildProjectUniverse,universeId} from './project-universe-model';
it('pins presentation positions and quaternion without adding graph facts',()=>{let payload:{nodes:Array<{x:number}>;links:unknown[]}|undefined;let pose:((mesh:unknown,p:unknown,node:{id:string})=>boolean)|undefined;const instance=new Proxy({},{get:(_,key)=>{if(key==='graphData')return (value:typeof payload)=>{payload=value;return instance;};if(key==='nodePositionUpdate')return (value:typeof pose)=>{pose=value;return instance;};if(key==='controls')return ()=>undefined;return ()=>instance;}}) as ForceGraphInstance;const root=new EventTarget();const host={clientWidth:400,getRootNode:()=>root,replaceChildren:()=>{}} as unknown as HTMLElement;const mounted=mountGraph3D(host,()=>instance,{data:{nodes:[],edges:[]},selection:null,onSelect:()=>{},presentation:{nodes:[{id:'p',label:'P',type:'project',world:[2,3,4],quaternion:[0,0,0,1]}],links:[],label:()=> 'source'}});expect(payload?.nodes[0].x).toBe(2);const mesh={position:{set:vi.fn()},quaternion:{set:vi.fn()}};expect(pose?.(mesh,{}, {id:'p'})).toBe(true);expect(mesh.position.set).toHaveBeenCalledWith(2,3,4);expect(mesh.quaternion.set).toHaveBeenCalledWith(0,0,0,1);mounted.dispose();});
it('preserves topology and camera fitting when only motion settings change',()=>{const calls:unknown[]=[];const instance=new Proxy({},{get:(_,key)=>{if(key==='graphData')return (data:unknown)=>{calls.push(data);return instance;};if(key==='controls')return ()=>undefined;return ()=>instance;}}) as ForceGraphInstance;const host={clientWidth:400,getRootNode:()=>new EventTarget(),replaceChildren:()=>{}} as unknown as HTMLElement;const nodes=[{id:'p',label:'P',type:'project',world:[0,0,0] as [number,number,number],quaternion:[0,0,0,1] as [number,number,number,number]}],links:[]=[],data={nodes:[],edges:[]};const props={data,selection:null,onSelect:()=>{},presentation:{nodes,links,label:()=>'',motion:{paused:false,reduced:false,speed:1,tilt:0,glow:0,density:1}}};const mounted=mountGraph3D(host,()=>instance,props);mounted.update({...props,presentation:{...props.presentation,motion:{...props.presentation.motion,paused:true}}});expect(calls).toHaveLength(1);mounted.dispose();});
it('does not rebuild or refit an equivalent hierarchy from a fresh authorized summary object',()=>{const payloads:unknown[]=[];const instance=new Proxy({},{get:(_,key)=>{if(key==='graphData')return (data:unknown)=>{payloads.push(data);return instance;};if(key==='controls')return ()=>undefined;return ()=>instance;}}) as ForceGraphInstance;const host={clientWidth:400,getRootNode:()=>new EventTarget(),replaceChildren:()=>{}} as unknown as HTMLElement;const props={data:{nodes:[],edges:[]},selection:null,onSelect:()=>{},presentation:{nodes:[{id:'p',label:'P',type:'project',world:[0,0,0] as [number,number,number],quaternion:[0,0,0,1] as [number,number,number,number]}],links:[],label:()=> 'first revision'}};const mounted=mountGraph3D(host,()=>instance,props);mounted.update({...props,presentation:{...props.presentation,nodes:props.presentation.nodes.map(n=>({...n,label:'Updated title',world:[...n.world],quaternion:[...n.quaternion]})),links:[],label:()=> 'next revision'}});expect(payloads).toHaveLength(1);mounted.dispose();});
it('retains presentation fitting when resize arrives before the first tick and fits future resizes',()=>{let tick:(()=>void)|undefined;const frames:Array<()=>void>=[],fit=vi.fn();vi.stubGlobal('requestAnimationFrame',(callback:()=>void)=>{frames.push(callback);return frames.length;});vi.stubGlobal('cancelAnimationFrame',()=>{});const instance=new Proxy({},{get:(_,key)=>{if(key==='onEngineTick')return (callback:()=>void)=>{tick=callback;return instance;};if(key==='zoomToFit')return fit;if(key==='controls')return ()=>undefined;if(key==='scene')return ()=>({updateMatrixWorld:()=>{}});if(key==='getGraphBbox')return ()=>({x:[-1,1],y:[-1,1],z:[-1,1]});return ()=>instance;}}) as ForceGraphInstance;const host={clientWidth:400,getRootNode:()=>new EventTarget(),replaceChildren:()=>{}} as unknown as HTMLElement;try{const mounted=mountGraph3D(host,()=>instance,{data:{nodes:[],edges:[]},selection:null,onSelect:()=>{},presentation:{nodes:[{id:'p',label:'P',type:'project',world:[0,0,0],quaternion:[0,0,0,1]}],links:[],label:()=>''}});mounted.resize();expect(frames).toHaveLength(0);tick?.();expect(frames).toHaveLength(1);frames.shift()?.();expect(fit).toHaveBeenCalledTimes(1);mounted.resize();frames.shift()?.();expect(fit).toHaveBeenCalledTimes(2);mounted.dispose();}finally{vi.unstubAllGlobals();}});

it('uses full host height for an opt-in light-brain presentation without resizing other graph views',()=>{const heights:number[]=[];const instance=new Proxy({},{get:(_,key)=>key==='height'?(v:number)=>{heights.push(v);return instance;}:key==='controls'?()=>undefined:()=>instance}) as ForceGraphInstance;const host={clientWidth:800,clientHeight:760,getRootNode:()=>new EventTarget(),replaceChildren:()=>{}} as unknown as HTMLElement;const mounted=mountGraph3D(host,()=>instance,{data:{nodes:[],edges:[]},selection:null,onSelect:()=>{},presentation:{appearance:'light-brain',nodes:[],links:[],label:()=>''}});expect(heights.at(-1)).toBe(760);mounted.resize();expect(heights.at(-1)).toBe(760);mounted.dispose();});

it('applies a 3D zoom command to the camera without rebuilding authorized nodes',()=>{const payloads:unknown[]=[];const camera=vi.fn((position?:unknown)=>position?instance:{x:0,y:0,z:1000});const instance=new Proxy({},{get:(_,key)=>key==='cameraPosition'?camera:key==='graphData'?(v:unknown)=>{payloads.push(v);return instance;}:key==='controls'?()=>undefined:()=>instance}) as ForceGraphInstance;const host={clientWidth:800,clientHeight:760,getRootNode:()=>new EventTarget(),replaceChildren:()=>{}} as unknown as HTMLElement;const props={data:{nodes:[],edges:[]},selection:null,onSelect:()=>{},presentation:{appearance:'light-brain' as const,nodes:[],links:[],label:()=>''}};const mounted=mountGraph3D(host,()=>instance,props);mounted.update({...props,viewCommand:{version:1,kind:'zoom',factor:.8}});expect(camera).toHaveBeenCalledWith({x:0,y:0,z:800},{x:0,y:0,z:0},200);expect(payloads).toHaveLength(1);mounted.dispose();});

it('hides project labels behind the camera and beyond its clipping range',()=>{const matrixWorldInverse={elements:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},projectionMatrix={elements:[1,0,0,0,0,1,0,0,0,0,-1,-1,0,0,-2,0]};expect(cameraShowsPoint([0,0,-10],{matrixWorldInverse,projectionMatrix})).toBe(true);expect(cameraShowsPoint([0,0,10],{matrixWorldInverse,projectionMatrix})).toBe(false);expect(cameraShowsPoint([0,0,-.5],{matrixWorldInverse,projectionMatrix})).toBe(false);});

it('forwards only the exact visible child and ignores foreign and decorative hits',()=>{
  const owner='workflow-a',other='workflow-b';
  const model=buildProjectUniverse([{workflowId:owner,title:'A'}],{
    [owner]:{status:'ready',data:{workflowId:owner,trunkRevisionId:'revision-a',personRef:'person:fixture',trunkVersion:1,attachmentCount:0,sessions:[
      {sessionId:'root',title:'Main',parentSessionId:null,messageCount:0},
      {sessionId:'child',title:'Child',parentSessionId:'root',messageCount:0}
    ]}}
  },owner);
  let pick:Parameters<ForceGraphInstance['onNodeClick']>[0]|undefined;
  const instance=new Proxy({},{get:(_,key)=>{
    if(key==='controls')return ()=>undefined;
    if(key==='onNodeClick')return (callback:typeof pick)=>{pick=callback;return instance;};
    return ()=>instance;
  }}) as ForceGraphInstance;
  const host={clientWidth:620,clientHeight:480,getRootNode:()=>new EventTarget(),replaceChildren:()=>{}} as unknown as HTMLElement;
  const selected=vi.fn();
  const mounted=mountGraph3D(host,()=>instance,{data:{nodes:[],edges:[]},selection:null,onSelect:selected,presentation:{
    appearance:'light-brain',links:model.links,label:()=>'',
    nodes:[{id:'presentation_only:center',type:'presentation_only',label:'Center',world:[0,0,0],quaternion:[0,0,0,1]},...model.sessions.map(s=>({id:s.id,type:'session',label:s.title,world:s.world,quaternion:s.quaternion}))]
  }});
  try {
    expect(pick).toBeTypeOf('function');
    pick!({id:universeId(owner,'child')});
    pick!({id:universeId(other,'child')});
    pick!({id:'presentation_only:light-field'});
    pick!({id:'presentation_only:center'});
    expect(selected.mock.calls).toEqual([[{kind:'node',id:universeId(owner,'child')}]]);
  } finally {mounted.dispose();}
});
