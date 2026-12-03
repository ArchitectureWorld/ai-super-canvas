'use client';
import {useState,useSyncExternalStore,type ReactNode} from 'react';
import {ChatIcon,Modal} from './personal-chat-workspace';
import './workbench-shell.css';

const subscribeMobile=(changed:()=>void)=>{const query=window.matchMedia('(max-width: 700px)');query.addEventListener('change',changed);return()=>query.removeEventListener('change',changed);};
const readMobile=()=>window.matchMedia('(max-width: 700px)').matches;

/** Personal navigation lives here; business tools remain inside each section. */
export function WorkbenchShell({brand,navigation,secondary,footer,routeKey,children}:{brand:ReactNode;navigation:ReactNode;secondary?:ReactNode;footer?:ReactNode;routeKey:string;children:ReactNode}){
 const mobile=useSyncExternalStore(subscribeMobile,readMobile,()=>false);
 const [open,setOpen]=useState(false);
 const [previous,setPrevious]=useState({routeKey,mobile});
 if(previous.routeKey!==routeKey||previous.mobile!==mobile){setPrevious({routeKey,mobile});setOpen(false);}
 const sidebar=<><div className="workbench-shell-brand">{brand}</div>{navigation}{secondary?<div className="workbench-shell-secondary">{secondary}</div>:null}<div className="workbench-shell-footer">{footer}</div></>;
 return <div className="workbench-shell" data-testid="workbench-shell">
  {!mobile?<aside className="workbench-shell-sidebar" aria-label="个人工作台导航">{sidebar}</aside>:null}
  <div className="workbench-shell-main">
   <div className="workbench-shell-mobile-bar"><button type="button" aria-label="打开工作台菜单" aria-haspopup="dialog" aria-expanded={open} onClick={()=>setOpen(true)}><ChatIcon name="menu"/><span>个人工作台</span></button></div>
   {children}
  </div>
  {mobile&&open?<Modal label="工作台菜单" className="workbench-shell-drawer" onClose={()=>setOpen(false)} onKeyDown={event=>{if(event.key!=='Tab')return;const items=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),select:not([disabled]),input:not([disabled]),[tabindex="0"]')).filter(item=>item.getClientRects().length>0);const first=items[0],last=items.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}}><div onClick={event=>{if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;const link=event.target instanceof Element?event.target.closest('a[href]'):null;if(link&&(!link.getAttribute('target')||link.getAttribute('target')==='_self'))setOpen(false);}}>{sidebar}</div></Modal>:null}
 </div>;
}
