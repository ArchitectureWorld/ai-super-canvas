import Link from 'next/link';
import type {NavigationClick} from './project-overview-state';
export function PlatformNavigation({me,view,workflowId,chatRef,homeAgentRef,onNavigate}:{me:boolean;view:'chat'|'projects';workflowId:string|null;chatRef:string|null;homeAgentRef?:string|null;onNavigate:(event:NavigationClick&{currentTarget:{href:string}})=>void}){
 const project=workflowId?`&project=${encodeURIComponent(workflowId)}`:'';
 const context=chatRef?`&chat=${encodeURIComponent(chatRef)}`:homeAgentRef?`&homeAgent=${encodeURIComponent(homeAgentRef)}`:'';
 return <nav className="workbench-platform-nav" aria-label="平台板块"><Link href={chatRef?`/?chat=${encodeURIComponent(chatRef)}`:homeAgentRef?`/?homeAgent=${encodeURIComponent(homeAgentRef)}`:'/'} onClick={onNavigate} aria-current={!me&&view==='chat'?'page':undefined}>聊天</Link><Link href={`/?view=projects${context}`} onClick={onNavigate} aria-current={!me&&view==='projects'?'page':undefined}>Canvas项目</Link><Link href={`/?view=me${project}${context}`} onClick={onNavigate} aria-current={me?'page':undefined}>ME知识</Link></nav>;
}
