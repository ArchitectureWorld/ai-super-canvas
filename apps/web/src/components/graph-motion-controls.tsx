import React from 'react';
import {normalizeMotion,type MotionSettings} from './graph-motion';
export function GraphMotionControls({settings,systemReduced,onChange}:{settings:MotionSettings;systemReduced:boolean;onChange:(settings:MotionSettings)=>void}){
 const slider=(name:'speed'|'tilt'|'glow'|'density',label:string,min:number,max:number,step:number)=>React.createElement('label',{key:name},label,React.createElement('input',{type:'range','aria-label':label,min,max,step,value:settings[name],onChange:(event:React.ChangeEvent<HTMLInputElement>)=>onChange(normalizeMotion({...settings,[name]:Number(event.target.value)}))}),React.createElement('span',null,name==='speed'?`${settings[name].toFixed(1)}×`:name==='tilt'?`${settings[name]}°`:settings[name].toFixed(1)));
 return React.createElement('div',{className:'graph-motion-controls','aria-label':'三维动态控制'},
 React.createElement('p',null,'几何与容器仅用于展示，不表示项目规模或真实层级。长条、环、球按节点类型展示；光点与事实线没有箭头。展示疏密仅调整间距，不改变事实数量。二维保持静态。'),
 React.createElement('div',{className:'graph-toolbar'},React.createElement('button',{type:'button','aria-pressed':settings.paused,onClick:()=>onChange({...settings,paused:!settings.paused})},settings.paused?'继续动态':'暂停动态'),React.createElement('label',null,React.createElement('input',{type:'checkbox','aria-label':'减少动态',checked:settings.reduced||systemReduced,disabled:systemReduced,onChange:(event:React.ChangeEvent<HTMLInputElement>)=>onChange({...settings,reduced:event.target.checked})}),'减少动态'),slider('speed','动态速度',0,2,.1),slider('tilt','展示倾角',0,45,1),slider('glow','光晕强度',0,1,.1),slider('density','展示疏密',.6,1.4,.1)),
 React.createElement('p',null,systemReduced?'系统减少动态已开启；相机、选择与证据仍可操作。':'暂停或减少动态时仍可选择事实、查看证据和转动相机。'),React.createElement('p',null,'速度、光晕、倾角和展示疏密是初值可调，视觉样式尚未定稿。'));
}
