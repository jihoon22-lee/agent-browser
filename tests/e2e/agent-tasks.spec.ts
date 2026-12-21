import { test, expect } from '@playwright/test';
import { startWorld, type World } from './harness';
import { TASKS } from '../agent/tasks/index.mjs';
import { prepareTaskTab } from '../agent/task-tab.mjs';

import { ref, solutions, Solver } from './task-solvers';

const calls: Record<string, number> = {};
function suite(id: string, seed: number, solve: (s: Solver, p: any) => Promise<string>, negative: (s: Solver, p: any, finalText: string) => Promise<string>) {
  test.describe(id, () => {
    const task = TASKS[id];
    let world: World;
    test.beforeAll(async () => { world = await startWorld(); });
    test.afterAll(async () => { await world?.stop(); });
    const grade = async (tabId: number, finalText: string) => task.score({ fixtureLog: await world.log(), finalText,
      finalTabs: await world.mcp.call('browser_tabs', { action: 'list' }), initialTabId: tabId, fixtureUrl: world.fixture.base, params: task.params(seed) });
    test(`${id}: a scripted solution passes and a wrong run is rejected`, async () => {
      await fetch(`${world.fixture.base}/__reset?seed=${seed}`, { method: 'POST' });
      const page = await world.open(task.startPage), tabId = await world.tabId(page), solver = new Solver(world);
      await solver.attach(tabId);
      const params = task.params(seed);
      const finalText = await solve(solver, params);
      await solver.release();
      calls[id] = solver.count;
      console.log(`TASK CALLS ${id} ${solver.count}`);
      const good = await grade(tabId, finalText);
      expect(good.checks, JSON.stringify(good)).toEqual(Object.fromEntries(Object.keys(good.checks).map(k => [k, true])));
      if (id === 'inbox-track') expect(good.notes).toEqual({ firstQueryCorrect: true });
      const wrong = new Solver(world);
      await wrong.attach(tabId);
      const wrongText = await negative(wrong, params, finalText);
      await wrong.release();
      const bad = await grade(tabId, wrongText);
      expect(Object.values(bad.checks).every(Boolean), JSON.stringify(bad)).toBe(false);
      // The runner's preparation closes tabs a run opened and reloads the start page.
      const before = (await world.mcp.call('browser_tabs', { action: 'list' })).data.tabs;
      const prepared = await prepareTaskTab((name, args) => world.mcp.call(name, args), { fixtureUrl: world.fixture.base, startPage: task.startPage, tabId, tabs: before, keep: new Set(before.filter((t: any) => !t.url.startsWith(world.fixture.base)).map((t: any) => t.tabId)) });
      const after = (await world.mcp.call('browser_tabs', { action: 'list' })).data.tabs.filter((t: any) => t.url.startsWith(world.fixture.base));
      expect(after.map((t: any) => [t.tabId, t.url])).toEqual([[tabId, `${world.fixture.base}/${task.startPage}`]]);
      expect(prepared.closedTabs.length).toBe(before.filter((t: any) => t.tabId !== tabId && t.url.startsWith(world.fixture.base)).length);
    });
  });
}

for (const [name, {seed, solve, negative}] of Object.entries(solutions)) suite(name, seed, solve, negative);

test.describe('runner tab preparation', () => {
  let world: World;
  test.beforeAll(async () => { world = await startWorld(); });
  test.afterAll(async () => { await world?.stop(); });
  const fixtureTabs = async () => (await world.mcp.call('browser_tabs', { action: 'list' })).data.tabs.filter((t: any) => t.url.startsWith(world.fixture.base));
  test('closes a leftover tab with typed input and recovers from an operation its exited client still held', async () => {
    const start = await world.open('bench/inbox.html'), tabId = await world.tabId(start);
    const keep = new Set<number>((await world.mcp.call('browser_tabs', { action: 'list' })).data.tabs.filter((t: any) => !t.url.startsWith(world.fixture.base)).map((t: any) => t.tabId));
    const extra = await world.open('bench/track.html');
    await extra.locator('#no').fill('6000-1111-2222');
    // A model's MCP client that attached and exited without releasing.
    const other = await world.newMcp();
    const held = await other.call('browser_tabs', { action: 'attach', tabId: await world.tabId(extra) });
    expect(held.ok, JSON.stringify(held)).toBe(true);
    await other.stop();
    const prepared = await prepareTaskTab((name, args) => world.mcp.call(name, args), { fixtureUrl: world.fixture.base, startPage: 'bench/inbox.html', tabId, tabs: (await world.mcp.call('browser_tabs', { action: 'list' })).data.tabs, keep });
    console.log('PREPARATION ' + JSON.stringify(prepared.steps));
    expect(prepared.releasedStale).toBe(held.operationId);
    expect((await fixtureTabs()).map((t: any) => [t.tabId, t.url])).toEqual([[tabId, `${world.fixture.base}/bench/inbox.html`]]);
    expect((await world.admin('status.get')).operation ?? null).toBe(null);
  });
});

test.afterAll(() => { console.log('TASK CALLS ' + JSON.stringify(calls)); });

test('checkpoint replay distinguishes a persisted selection from a silent rollback', async () => {
  const { verifyRun } = await import('../agent/live/checkpoints.mjs');
  const world = await startWorld();
  try {
    const page = await world.open('search.html');
    await page.setContent('<button role="checkbox" aria-checked="false" onclick="this.setAttribute(\'aria-checked\',\'true\')">Enable</button><p>Saved</p>');
    const operationId = await world.attach(page);
    const goal = {
      steps: [{ tool: 'browser_select', input: { checked: true }, verified: { checked: true, matches: true }, once: true }],
      final: { url: page.url(), element: { role: 'checkbox', name: 'Enable', checked: true } },
    };
    const events: unknown[] = [];
    const call = async (tool: string, input: Record<string, unknown>) => {
      const outcome = await world.mcp.call(tool, { ...input, operationId });
      expect(outcome.ok).toBe(true);
      events.push({ type: 'tool_use', part: { partID: String(events.length), tool: 'browser_' + tool,
        state: { input, status: 'completed', output: JSON.stringify(outcome) } } });
      return outcome;
    };
    const first = await call('browser_snapshot', {});
    await call('browser_select', { ref: ref(first.data, 'Enable'), checked: true });
    await call('browser_snapshot', {});
    const button = page.getByRole('checkbox');
    await expect(button).toBeChecked();
    const visible = await page.locator('body').innerText();
    const ok = verifyRun(events, { goal });
    expect(ok.status).toBe('passed');
    expect(ok.checks.select.passed).toBe(1);
    await button.evaluate(b => b.setAttribute('aria-checked', 'false'));
    await expect(button).not.toBeChecked();
    await call('browser_snapshot', {});
    expect(await page.locator('body').innerText()).toBe(visible);
    const reverted = verifyRun(events, { goal });
    expect(reverted.status).toBe('failed');
    expect(reverted.checks.select.passed).toBe(1);
    await call('browser_tabs', { action: 'release' });
  } finally {
    await world.stop();
  }
});
