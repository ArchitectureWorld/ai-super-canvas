'use client';
import{useEffect,useRef,useState,type FormEvent,type ReactNode}from'react';
import{ChatMarkdown}from'./chat-markdown';
export interface ConversationMessage{id:string;role:'person'|'assistant'|'system';author:string;text:string;attachments?:ReactNode;actions?:ReactNode;content?:ReactNode;focused?:boolean;onSelectText?:(text:string)=>void}
export function shouldSubmitChat(event:{key:string;shiftKey:boolean;nativeEvent:{isComposing?:boolean;keyCode?:number}}){return event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing&&event.nativeEvent.keyCode!==229;}
export function followsLatestChat(scroll:{scrollHeight:number;scrollTop:number;clientHeight:number}){return scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<=80;}
export function ConversationSurface({scopeKey,messages,draft,onDraft,onSend,onRegenerate,onStop,stopDisabled=false,busy,disabled=false,attachmentsPending=false,hasAttachments=false,inputLabel='消息',tools,note,empty,placeholder='发消息…',status,composerVisible=true}:{scopeKey:string;messages:ConversationMessage[];draft:string;onDraft:(text:string)=>void;onSend:(event:FormEvent<HTMLFormElement>)=>void;onRegenerate?:(question:string)=>void;onStop?:()=>void;stopDisabled?:boolean;busy:boolean;disabled?:boolean;attachmentsPending?:boolean;hasAttachments?:boolean;inputLabel?:string;tools?:ReactNode;note?:ReactNode;empty?:ReactNode;placeholder?:string;status?:ReactNode;composerVisible?:boolean}){
 const scroll=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null),follow=useRef(true),sourceRow=useRef<HTMLElement>(null),reviewingSource=useRef(false);
 const[newMessages,setNewMessages]=useState(false),[feedback,setFeedback]=useState('');
 const last=messages.at(-1),updateKey=last?`${last.id}:${last.text}`:'';
 const sources=messages.filter(message=>message.focused);
 const sourceId=sources.length===1&&messages.filter(message=>message.id===sources[0].id).length===1?sources[0].id:null;
 useEffect(()=>{reviewingSource.current=false;follow.current=true;setNewMessages(false);setFeedback('');},[scopeKey]);
 useEffect(()=>{
  const history=scroll.current,row=sourceRow.current;
  if(sourceId===null||!history||!row||!history.contains(row)){reviewingSource.current=false;return;}
  reviewingSource.current=true;follow.current=false;setNewMessages(true);
  // Scroll only this history pane; scrollIntoView can move outer Canvas ancestors.
  const top=history.getBoundingClientRect().top+history.clientTop;
  const bottom=top+history.clientHeight;
  const bounds=row.getBoundingClientRect();
  const offset=bounds.top<top?bounds.top-top:bounds.bottom>bottom?Math.min(bounds.top-top,bounds.bottom-bottom):0;
  if(offset)history.scrollTop=Math.max(0,Math.min(history.scrollHeight-history.clientHeight,history.scrollTop+offset));
 },[scopeKey,sourceId]);
 useEffect(()=>{const element=scroll.current;if(!element||reviewingSource.current)return;if(follow.current){element.scrollTop=element.scrollHeight;setNewMessages(false);}else if(updateKey)setNewMessages(true);},[scopeKey,updateKey,busy]);
 useEffect(()=>{const element=input.current;if(element){element.style.height='auto';element.style.height=`${Math.min(element.scrollHeight,168)}px`;}},[draft]);
 const canSend=!disabled&&!busy&&!attachmentsPending&&(!!draft.trim()||hasAttachments);
 const send=(event:FormEvent<HTMLFormElement>)=>{if(!canSend){event.preventDefault();return;}reviewingSource.current=false;follow.current=true;onSend(event);};
 const toBottom=()=>{if(scroll.current){reviewingSource.current=false;follow.current=true;scroll.current.scrollTop=scroll.current.scrollHeight;setNewMessages(false);}};
 const edit=(text:string)=>{onDraft(text);input.current?.focus();setFeedback('已加入输入框。编辑后将发送为新消息，原消息保留。');};
 return <section className="conversation-surface" data-testid="conversation-surface">
  <div className="personal-chat-scroll conversation-history" ref={scroll} aria-label="会话消息" onScroll={event=>{if(reviewingSource.current)return;follow.current=followsLatestChat(event.currentTarget);if(follow.current)setNewMessages(false);}}>
   <div className="personal-chat-conversation">{messages.length?messages.map((item,index)=>{const question=item.role==='assistant'?messages.slice(0,index).reverse().find(message=>message.role==='person'):undefined;return <article className={`personal-chat-message from-${item.role==='person'?'person':item.role==='system'?'system':'assistant'}`} key={item.id} data-message-ref={item.id} data-message-id={item.id} ref={item.id===sourceId?sourceRow:undefined} data-source-focused={item.id===sourceId?true:undefined}><div className="chat-message-author">{item.author}</div><div data-message-text={item.id} onMouseUp={event=>{const selection=window.getSelection();if(selection&&selection.rangeCount&&event.currentTarget.contains(selection.anchorNode)&&event.currentTarget.contains(selection.focusNode))item.onSelectText?.(selection.toString());}}>{item.content??<ChatMarkdown text={item.text}/>}</div> {item.attachments}<div className="conversation-message-actions"><button type="button" aria-label={`复制消息 ${item.id}`} onClick={()=>{void(async()=>{try{await navigator.clipboard.writeText(item.text);setFeedback('已复制消息');}catch{setFeedback('复制失败，请选中正文复制。');}})();}}>复制消息</button>{item.role==='person'?<button type="button" disabled={busy||disabled} title="将原文加入输入框，修改后发送新消息；不改写历史" onClick={()=>edit(item.text)}>编辑为新消息</button>:null}{question&&question.text.trim()&&!question.attachments&&onRegenerate&&index===messages.length-1?<button type="button" disabled={busy||disabled||attachmentsPending} title="基于同一提问追加新回答，保留原回答" onClick={()=>onRegenerate(question.text)}>重新生成</button>:null}{item.actions}</div></article>;}):empty??<div className="chat-empty-state"><h2>开始这段探索</h2><p>从一个问题、一段想法或一份材料开始。</p></div>}{busy?<div className="chat-pending" role="status"><span/>正在处理…{!onStop?' 当前服务未提供远端停止。':null}</div>:null}</div>
  </div>
  {composerVisible?<div className="personal-chat-composer-area">{newMessages?<button type="button" className="chat-jump-latest" onClick={toBottom}>查看最新消息 ↓</button>:null}{status}<form className="personal-chat-composer" data-testid="chat-composer" onSubmit={send}><textarea ref={input} aria-label={inputLabel} placeholder={placeholder} value={draft} maxLength={12000} rows={1} disabled={disabled} onChange={event=>onDraft(event.target.value)} onKeyDown={event=>{if(shouldSubmitChat(event)){event.preventDefault();if(canSend)event.currentTarget.form?.requestSubmit();}}}/><div className="chat-composer-tools">{tools}<span className="chat-keyboard-hint">Enter 发送 · Shift+Enter 换行</span>{busy&&onStop?<button type="button" aria-label="停止生成" disabled={stopDisabled} title={stopDisabled?'正在确认运行请求，请稍候':undefined} onClick={onStop}>停止</button>:null}<button className="chat-send-button chat-icon-button" aria-label="发送" title="发送" type="submit" disabled={!canSend}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button></div>{note}</form>{feedback?<p role="status" className="conversation-feedback">{feedback}</p>:null}<p className="chat-composer-note">AI 可能会出错，请核实重要信息。</p></div>:null}
 </section>;
}
