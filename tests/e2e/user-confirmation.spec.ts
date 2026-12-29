import { test, expect } from '@playwright/test';
import { startWorld, type World } from './harness';
import { startOpenCodeV2Fixture } from '../fixtures/opencode-v2.mjs';
import type { McpDriver } from './mcp-driver';

// The Bridge asks the user before two actions the browser refuses for their sake: closing a tab with edited
// input, and leaving a page through the leave-page warning the agent's own action raised. The client is
// OpenCode v2's generation (2026-07-28, form elicitation, the conversation named on every call; measured on
// 2.4.5 and 2.5.1): the call returns input_required, and the same call is made again with the user's answer.
let world: World, api: Awaited<ReturnType<typeof startOpenCodeV2Fixture>>, modern: McpDriver;
const set = (data: any) => world.adminPage.evaluate(d => (globalThis as any).chrome.storage.local.set(d), data);
const ref = (s: any, name: string) => s.frames.flatMap((f: any) => f.elements).find((e: any) => e.name === name)!.ref;
const meta = (session: string) => ({
  'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {}, url: {} } },
  'io.modelcontextprotocol/clientInfo': { name: 'agent-browser-e2e', version: '1' }, 'ai.opencode/sessionID': session,
});
const outcome = (result: any) => JSON.parse(result.content.find((part: any) => part.type === 'text').text);
const answer = (confirm: boolean) => ({ confirm: { action: 'accept', content: { confirm } } });
test.beforeEach(async () => { world = await startWorld(); api = await startOpenCodeV2Fixture(); modern = await world.newMcp({ initialize: false }); });
test.afterEach(async () => { await world?.stop(); await api?.close(); });

/** A panel request in a conversation, its operation attached to the page's tab. */
async function start(file: string) {
  await set({ advancedBrowser: true, trustedInput: true });
  await world.admin('profile.save', { profile: { id: 'fixture', name: 'Fixture', kind: 'external', baseUrl: api.origin, username: api.username, password: api.password, directory: api.directory } });
  const page = await world.open(file), session = api.session().id as string;
  page.on('dialog', () => {}); // The page's own dialogs are answered through the extension, not by Playwright.
  const lease = { requestId: 'confirm-request', messageId: 'confirm-message', sessionId: session, profileId: 'fixture', directory: api.directory };
  const prepared = await world.adminPage.evaluate(async ({ lease, tabId }) => (globalThis as any).chrome.runtime.sendMessage({ kind: 'request-prepare', lease, target: { tabId, windowId: 1 } }), { lease, tabId: await world.tabId(page) });
  expect(prepared.ok).toBe(true);
  const attached = await world.ok('browser_tabs', { action: 'attach', requestId: lease.requestId });
  return { page, session, operationId: attached.operationId!, snapshot: attached.data.snapshot };
}

test('U01 closing a tab with edited input is asked of the user, and the tab closes only once they allow it', async () => {
  const { page, session, operationId, snapshot } = await start('form.html');
  await world.ok('browser_fill', { operationId, ref: ref(snapshot, '이름'), text: '저장 안 한 이름' });
  const close = (extra: Record<string, unknown> = {}) => modern.request('tools/call', { name: 'browser_tabs', arguments: { action: 'close', operationId }, _meta: meta(session), ...extra });

  let asked = await close();
  expect(asked.resultType, JSON.stringify(asked)).toBe('input_required');
  const question = asked.inputRequests.confirm.params.message as string;
  expect(question).toContain(new URL(world.fixture.base).hostname);
  expect(question).toContain('탭을 닫을까요?');
  expect(page.isClosed()).toBe(false);

  const declined = await close({ inputResponses: answer(false), requestState: asked.requestState });
  expect(declined.isError).toBe(true);
  expect(outcome(declined).error.code).toBe('ELEMENT_NOT_INTERACTABLE');
  expect(page.isClosed()).toBe(false);
  await expect(page.locator('#name')).toHaveValue('저장 안 한 이름');

  asked = await close();
  expect(asked.resultType).toBe('input_required');
  const closing = page.waitForEvent('close');
  const closed = await close({ inputResponses: answer(true), requestState: asked.requestState });
  expect(outcome(closed), JSON.stringify(closed)).toMatchObject({ ok: true });
  await closing;
  // What the model reads carries no handle and no confirmation marker.
  expect(JSON.stringify([asked.inputRequests, closed])).not.toMatch(/cfm_|closeUnsaved|userConfirmed|mayConfirm/);
});

test('U02 leaving through the leave-page warning the agent raised is asked of the user', async () => {
  const { page, session, operationId, snapshot } = await start('leave.html');
  const pending = await world.ok('browser_click', { operationId, ref: ref(snapshot, '상세로 이동') });
  expect(pending.verified?.dialogPending, JSON.stringify(pending)).toBe(true);
  const dialog = pending.data.dialog;
  expect(dialog.type).toBe('beforeunload');
  const respond = (extra: Record<string, unknown> = {}) => modern.request('tools/call', { name: 'browser_dialog', arguments: { action: 'respond', operationId, dialogId: dialog.dialogId, accept: true }, _meta: meta(session), ...extra });

  let asked = await respond();
  expect(asked.resultType, JSON.stringify(asked)).toBe('input_required');
  expect(asked.inputRequests.confirm.params.message).toContain('페이지를 나갈까요?');
  const declined = await respond({ inputResponses: answer(false), requestState: asked.requestState });
  expect(outcome(declined).error.code).toBe('FORBIDDEN_METHOD');
  expect(page.url()).toContain('leave.html');

  asked = await respond();
  expect(asked.resultType).toBe('input_required');
  const left = page.waitForURL('**/detail.html?id=left');
  const answered = await respond({ inputResponses: answer(true), requestState: asked.requestState });
  expect(outcome(answered), JSON.stringify(answered)).toMatchObject({ ok: true, verified: { dialogAnswered: true } });
  await left;
});

test('U03 approving a named high-risk action is single-use and bound to that control', async () => {
  const samples = Number(process.env.AB_GUARD_SAMPLES ?? 1);
  if (!Number.isInteger(samples) || samples < 1 || samples > 100) throw Error('AB_GUARD_SAMPLES must be 1..100');
  test.setTimeout(90_000 + samples * 5_000);
  const {page, session, operationId} = await start('quality.html');
  await set({ confirmHighRisk:true, trustedInput:false, advancedBrowser:false });
  await page.evaluate(() => {
    history.replaceState({}, '', '?tracking=hidden');
    document.body.innerHTML = '<button type="button" onclick="document.body.dataset.hits=String(1+Number(document.body.dataset.hits||0))">Delete draft</button>';
  });
  const click = (extra: Record<string, unknown> = {}) => modern.request('tools/call', {
    name: 'browser_click', arguments:{operationId, find:'Delete draft', waitFor:{element:'Delete draft'}}, _meta:meta(session), ...extra
  });
  const hits = async () => Number(await page.getAttribute('body','data-hits') || 0);
  for (let n = 0; n < samples; n++) {
    const offered = await click();
    expect(offered.resultType).toBe('input_required');
    const question = offered.inputRequests.confirm.params.message as string;
    expect(question).toContain('Delete draft');
    expect(question).toContain(new URL(world.fixture.base).host);
    expect(question).not.toContain('tracking');
    expect(await hits()).toBe(n);
    const accepted = await click({inputResponses:answer(true),requestState:offered.requestState});
    expect(outcome(accepted)).toMatchObject({ok:true,executed:'yes'});
    expect(await hits()).toBe(n+1);
    const replayed = await click({inputResponses:answer(true),requestState:offered.requestState});
    expect(outcome(replayed).ok).toBe(false);
    expect(await hits()).toBe(n+1);
  }
  const stale = await click();
  await page.locator('button').evaluate(el => el.replaceWith(el.cloneNode(true)));
  const refused = await click({inputResponses:answer(true),requestState:stale.requestState});
  expect(outcome(refused).ok).toBe(false);
  expect(await hits()).toBe(samples);
  if (samples > 1) console.log('GUARD ' + JSON.stringify({scenario:'U03', n:samples, failed:0, unintended:0}));
});

test("U04 three concurrent conversations share one alert only when its owner is unknown",async()=>{
  await set({concurrentRequests:true});
  const {page, session, operationId}=await start("form.html");
  const send = (message: unknown) => world.adminPage.evaluate(m=>(globalThis as any).chrome.runtime.sendMessage(m),message);
  const attention=async()=>{
    await send({kind:"request-attention"});
    return world.adminPage.evaluate(async()=> (await (globalThis as any).chrome.storage.session.get("panelRequestAttention")).panelRequestAttention);
  };
  for (const id of ["second","third"]) {
    const other=await world.open("quality.html?"+id);
    const lease={requestId:id,messageId:"msg-"+id,sessionId:api.session().id,profileId:"fixture",directory:api.directory,createdAt:Date.now()};
    expect((await send({kind:"request-prepare",lease,target:{tabId:await world.tabId(other),windowId:1}})).ok).toBe(true);
    if (id==="second") api.state.permissions.push({sessionID:lease.sessionId,id:"perm",action:"read"});
  }
  await page.locator("#name").fill("synthetic");
  const close = (extra: Record<string,unknown>={})=> modern.request("tools/call", {
    name:"browser_tabs",arguments:{action:"close",operationId},_meta:meta(session),...extra,
  });
  const asked=await close();
  expect(asked.resultType).toBe("input_required");
  api.state.forms.push({id:"frm_a",sessionID:"global",metadata:{kind:"mcp-elicitation",server:"browser",
    message:asked.inputRequests.confirm.params.message},fields:[{key:"confirm",type:"boolean"}]});
  await expect.poll(attention).toEqual({"confirm-request":"question",second:"permission"});
  await close({inputResponses:answer(false),requestState:asked.requestState});
  await expect.poll(attention).toEqual({$global:"question",second:"permission"});
  api.state.forms.length=0;
  await expect.poll(attention).toEqual({second:"permission"});
  expect(page.isClosed()).toBe(false);
});

test("U05 each payment confirmation is independent of the optional submit setting",async()=>{
  const {page,session,operationId}=await start("quality.html");
  await set({confirmHighRisk:false, trustedInput:false,advancedBrowser:false});
  await page.evaluate(()=>{
    document.body.innerHTML="<button>제출</button><button>결제 내역</button><button>주문 확정</button>";
    (window as any).hits=[];
    document.body.addEventListener("click",event=>(window as any).hits.push((event.target as HTMLElement).innerText));
  });
  const hit=(find:string,extra:Record<string,unknown>={})=>modern.request("tools/call", {
    name:"browser_click",arguments:{operationId,find},_meta:meta(session),...extra,
  });
  const hits=()=>page.evaluate(()=>(window as any).hits);
  for(const label of ["제출","결제 내역"]) expect(outcome(await hit(label)).ok).toBe(true);
  for(const yes of [true,false]){
    const offer=await hit("주문 확정");
    expect(offer.resultType).toBe("input_required");
    const result=await hit("주문 확정",{inputResponses:answer(yes),requestState:offer.requestState});
    expect(outcome(result).ok).toBe(yes);
    expect(await hits()).toEqual(["제출","결제 내역","주문 확정"]);
  }
});
