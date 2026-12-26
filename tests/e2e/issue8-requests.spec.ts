import {test,expect} from '@playwright/test';
import {startWorld,type World} from './harness';
import {startOpenCodeV2Fixture} from '../fixtures/opencode-v2.mjs';
declare const chrome:any;
let world:World,api:Awaited<ReturnType<typeof startOpenCodeV2Fixture>>;
const panel=(message:any)=>world.adminPage.evaluate(m=>chrome.runtime.sendMessage(m),message);
const saved=()=>world.adminPage.evaluate(async()=> (await chrome.storage.local.get('panelBrowserRequest')).panelBrowserRequest);
test.beforeEach(async()=>{
  world=await startWorld();api=await startOpenCodeV2Fixture();
  await world.admin('profile.save',{profile:{id:'fixture',name:'Fixture',kind:'external',baseUrl:api.origin,username:api.username,password:api.password,directory:api.directory}});
});
test.afterEach(async()=>{await world?.stop();await api?.close();});
async function prepare(id:string,profileId='fixture'){
  const session=api.session(),page=await world.open('board.html');
  const lease={requestId:id,messageId:'msg-'+id,sessionId:session.id,profileId,directory:api.directory};
  expect((await panel({kind:'request-prepare',lease,target:{tabId:await world.tabId(page),windowId:1}})).ok).toBe(true);
  return {lease,page};
}
function complete(lease:{sessionId:string;messageId:string}){
  const now=Date.now();
  api.saveMessage(lease.sessionId,{id:lease.messageId,type:'user',text:'요청',time:{created:now}});
  api.saveMessage(lease.sessionId,{id:'reply-'+lease.messageId,type:'assistant',agent:'build',model:{providerID:'fixture',id:'fixture'},time:{created:now,completed:now},finish:'stop',content:[{type:'text',text:'완료'}]});
  api.state.active.delete(lease.sessionId);
}
test('F3 Stop cancels old operations and blocks an immediate unscoped attach',async()=>{
  const {lease,page}=await prepare('stop');
  const op=await world.ok('browser_tabs',{action:'attach',requestId:lease.requestId});
  expect((await panel({kind:'request-cancel',scope:lease})).ok).toBe(true);
  expect(await saved()).toBeUndefined();
  expect((await world.mcp.call('browser_snapshot',{operationId:op.operationId})).error?.code).toBe('CANCELLED');
  expect((await world.mcp.call('browser_tabs',{action:'attach',tabId:await world.tabId(page)})).error?.code).toBe('CANCELLED');
  const next=await prepare('next');
  await world.ok('browser_tabs',{action:'attach',requestId:next.lease.requestId});
});
test('F1 an unavailable lease can be cancelled and another profile can submit',async()=>{
  const {lease}=await prepare('unavailable','deleted-profile');
  expect((await panel({kind:'request-cancel',scope:lease})).ok).toBe(true);
  expect(await saved()).toBeUndefined();
  await prepare('another-unavailable','deleted-profile');
  await prepare('replacement');
  expect((await saved()).profileId).toBe('fixture');
});
test('F1 deleting the owning profile removes its lease',async()=>{
  await prepare('deleted');
  await world.admin('profile.delete',{profileId:'fixture'});
  expect(await saved()).toBeUndefined();
});
test('F16 background completion frees a panel reservation for CLI without opening a panel',async()=>{
  const {lease,page}=await prepare('complete');
  const op=await world.ok('browser_tabs',{action:'attach',requestId:lease.requestId});
  await world.ok('browser_tabs',{action:'release',operationId:op.operationId});
  complete(lease);
  // Exercise the production timer/alarm, not an artificial request-finish call.
  await expect.poll(saved,{timeout:40_000}).toBeUndefined();
  await world.ok('browser_tabs',{action:'attach',tabId:await world.tabId(page)});
});
test('R3 an open panel hides Stop after background lease removal without a message event',async()=>{
  const {lease}=await prepare('panel-reconcile');
  await world.adminPage.evaluate(async lease=>chrome.storage.local.set({lastProfileId:lease.profileId,['recentSession:'+lease.profileId]:lease.sessionId}),lease);
  const page=await world.context.newPage();
  await page.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(page.getByText(/OpenCode 2\.4\.5 연결됨/)).toBeVisible();
  await expect(page.getByRole('button',{name:'응답 중단',exact:true})).toBeVisible();
  // Keep the panel's HTTP copy incomplete so only the background can finish
  // this lease. The worker's own requests are outside this page route.
  await page.route('**/api/session/*/message*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({data:[],cursor:{previous:null,next:null}})}));
  // Publish completion only through HTTP. No SSE/message event wakes the panel effect.
  complete(lease);
  await expect.poll(saved,{timeout:40_000}).toBeUndefined();
  await expect(page.getByRole('button',{name:'응답 중단',exact:true})).toBeHidden();
  expect(api.state.requests.some(r=>r.path.endsWith('/interrupt'))).toBe(false);
});
for(const rapid of [false,true])test(`R7/R8 ${rapid?'rapid double':'one'} Stop sends exactly one session interrupt across panel and background`,async()=>{
  const {lease}=await prepare('single-abort');
  await world.adminPage.evaluate(async lease=>chrome.storage.local.set({lastProfileId:lease.profileId,['recentSession:'+lease.profileId]:lease.sessionId}),lease);
  const page=await world.context.newPage();
  await page.goto(`chrome-extension://${world.extensionId}/${world.manifest.side_panel.default_path}`);
  await expect(page.getByText(/OpenCode 2\.4\.5 연결됨/)).toBeVisible();
  const stop=page.getByRole('button',{name:'응답 중단',exact:true});
  if(rapid)await stop.evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
  else await stop.click();
  await expect(page.getByText('중단을 요청했습니다. 이미 제출된 웹사이트 요청은 취소되지 않습니다.')).toBeVisible();
  expect(api.state.requests.filter(r=>r.path===`/api/session/${lease.sessionId}/interrupt`)).toHaveLength(1);
  expect(await saved()).toBeUndefined();
});
