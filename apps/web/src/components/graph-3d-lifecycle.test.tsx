import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {mountGraph3D,type ForceGraphInstance} from './graph-3d-adapter';
import {Graph3D} from './graph-3d';
import {GraphExplorer} from './graph-explorer';
import type {ScopedGraphSlice} from '@ai-super-canvas/core';
import type {ReactElement} from 'react';
const hooks=vi.hoisted(()=>({layout:[] as Array<()=>void|(()=>void)>,passive:[] as Array<()=>void|(()=>void)>,failure:false,updates:[] as boolean[],actions:[] as unknown[],refs:[] as Array<{current:unknown}>}));
vi.mock('react',async()=>{const actual=await vi.importActual<typeof import('react')>('react');return {...actual,useSyncExternalStore:(_subscribe:unknown,_snapshot:unknown,server:()=>unknown)=>server(),useRef:()=>{const ref={current:null};hooks.refs.push(ref);return ref;},useState:()=>[hooks.failure,(value:boolean)=>hooks.updates.push(value)],useReducer:(_reducer:unknown,initial:unknown)=>[initial,(action:unknown)=>hooks.actions.push(action)],useMemo:(factory:()=>unknown)=>factory(),useLayoutEffect:(effect:()=>void|(()=>void))=>hooks.layout.push(effect),useEffect:(effect:()=>void|(()=>void))=>hooks.passive.push(effect),useEffectEvent:<T,>(callback:T)=>callback};});
const data={nodes:[],edges:[]};
const props={data,selection:null,onSelect:()=>{}};
beforeEach(()=>{hooks.layout.length=0;hooks.passive.length=0;hooks.failure=false;hooks.updates.length=0;hooks.actions.length=0;hooks.refs.length=0;});
afterEach(()=>vi.unstubAllGlobals());
function orbitBoundary({held=false,broken=false}:{held?:boolean;broken?:boolean}={}){
 const root=new EventTarget();const detachedRoot=new EventTarget();let attached=true;let downCount=0;let upCount=0;let unrelatedCount=0;
 const up:EventListener=()=>{upCount++;};const down:EventListener=(event)=>{downCount++;if('key' in event&&event.key==='Control')root.addEventListener('keyup',up,{capture:true});};
 root.addEventListener('keydown',down,{capture:true});root.addEventListener('keydown',()=>{unrelatedCount++;});
 if(held)root.dispatchEvent(Object.assign(new Event('keydown'),{key:'Control'}));
 const controls={_interceptControlDown:down,_interceptControlUp:up,dispose:()=>{(attached?root:detachedRoot).removeEventListener('keydown',down,{capture:true});}};
 const host=Object.assign(new EventTarget(),{clientWidth:640,getRootNode:()=>attached?root:detachedRoot,replaceChildren:vi.fn(()=>{attached=false;})}) as unknown as HTMLElement;
 const cleanupStates:boolean[]=[];const instance:ForceGraphInstance=new Proxy({},{get:(_,key)=>{if(key==='controls')return ()=>controls;if(key==='renderer')return ()=>({forceContextLoss:vi.fn()});if(key==='_destructor')return ()=>{cleanupStates.push(attached);controls.dispose();};if(key==='graphData'&&broken)return ()=>{throw new Error('partial setup');};return ()=>instance;}}) as ForceGraphInstance;
 return {root,host,instance,cleanupStates,detach:()=>{attached=false;},counts:()=>({downCount,upCount,unrelatedCount})};
}
it('removes the exact original-root keydown listener even after canvas detachment without removing unrelated listeners',()=>{const b=orbitBoundary();const mounted=mountGraph3D(b.host,()=>b.instance,props);b.detach();mounted.dispose();b.root.dispatchEvent(new Event('keydown'));expect(b.counts()).toEqual({downCount:0,upCount:0,unrelatedCount:1});});
it('removes the held-Control keyup listener from its original root using the exact bound callback and capture flag',()=>{const b=orbitBoundary({held:true});const mounted=mountGraph3D(b.host,()=>b.instance,props);mounted.dispose();b.root.dispatchEvent(Object.assign(new Event('keyup'),{key:'Control'}));expect(b.counts().upCount).toBe(0);});
it('removes both original-root listeners on partial initialization failure before clearing the host',()=>{const b=orbitBoundary({held:true,broken:true});expect(()=>mountGraph3D(b.host,()=>b.instance,props)).toThrow('partial setup');b.root.dispatchEvent(new Event('keydown'));b.root.dispatchEvent(new Event('keyup'));expect(b.counts()).toEqual({downCount:1,upCount:0,unrelatedCount:2});expect(b.host.replaceChildren).toHaveBeenCalled();});
it('runs the actual component teardown in the layout phase while the renderer host is still attached',async()=>{const b=orbitBoundary();vi.stubGlobal('window',{ForceGraph3D:class {constructor(){return b.instance;}}});vi.stubGlobal('document',{createElement:()=>({remove:vi.fn()}),head:{appendChild:(script:{onload?:()=>void})=>script.onload?.()}});vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
 const element=Graph3D({...props,onFailure:()=>{throw new Error('unexpected fallback');}});(element.props as {ref:{current:HTMLElement}}).ref.current=b.host;
 const layoutCleanup=hooks.layout.map(effect=>effect());const passiveCleanup=hooks.passive.map(effect=>effect());await Promise.resolve();await Promise.resolve();
 for(const cleanup of layoutCleanup)cleanup?.();b.detach();for(const cleanup of passiveCleanup)cleanup?.();expect(b.cleanupStates).toEqual([true]);
});

it('clears the previous fallback notice when the user explicitly retries 3D',()=>{hooks.failure=true;const graph={graphRevision:1,sourceWatermarks:[],graphSlice:{nodes:[],edges:[]}} as unknown as ScopedGraphSlice;const element=GraphExplorer({graph,resolve:async()=>undefined,onCurrentMessage:()=>{}});const children=(element.props as unknown as {children:ReactElement<{className?:string;children?:ReactElement<{children?:string;onClick:()=>void}>[]}>[]}).children;const toolbar=children.find(child=>child?.props?.className==='graph-toolbar')!;const retry=toolbar.props.children!.find(child=>child.props.children==='三维 3D')!;retry.props.onClick();expect(hooks.updates).toEqual([false]);expect(hooks.actions).toEqual([{type:'mode',mode:'3d'}]);});

it('uses the owner display mode on a newly mounted graph explorer',()=>{
 const graph={graphRevision:1,sourceWatermarks:[],graphSlice:{nodes:[],edges:[]}} as unknown as ScopedGraphSlice;
 const element=GraphExplorer({graph,preferredMode:'3d',resolve:async()=>undefined,onCurrentMessage:()=>{}} as Parameters<typeof GraphExplorer>[0]);
 expect((element.props as {'data-graph-mode':string})['data-graph-mode']).toBe('3d');
});
it('keeps a requested 3D preference when WebGL temporarily falls back to 2D',()=>{
 const graph={graphRevision:1,sourceWatermarks:[],graphSlice:{nodes:[{id:'node:synthetic',type:'Project',label:'Synthetic',properties:{},source_refs:[]}],edges:[]}} as unknown as ScopedGraphSlice;const changed=vi.fn();
 const element=GraphExplorer({graph,preferredMode:'3d',onModeChange:changed,resolve:async()=>undefined,onCurrentMessage:()=>{}} as Parameters<typeof GraphExplorer>[0]);
 const children=(element.props as unknown as {children:ReactElement<{onFailure:()=>void}>[]}).children;const scene=children.find(child=>child?.type===Graph3D);expect(scene).toBeDefined();scene!.props.onFailure();expect(changed).not.toHaveBeenCalled();
 hooks.failure=true;const fallback=GraphExplorer({graph,preferredMode:'3d',onModeChange:changed,resolve:async()=>undefined,onCurrentMessage:()=>{}} as Parameters<typeof GraphExplorer>[0]);expect((fallback.props as {'data-graph-mode':string})['data-graph-mode']).toBe('2d');
});

it('forwards a changed camera command through the mounted React component effect',()=>{const viewCommand={version:4,kind:'zoom' as const,factor:.8};Graph3D({...props,viewCommand,onFailure:()=>{}});const update=vi.fn();hooks.refs[1].current={update};for(const effect of hooks.passive)effect();expect(update).toHaveBeenCalledWith(expect.objectContaining({viewCommand}));});
