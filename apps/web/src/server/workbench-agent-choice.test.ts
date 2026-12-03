import {expect,it} from 'vitest';
import {makeWorkbenchHandler} from './workbench-handlers';
const origin='http://127.0.0.1:34000',key='22222222-2222-4222-8222-222222222222';
function setup(legacy=false){
 const posted:string[]=[];let mounts=[{agentRef:'agent:old',displayName:'Old assistant',status:'idle'},{agentRef:'agent:new',displayName:'New assistant',status:'working'},{agentRef:'agent:problem',displayName:'Unavailable',status:'problem'},{agentRef:'agent:hermes-jarvis',displayName:'System administrator',status:'idle'}];
 const family={session:async()=>({familyRef:'family:synthetic',personRef:'person:synthetic',displayName:'Synthetic',contextRef:'actor-context:synthetic',expiresAt:'2099-01-01T00:00:00Z'}),entry:async(_cookie:string,method:string,path:string,body?:unknown)=>{
  if(path==='/api/v1/web-entry/context')return Response.json({context:{defaultAgentRef:'agent:old',...(legacy?{agents:mounts}:{mountedAgents:mounts})}});
  if(path.startsWith('/api/v1/personal-chats?'))return Response.json({protocolVersion:1,scope:'personal',chats:[],nextBeforeChatRef:null});
  const agent=method==='POST'?(body as {agentRef:string}).agentRef:posted.at(-1)!;
  if(method==='POST')posted.push(agent);
  if(path.startsWith('/api/v1/threads/'))return Response.json({messages:[]});
  if(path.startsWith('/api/v1/personal-chats'))return Response.json({protocolVersion:1,chat:{chatRef:'chat:synthetic',threadRef:'thread:synthetic',agentRef:agent,scope:'personal',title:'Synthetic chat',createdAt:'2026-10-10T00:00:00Z',lastActiveAt:'2026-10-10T00:00:00Z',lastSequence:0}});
  throw new Error('FORBIDDEN');
 }};
 const handler=makeWorkbenchHandler({publicOrigin:origin,family,repository:()=>({list:async()=>[],open:async()=>{throw new Error('FORBIDDEN');},reserve:async()=>({fresh:false,phase:'done',workRef:null,result:null})})});
 return {run:(body:unknown)=>handler(new Request(origin+'/api/workbench',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)})),posted:()=>posted,withdraw:()=>{mounts=mounts.filter(a=>a.agentRef!=='agent:new');},single:()=>{mounts=mounts.filter(a=>a.agentRef==='agent:old');}};
}
it('returns only currently mounted usable personal choices without changing the default',async()=>{const s=setup();const response=await s.run({action:'personal-chat-list'});expect(response.status).toBe(200);expect(await response.json()).toMatchObject({availableAgents:[{agentRef:'agent:old',displayName:'Old assistant'},{agentRef:'agent:new',displayName:'New assistant'}],newDefault:{agentRef:'agent:old'}});expect(s.posted()).toEqual([]);});
it('explicit choice creates only the requested mounted agent and preserves legacy default conflict',async()=>{const s=setup();expect((await s.run({action:'personal-chat-create',commandKey:key,expectedAgentRef:'agent:new'})).status).toBe(409);expect(s.posted()).toEqual([]);const response=await s.run({action:'personal-chat-create',commandKey:key,expectedAgentRef:'agent:new',assistantChoice:true});expect(response.status).toBe(200);expect(await response.json()).toMatchObject({chat:{agentRef:'agent:new',agentDisplayName:'New assistant'},newDefault:{agentRef:'agent:old'}});expect(s.posted()).toEqual(['agent:new']);});
it('denies unknown, unavailable or withdrawn choices before native creation, including retry',async()=>{const s=setup();for(const ref of ['agent:foreign','agent:problem','agent:disabled','agent:hermes-jarvis'])expect((await s.run({action:'personal-chat-create',commandKey:key,expectedAgentRef:ref,assistantChoice:true})).status).toBe(403);s.withdraw();expect((await s.run({action:'personal-chat-create',commandKey:key,expectedAgentRef:'agent:new',assistantChoice:true})).status).toBe(403);expect(s.posted()).toEqual([]);});

it('returns the sole authorized assistant rather than hiding the selector data',async()=>{const s=setup();s.single();const response=await s.run({action:'personal-chat-list'});expect(await response.json()).toMatchObject({availableAgents:[{agentRef:'agent:old',displayName:'Old assistant'}]});});
it('rechecks authorization before replaying a previously successful explicit-choice command',async()=>{const s=setup();const command={action:'personal-chat-create',commandKey:key,expectedAgentRef:'agent:new',assistantChoice:true};expect((await s.run(command)).status).toBe(200);s.withdraw();expect((await s.run(command)).status).toBe(403);expect(s.posted()).toEqual(['agent:new']);});

it('does not use a legacy generic Agent directory as proof of personal mounting',async()=>{const s=setup(true);const response=await s.run({action:'personal-chat-list'});expect(await response.json()).toMatchObject({availableAgents:[]});expect((await s.run({action:'personal-chat-create',commandKey:key,expectedAgentRef:'agent:new',assistantChoice:true})).status).toBe(403);expect(s.posted()).toEqual([]);});
