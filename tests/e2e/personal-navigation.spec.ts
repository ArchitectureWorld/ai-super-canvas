import {test,expect,type Page} from '@playwright/test';

test.setTimeout(120_000);

const projectId='11111111-1111-4111-8111-111111111111';
const person='person:navigation-fixture',chatRef='chat:navigation-fixture';
const project={id:projectId,title:'导航验收项目',sourceWorkUri:'ai://family-ai/work/work:navigation-fixture',rootSessionId:'root',trunkRevisionId:'revision:fixture',trunkVersion:1,trunkText:'合成项目主干',blocks:[{id:'root',nodeId:'node:fixture',title:'合成会话',bindingId:'binding:fixture',runtime:'unconfigured',transcriptVersion:0,anchorId:null,messages:[]}],anchors:[]};
const chat={chat:{threadRef:'thread:navigation-fixture',chatRef,title:'保留的聊天主题',agentRef:'agent:fixture',agentDisplayName:'合成助理'},messages:[{messageRef:'message:fixture',actor:{type:'person'},content:{text:'仅供导航验收的历史消息'}}]};
const metadata={status:'unknown'};
async function synthetic(page:Page){
 await page.route('**/api/workbench',async route=>{
  const body=route.request().postDataJSON();
  const values:Record<string,unknown>={session:{personRef:person,displayName:'隔离导航验收',testIdentity:true,realAgentVerified:false},'project-transfer-targets':{projects:[{id:projectId,title:project.title,kind:'shared',role:'owner'}]},projects:{projects:[{id:projectId,title:project.title}]},'personal-chat-list':{agentRef:'agent:fixture',availableAgents:[{agentRef:'agent:fixture',displayName:'合成助理'}],chats:[{chatRef,title:chat.chat.title,agentRef:'agent:fixture'}],nextBeforeChatRef:null},'personal-chat-open':chat,chat,open:project,'code-sources':{protocolVersion:1,workflowId:projectId,sources:[]},'shared-content':{workflowId:projectId,role:'owner',aclVersion:1,transfers:[]},'project-members':{members:[{personRef:person,displayName:'隔离导航验收',role:'owner'}]},'project-member-directory':{people:[{personRef:person,displayName:'隔离导航验收'}]},'project-overview':{protocolVersion:1,scope:{familyRef:'family:fixture',personRef:person},container:{kind:'display_workspace',label:'当前可见工作区',semantics:'presentation_only'},projectSizing:'equal',visibleProjectCount:1,projects:[{workflowId:projectId,title:project.title,contentCounts:{researchQuestions:metadata,materials:metadata,analysisBranches:metadata,outcomes:metadata},parsingCoverage:metadata}],edges:[]},'project-summary':{workflowId:projectId,personRef:person,trunkRevisionId:'22222222-2222-4222-8222-222222222222',trunkVersion:1,attachmentCount:0,sessions:[]},'proposal-list':{proposals:[]}};
  if(!(body.action in values)){console.log('UNEXPECTED_SYNTHETIC_ACTION',body.action);await route.fulfill({status:503,json:{error:'UNAVAILABLE'},headers:{'X-Workbench-Person-Ref':person}});return;}
  await route.fulfill({json:values[body.action],headers:{'X-Workbench-Person-Ref':person}});
 });
 await page.route('**/api/workbench/events**',route=>route.fulfill({contentType:'text/event-stream',body:': isolated navigation fixture\n\n'}));
}
async function openMenu(page:Page){const trigger=page.getByRole('button',{name:'打开工作台菜单'});if(await trigger.isVisible())await trigger.click();return page.getByRole('navigation',{name:'平台板块'});}
async function location(page:Page,label:string){const nav=await openMenu(page);await expect(nav).toHaveCount(1);await expect(nav.locator('[aria-current="page"]')).toHaveText(label);return nav;}
async function bounds(page:Page){return page.evaluate(()=>({width:innerWidth,height:innerHeight,body:document.documentElement.scrollWidth,canvas:(()=>{const x=document.querySelector('.canvas-stage')?.getBoundingClientRect();return x?{x:x.x,y:x.y,width:x.width,height:x.height,right:x.right,bottom:x.bottom}:null})()}));}

test.beforeEach(async({page,baseURL})=>{expect(['127.0.0.1','localhost']).toContain(new URL(baseURL!).hostname);await synthetic(page);});
for(const width of [1440,1024,950,901,701,700,390])test(`personal navigation, theme and route context at ${width}px`,async({page},testInfo)=>{
 await page.setViewportSize({width,height:900});await page.goto('/?chat='+encodeURIComponent(chatRef),{waitUntil:'domcontentloaded'});await expect(page.getByRole('heading',{name:chat.chat.title,exact:true})).toBeVisible();await expect(page.getByLabel('普通聊天输入')).toBeEnabled();await page.getByLabel('普通聊天输入').fill('保留的未发送草稿');
 let nav=await location(page,'聊天');await expect(page.getByRole('button',{name:'新聊天',exact:true})).toHaveCSS('display','flex');await expect(page.getByRole('link',{name:'打开聊天 '+chatRef,exact:true})).toContainText(chat.chat.title);
 if(width>700){const box=await nav.boundingBox();expect(box!.x).toBeLessThan(240);expect(box!.width).toBeLessThan(241);}
 await page.getByLabel('外观主题').selectOption('dark');await expect(page.locator('html')).toHaveAttribute('data-theme','dark');await page.screenshot({path:testInfo.outputPath('chat-dark.png')});
 await nav.getByRole('link',{name:'Canvas项目',exact:true}).click();await expect(page).toHaveURL(/view=projects.*chat=chat%3Anavigation-fixture/);await expect(page.getByTestId('project-overview')).toBeVisible();await expect(page.getByRole('dialog',{name:'工作台菜单'})).toHaveCount(0);
 nav=await location(page,'Canvas项目');await page.getByLabel('外观主题').selectOption('light');await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 await page.getByRole('link',{name:'侧栏打开项目 '+project.title,exact:true}).click();await expect(page.getByRole('region',{name:'项目画布工具栏'})).toBeVisible();await expect(page.getByRole('dialog',{name:'工作台菜单'})).toHaveCount(0);await expect(page.locator('.canvas-stage')).toBeVisible();const toolbar=page.getByRole('region',{name:'项目画布工具栏'});expect((await toolbar.getByRole('heading').boundingBox())!.width).toBeGreaterThanOrEqual(80);for(const button of await toolbar.getByRole('button').all()){const rect=await button.boundingBox();expect(rect!.x).toBeGreaterThanOrEqual(width>700?240:0);expect(rect!.x+rect!.width).toBeLessThanOrEqual(width+1);}const size=await bounds(page);expect(size.body).toBeLessThanOrEqual(width+1);expect(size.canvas!.width).toBeGreaterThan(200);expect(size.canvas!.height).toBeGreaterThan(180);expect(size.canvas!.right).toBeLessThanOrEqual(width+1);expect(size.canvas!.bottom).toBeLessThanOrEqual(901);await page.screenshot({path:testInfo.outputPath('project-light.png')});
 await page.getByRole('button',{name:'来源与会话',exact:true}).click();await expect(page.getByRole('dialog',{name:'项目来源与会话'})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'项目来源与会话'})).not.toBeVisible();
 nav=await location(page,'Canvas项目');await nav.getByRole('link',{name:'ME知识',exact:true}).click();await expect(page).toHaveURL(new RegExp('view=me&project='+projectId));await expect(page.getByRole('heading',{name:'ME · '+project.title,exact:true})).toBeVisible();nav=await location(page,'ME知识');await nav.getByRole('link',{name:'聊天',exact:true}).click();await expect(page.getByRole('heading',{name:chat.chat.title,exact:true})).toBeVisible();await expect(page.getByLabel('普通聊天输入')).toHaveValue('保留的未发送草稿');await expect(page.getByLabel('会话消息')).toContainText(chat.messages[0].content.text);
 await page.goBack();await expect(page).toHaveURL(/view=me/);await page.goForward();await expect(page.getByLabel('普通聊天输入')).toHaveValue('保留的未发送草稿');
 if(width<=700){const trigger=page.getByRole('button',{name:'打开工作台菜单'});await trigger.focus();await page.keyboard.press('Enter');const drawer=page.getByRole('dialog',{name:'工作台菜单'});await expect(drawer).toBeVisible();await page.keyboard.press('Shift+Tab');await expect(drawer.locator(':focus')).toHaveCount(1);await page.keyboard.press('Escape');await expect(drawer).toHaveCount(0);await expect(trigger).toBeFocused();await trigger.click();await page.getByRole('button',{name:'关闭工作台菜单'}).click();await expect(trigger).toBeFocused();await trigger.click();await page.setViewportSize({width:701,height:900});await expect(drawer).toHaveCount(0);await expect(page.getByRole('navigation',{name:'平台板块'})).toBeVisible();await page.setViewportSize({width,height:900});await expect(drawer).toHaveCount(0);}
});

test('ME directory and home assistant context use the same shell',async({page})=>{await page.goto('/?view=me&homeAgent=agent%3Afixture');await expect(page.getByTestId('me-project-directory')).toBeVisible();const nav=await location(page,'ME知识');await expect(nav.getByRole('link',{name:'聊天',exact:true})).toHaveAttribute('href','/?homeAgent=agent%3Afixture');await nav.getByRole('link',{name:'Canvas项目',exact:true}).click();await expect(page).toHaveURL(/view=projects&homeAgent=agent%3Afixture/);await expect(page.getByTestId('workbench-shell')).toHaveCount(1);});

test('mobile current-location link closes the drawer and returns focus',async({page})=>{await page.setViewportSize({width:390,height:844});await page.goto('/?chat='+encodeURIComponent(chatRef),{waitUntil:'domcontentloaded'});await expect(page.getByRole('heading',{name:chat.chat.title,exact:true})).toBeVisible();const trigger=page.getByRole('button',{name:'打开工作台菜单'});await trigger.click();await page.getByRole('navigation',{name:'平台板块'}).getByRole('link',{name:'聊天',exact:true}).click();await expect(page.getByRole('dialog',{name:'工作台菜单'})).toHaveCount(0);await expect(trigger).toBeFocused();});

test('mobile server-rendered layout does not show a desktop sidebar before hydration',async({browser,baseURL})=>{const context=await browser.newContext({javaScriptEnabled:false,viewport:{width:390,height:844}});try{const page=await context.newPage();await page.goto(baseURL!+'/?view=projects',{waitUntil:'domcontentloaded'});await expect(page.locator('.workbench-shell-sidebar')).not.toBeVisible();await expect(page.getByRole('button',{name:'打开工作台菜单'})).toBeVisible();}finally{await context.close();}});

test('ME returns to the same Canvas project and a hard reload preserves the unsent chat draft',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const draft='跨板块刷新后保留的草稿';
 const chatQuery='chat='+encodeURIComponent(chatRef);
 let sends=0;
 page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/workbench'&&request.postDataJSON()?.action==='send-chat')sends++;});
 await page.goto('/?'+chatQuery);
 await expect(page.getByRole('heading',{name:chat.chat.title,exact:true})).toBeVisible();
 const composer=page.getByLabel('普通聊天输入');
 await expect(composer).toBeEnabled();
 await composer.fill(draft);
 let nav=await location(page,'聊天');
 await nav.getByRole('link',{name:'Canvas项目',exact:true}).click();
 await expect(page).toHaveURL('/?view=projects&'+chatQuery);
 await expect(page.getByTestId('project-overview')).toBeVisible();
 await page.getByRole('link',{name:'侧栏打开项目 '+project.title,exact:true}).click();
 const canvasRoute='/?view=projects&project='+projectId+'&'+chatQuery;
 const canvas=page.getByRole('region',{name:'项目画布工具栏'});
 await expect(page).toHaveURL(canvasRoute);
 await expect(canvas).toBeVisible();
 nav=await location(page,'Canvas项目');
 await nav.getByRole('link',{name:'ME知识',exact:true}).click();
 await expect(page).toHaveURL('/?view=me&project='+projectId+'&'+chatQuery);
 await expect(page.getByRole('heading',{name:'ME · '+project.title,exact:true})).toBeVisible();
 await page.getByRole('link',{name:'返回 Canvas 当前项目',exact:true}).click();
 await expect(page).toHaveURL(canvasRoute);
 await expect(canvas).toBeVisible();
 await page.reload({waitUntil:'domcontentloaded'});
 await expect(page).toHaveURL(canvasRoute);
 await expect(canvas).toBeVisible();
 nav=await location(page,'Canvas项目');
 await nav.getByRole('link',{name:'聊天',exact:true}).click();
 await expect(page).toHaveURL('/?'+chatQuery);
 await expect(page.getByRole('heading',{name:chat.chat.title,exact:true})).toBeVisible();
 await expect(composer).toHaveValue(draft);
 await expect(page.getByLabel('会话消息')).not.toContainText(draft);
 expect(sends).toBe(0);
});
