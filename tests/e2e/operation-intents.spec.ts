import { test, expect, type Page } from '@playwright/test';
import { startWorld, type World } from './harness';

// Calls whose intent is clear run instead of being refused: every refusal costs the model a round trip.
let world: World;
test.beforeAll(async ({}, info) => {
  world = await startWorld();
  await info.attach('runtime', { body: JSON.stringify(world.runtime), contentType: 'application/json' });
});
test.afterEach(async () => {
  const status = await world.admin('status.get');
  if (status.operation) await world.mcp.call('browser_tabs', { action: 'release', operationId: status.operation.id });
  for (const page of world.context.pages()) if (page !== world.adminPage) await page.close();
});
test.afterAll(async () => { await world?.stop(); });

const refOf = (snapshot: any, name: string) => {
  const matches = snapshot.frames.flatMap((frame: any) => frame.elements).filter((element: any) => element.name === name);
  expect(matches).toHaveLength(1); return matches[0].ref as string;
};
const nextChild = () => world.context.waitForEvent('page', { predicate: (page: Page) => page !== world.adminPage });

/** A v2 conversation: OpenCode v2 names the calling session on every call. A v1 caller keeps
 * names only inside a panel request (its conversations share one connection). */
const as = (session: string) => (name: string, args: Record<string, unknown> = {}) => world.mcp.call(name, args, { 'ai.opencode/sessionID': session });
const okAs = (session: string) => async (name: string, args: Record<string, unknown> = {}) => {
  const result = await as(session)(name, args); expect(result.ok, JSON.stringify(result)).toBe(true); return result;
};

test('I01 the name a model gave at attach reaches its operation, for that conversation only', async () => {
  const ok = okAs('ses_e2e_names'), page = await world.open('new-tabs.html');
  const attached = await ok('browser_tabs', { action: 'attach', tabId: await world.tabId(page), operationId: 'search-tab' });
  const real = attached.operationId!;
  expect(real).toMatch(/^op-/);
  const read = await ok('browser_snapshot', { operationId: 'search-tab' });
  expect(read.operationId).toBe(real);
  const filled = await ok('browser_fill', { operationId: 'search-tab', ref: refOf(read.data, '원본 메모'), text: '이름으로 계속' });
  expect(filled.operationId).toBe(real);
  await expect(page.locator('#original-note')).toHaveValue('이름으로 계속');
  expect((await as('ses_e2e_other')('browser_snapshot', { operationId: 'search-tab' })).error?.code).toBe('OPERATION_INVALID');
  expect((await world.mcp.call('browser_snapshot', { operationId: 'search-tab' })).error?.code).toBe('OPERATION_INVALID');
});

test('I02 attach by the conversation that holds the operation switches inside it', async () => {
  const ok = okAs('ses_e2e_work');
  const first = await world.open('new-tabs.html'), second = await world.open('new-tab-child.html?kind=user');
  const [firstId, secondId] = [await world.tabId(first), await world.tabId(second)];
  const real = (await ok('browser_tabs', { action: 'attach', tabId: firstId, operationId: 'work' })).operationId!;
  const back = await ok('browser_tabs', { action: 'attach', operationId: 'work', tabId: secondId });
  expect(back.operationId).toBe(real);
  expect(back.data.snapshot.tabId).toBe(secondId);
  expect(back.data.openTabs.some((tab: any) => tab.tabId === firstId)).toBe(true);
  const status = await world.admin('status.get');
  expect([status.operation.id, status.operation.currentTab]).toEqual([real, secondId]);
  const current = await world.ok('browser_tabs', { action: 'attach', operationId: real });
  expect(current.data.tab.tabId).toBe(secondId);
  const other = await world.newMcp();
  expect((await other.call('browser_tabs', { action: 'attach', tabId: firstId })).error?.code).toBe('BROWSER_BUSY');
});

test('I03 a v2 session with one operation may omit its operationId; another session or v1 may not', async () => {
  const first = await world.open('new-tabs.html'), second = await world.open('new-tab-child.html?kind=user');
  const session = { 'ai.opencode/sessionID': 'ses_e2e_intents' };
  const attached = await world.mcp.call('browser_tabs', { action: 'attach', tabId: await world.tabId(first) }, session);
  expect(attached.ok, JSON.stringify(attached)).toBe(true);
  const read = await world.mcp.call('browser_snapshot', {}, session);
  expect([read.ok, read.operationId]).toEqual([true, attached.operationId]);
  const switched = await world.mcp.call('browser_tabs', { action: 'switch', tabId: await world.tabId(second) }, session);
  expect([switched.ok, switched.operationId]).toEqual([true, attached.operationId]);
  expect((await world.mcp.call('browser_snapshot', {}, { 'ai.opencode/sessionID': 'ses_e2e_other' })).error?.code).toBe('OPERATION_REQUIRED');
  expect((await world.mcp.call('browser_snapshot', {})).error?.code).toBe('OPERATION_REQUIRED');
});

test('I04 a newTab click waits in the tab it opened, and close takes another tab of the operation', async () => {
  const page = await world.open('new-tabs.html'), original = await world.tabId(page);
  const operationId = await world.attach(page);
  const link = refOf((await world.ok('browser_snapshot', { operationId })).data, '새 탭 링크');
  const popup = nextChild();
  const clicked = await world.ok('browser_click', { operationId, ref: link, newTab: true, waitFor: { text: '새 탭의 작업 내용' } });
  const child = await popup, childId = await world.tabId(child);
  expect(clicked.verified?.expectationMet).toBe(true);
  expect([clicked.data.currentTab, clicked.data.snapshot.tabId]).toEqual([childId, childId]);
  expect(clicked.data.snapshot.url).toContain('/new-tab-child.html?kind=blank');
  await world.ok('browser_tabs', { action: 'switch', operationId, tabId: original });
  const unmetPopup = nextChild();
  const unmet = await world.ok('browser_click', { operationId, ref: link, newTab: true, waitFor: { text: '이 글은 없다', timeoutMs: 300 } });
  // Both children have one URL, so the tab is told apart by the id the click reported.
  await unmetPopup; const unmetId = unmet.data.openedTabs[0].tabId;
  expect(unmet.verified?.expectationMet).toBe(false);
  expect(unmetId).not.toBe(childId);
  expect([unmet.data.currentTab, unmet.data.openedTabs[0].adopted]).toEqual([unmetId, true]);
  expect(unmet.data.waitError.code).toBe('TIMEOUT');
  await world.ok('browser_tabs', { action: 'switch', operationId, tabId: original });
  await world.ok('browser_snapshot', { operationId });
  const closed = await world.ok('browser_tabs', { action: 'close', operationId, tabId: childId });
  expect([closed.data.tabId, closed.data.currentTab]).toEqual([childId, original]);
  await expect.poll(() => child.isClosed()).toBe(true);
  const user = await world.open('new-tab-child.html?kind=user'), userId = await world.tabId(user);
  const refused = await world.mcp.call('browser_tabs', { action: 'close', operationId, tabId: userId });
  expect(refused.error?.code).toBe('INVALID_PARAMS');
  expect(refused.error?.message).toContain('does not belong to this operation');
  expect(user.isClosed()).toBe(false);
  expect((await world.admin('status.get')).operation.currentTab).toBe(original);
});
