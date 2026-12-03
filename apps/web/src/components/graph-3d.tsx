 'use client';
import React,{useEffect,useEffectEvent,useLayoutEffect,useRef} from 'react';
import {mountGraph3D,type ForceGraphInstance,type Graph3DProps} from './graph-3d-adapter';
type Factory=new(host:HTMLElement,options:{controlType:string})=>ForceGraphInstance;
let loading:Promise<Factory>|undefined;
function loadLocalGraph():Promise<Factory>{
 if(loading)return loading;
 loading=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/vendor/vendor-3d-force-graph-1.80.0.min.js';script.async=true;
 const detach=()=>{script.onload=null;script.onerror=null;};
 script.onload=()=>{detach();const factory=(window as unknown as {ForceGraph3D?:Factory}).ForceGraph3D;if(factory)resolve(factory);else{loading=undefined;script.remove();reject(new Error('3D_UNAVAILABLE'));}};
 script.onerror=()=>{detach();loading=undefined;script.remove();reject(new Error('3D_UNAVAILABLE'));};document.head.appendChild(script);});return loading;
}
export function Graph3D(props:Graph3DProps&{onFailure:()=>void}){
 const host=useRef<HTMLDivElement>(null);const mounted=useRef<ReturnType<typeof mountGraph3D>|null>(null);
 const current=useEffectEvent(()=>props);const fail=useEffectEvent(()=>props.onFailure());
 useLayoutEffect(()=>{let active=true;let resize:ResizeObserver|undefined;const element=host.current;if(!element)return;
 const contextLost=(event:Event)=>{event.preventDefault();if(active){mounted.current?.dispose();fail();}};element.addEventListener('webglcontextlost',contextLost,true);
 void loadLocalGraph().then(Factory=>{if(!active)return;try{mounted.current=mountGraph3D(element,node=>new Factory(node,{controlType:'orbit'}),{...current(),onRenderFailure:()=>fail()});resize=new ResizeObserver(()=>mounted.current?.resize());resize.observe(element);}catch{if(active)fail();}},()=>{if(active)fail();});
 return()=>{active=false;resize?.disconnect();element.removeEventListener('webglcontextlost',contextLost,true);mounted.current?.dispose();mounted.current=null;element.replaceChildren();};
 },[]);
 const {data,selection,onSelect,motion,theme,presentation,ariaLabel,viewCommand}=props;
 useEffect(()=>{mounted.current?.update({data,selection,onSelect,motion,theme,presentation,ariaLabel,viewCommand,onRenderFailure:()=>fail()});},[data,selection,onSelect,motion,theme,presentation,ariaLabel,viewCommand]);
 return React.createElement('div',{className:'graph-3d','data-render-theme':theme??'dark',ref:host,'aria-label':ariaLabel??'三维事实关系图（使用下方控件选择节点与关系）'});
}
