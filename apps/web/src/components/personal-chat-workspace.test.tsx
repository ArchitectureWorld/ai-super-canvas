import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import {PersonalChatWorkspace,ChatAssistantPicker,followsLatestChat,shouldSubmitChat,type PersonalChatData} from './personal-chat-workspace';

it('Enter submits while Shift+Enter and composing/229 Enter stay in the editor',()=>{
 const event={key:'Enter',shiftKey:false,nativeEvent:{isComposing:false,keyCode:13}};
 expect(shouldSubmitChat(event)).toBe(true);expect(shouldSubmitChat({...event,shiftKey:true})).toBe(false);expect(shouldSubmitChat({...event,nativeEvent:{isComposing:true,keyCode:13}})).toBe(false);expect(shouldSubmitChat({...event,nativeEvent:{isComposing:false,keyCode:229}})).toBe(false);expect(shouldSubmitChat({...event,key:'a'})).toBe(false);
});
it('follows a reader near the end while leaving earlier history in place',()=>{
 expect(followsLatestChat({scrollHeight:2000,scrollTop:900,clientHeight:1000})).toBe(false);expect(followsLatestChat({scrollHeight:2000,scrollTop:940,clientHeight:1000})).toBe(true);
});
it('keeps controls out of messages, labels the actual assistant/system, and enables attachment-only sends',()=>{
 const chat:PersonalChatData={chat:{threadRef:'thread:bound',agentRef:'agent:old',agentDisplayName:'Bound assistant'},messages:[{messageRef:'m:person',actor:{type:'person'},content:{text:'Personal question'}},{messageRef:'m:system',actor:{type:'system'},content:{text:'System notice'}},{messageRef:'m:assistant',actor:{type:'agent'},content:{text:'**Ready**'}}]};
 const props={chat,chatRef:null,displayName:'Real member',availableAgents:[{agentRef:'agent:old',displayName:'Bound assistant'}],onAssistantChoice:vi.fn(),draft:'',busy:false,attachmentsPending:false,hasAttachments:true,history:<a href="/">首页聊天</a>,navigation:null,attachments:null,projectForms:<form>Conversion</form>,diagnostics:<p>Internal diagnostic</p>,error:null,onDraft:vi.fn(),onSend:vi.fn(),onSelection:vi.fn(),selectedRefs:[],onCloseProject:vi.fn(),connection:null};
 const markup=renderToStaticMarkup(<PersonalChatWorkspace {...props}/>);
 expect(markup).toContain('data-testid="chat-composer"');expect(markup).toContain('data-testid="chat-current-assistant">Bound assistant');expect(markup).toContain('chat-message-author">系统');expect(markup).toContain('chat-message-author">Real member');expect(markup).toContain('personal-chat-message from-system');expect(markup).toContain('personal-chat-message from-person');expect(markup).toMatch(/aria-label="选择聊天助理"[^>]*disabled/);expect(markup).toContain('发送或移除附件后可切换助理');expect(markup).toContain('<strong>Ready</strong>');expect(markup).not.toContain('type="checkbox"');expect(markup).not.toContain('Conversion');expect(markup).not.toContain('class="personal-chat-sidebar"');expect(markup).not.toContain('aria-label="打开聊天历史"');expect(markup).toMatch(/aria-label="发送"[^>]+type="submit"[^>]*>/);expect(markup).not.toMatch(/aria-label="发送"[^>]*disabled/);
 const pending=renderToStaticMarkup(<PersonalChatWorkspace {...props} attachmentsPending={true}/>);expect(pending).toMatch(/aria-label="发送"[^>]*disabled/);
});

it('shows the actual assistant in the closed composer picker for one authorized assistant and disables an empty account list',()=>{const props={agents:[{agentRef:'agent:one',displayName:'Authorized assistant'}],currentAgentRef:'agent:one',currentName:'Authorized assistant',disabled:false,onChoose:vi.fn()};const single=renderToStaticMarkup(<ChatAssistantPicker {...props}/>);expect(single).toContain('aria-label="选择聊天助理"');expect(single).toContain('aria-expanded="false"');expect(single).toContain('Authorized assistant');expect(single).not.toContain('disabled=""');expect(single).not.toContain('role="menu"');const empty=renderToStaticMarkup(<ChatAssistantPicker {...props} agents={[]}/>);expect(empty).toContain('disabled=""');expect(empty).toContain('当前账号暂无可选助理');const blocked=renderToStaticMarkup(<ChatAssistantPicker {...props} disabled={true} disabledReason="发送或移除附件后可切换助理"/>);expect(blocked).toContain('disabled=""');expect(blocked).toContain('aria-expanded="false"');expect(blocked).toContain('发送或移除附件后可切换助理');});
