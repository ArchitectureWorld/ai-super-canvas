import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import type {ReactNode,ReactElement} from 'react';
vi.mock('next/link',()=>({default:({children,...props}:{children:ReactNode})=>React.createElement('a',props,children)}));
import {PlatformNavigation} from './platform-navigation';

it.each([{me:false,view:'chat' as const,label:'聊天'},{me:false,view:'projects' as const,label:'Canvas项目'},{me:true,view:'projects' as const,label:'ME知识'}])('marks only $label as the current primary location',({me,view,label})=>{
 const markup=renderToStaticMarkup(<PlatformNavigation me={me} view={view} workflowId={null} chatRef={null} onNavigate={()=>{}}/>);
 expect(markup.match(/aria-current="page"/g)).toHaveLength(1);
 expect(markup).toContain(`aria-current="page">${label}</a>`);
 expect(markup).toContain('href="/?view=projects"');
 expect(markup).toContain('href="/?view=me"');
});
it('opens the Canvas overview from a project while preserving chat context and ME project route',()=>{
 const onNavigate=vi.fn();
 const tree=PlatformNavigation({me:true,view:'projects',workflowId:'project /&',chatRef:'chat /&',onNavigate});
 const links=React.Children.toArray(tree.props.children) as ReactElement<{href:string;onClick:typeof onNavigate}>[];
 expect(links.map(link=>link.props.href)).toEqual(['/?chat=chat%20%2F%26','/?view=projects&chat=chat%20%2F%26','/?view=me&project=project%20%2F%26&chat=chat%20%2F%26']);
 for(const link of links)expect(link.props.onClick).toBe(onNavigate);
});

it('keeps the frozen home assistant across Canvas and ME navigation',()=>{const markup=renderToStaticMarkup(<PlatformNavigation me={false} view="chat" workflowId={null} chatRef={null} homeAgentRef="agent:bound-home" onNavigate={()=>{}}/>);expect(markup).toContain('href="/?homeAgent=agent%3Abound-home"');expect(markup).toContain('href="/?view=projects&amp;homeAgent=agent%3Abound-home"');expect(markup).toContain('href="/?view=me&amp;homeAgent=agent%3Abound-home"');});
