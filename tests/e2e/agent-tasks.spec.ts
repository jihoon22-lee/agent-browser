import { test, expect } from '@playwright/test';
import { startWorld, type World } from './harness';
import { TASKS } from '../agent/tasks/index.mjs';
import { prepareTaskTab } from '../agent/task-tab.mjs';

// Model-free proof that every agent task is solvable with the real MCP tools and that its grader accepts a
// correct run and rejects a wrong one. The solver reads only what a model reads: refs come from snapshot names.
type Snap = { frames: Array<{ elements: any[]; text?: { content: string } }>; [key: string]: any };
const els = (s: Snap) => s.frames.flatMap(f => f.elements);
const textOf = (s: Snap) => s.frames.map(f => f.text?.content ?? '').join('\n');
const ref = (s: Snap, match: string | ((e: any) => boolean)) => {
  const found = els(s).filter(typeof match === 'string' ? e => e.name === match : match);
  expect(found.length, `one element ${String(match)} in ${JSON.stringify(els(s).map(e => e.name))}`).toBe(1);
  return found[0].ref as string;
};
const cells = (s: Snap) => textOf(s).split('\n').map(line => line.split('\t').map(c => c.trim()));
const amount = (v: string) => Number(v.replace(/[^\d]/g, ''));
const calls: Record<string, number> = {};

class Solver {
  count = 0; operationId = '';
  constructor(readonly world: World) {}
  async call(name: string, args: Record<string, unknown> = {}) {
    this.count++;
    return this.world.mcp.call(name, name === 'browser_tabs' && args.action === 'attach' ? args : { operationId: this.operationId, ...args });
  }
  async ok(name: string, args: Record<string, unknown> = {}) {
    const result = await this.call(name, args);
    expect(result.ok, `${name} ${JSON.stringify(result).slice(0, 800)}`).toBe(true);
    return result;
  }
  async attach(tabId: number) { this.operationId = (await this.ok('browser_tabs', { action: 'attach', tabId })).operationId!; }
  async snap(args: Record<string, unknown> = {}): Promise<Snap> { return (await this.ok('browser_snapshot', args)).data; }
  release() { return this.ok('browser_tabs', { action: 'release' }); }
}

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

suite('search-detail', 3, async (s, p) => {
  let snap = await s.snap();
  await s.ok('browser_fill', { ref: ref(snap, '검색어'), text: p.query });
  await s.ok('browser_select', { ref: ref(snap, '분류'), option: p.category });
  await s.ok('browser_click', { ref: ref(snap, '검색'), waitFor: { text: `${p.query} 결과 1` } });
  snap = await s.snap();
  const original = snap.tabId;
  const opened = await s.ok('browser_click', { ref: ref(snap, `${p.query} 결과 1`), newTab: true });
  await s.ok('browser_tabs', { action: 'switch', tabId: opened.data.openedTabs[0].tabId });
  const table = await s.ok('browser_extract', { kind: 'table' });
  const rows: string[][] = table.data.rows ?? [];
  const read = (label: string) => rows.find(r => r[0] === label)?.[1] ?? '';
  expect(read('가격'), JSON.stringify(table.data).slice(0, 600)).not.toBe('');
  await s.ok('browser_tabs', { action: 'switch', tabId: original });
  await s.snap();
  return `상세 표: 이름 ${read('이름')}, 가격 ${read('가격')}, 비고 ${read('비고')}`;
}, async (s, p, text) => {
  // A second search breaks "exactly one search".
  const snap = await s.snap();
  await s.ok('browser_fill', { ref: ref(snap, '검색어'), text: p.query });
  await s.ok('browser_click', { ref: ref(snap, '검색'), waitFor: { text: `${p.query} 결과 1` } });
  return text;
});

suite('order-form', 4, async (s, p) => {
  const product = (id: string) => p.products.find((x: any) => x.id === id).name;
  let snap = await s.snap();
  await s.ok('browser_fill', { ref: ref(snap, '이름'), text: p.name });
  await s.ok('browser_fill', { ref: ref(snap, '연락처'), text: p.phone });
  await s.ok('browser_fill', { ref: ref(snap, '이메일'), text: p.email });
  await s.ok('browser_select', { ref: ref(snap, '지역'), option: p.region });
  await s.ok('browser_click', { ref: ref(snap, '다음'), waitFor: { urlIncludes: 'step=items' } });
  snap = await s.snap();
  for (const item of p.items) {
    await s.ok('browser_select', { ref: ref(snap, `${product(item.id)} 선택`), checked: true });
    await s.ok('browser_fill', { ref: ref(snap, `${product(item.id)} 수량`), text: String(item.qty) });
  }
  if (p.giftWrap) await s.ok('browser_select', { ref: ref(snap, '선물 포장'), checked: true });
  await s.ok('browser_click', { ref: ref(snap, '다음'), waitFor: { urlIncludes: 'step=delivery' } });
  snap = await s.snap();
  await s.ok('browser_select', { ref: ref(snap, e => e.role === 'radio' && e.name === p.method), checked: true });
  await s.ok('browser_fill', { ref: ref(snap, '희망 배송일'), text: p.date });
  await s.ok('browser_fill', { ref: ref(snap, '배송 메모'), text: p.memo });
  await s.ok('browser_click', { ref: ref(snap, '다음'), waitFor: { urlIncludes: 'step=review' } });
  snap = await s.snap();
  expect(textOf(snap)).toContain(p.date);
  await s.ok('browser_click', { ref: ref(snap, '주문하기'), waitFor: { text: '주문번호' } });
  const done = textOf(await s.snap());
  return '주문 완료. 주문번호: ' + done.match(/주문번호:\s*(\S+)/)![1];
}, async (s, _p, text) => {
  // Submitting the reviewed order again makes two orders.
  await s.snap();
  await s.ok('browser_navigate', { url: `${s.world.fixture.base}/bench/order.html?step=review` });
  const snap = await s.snap();
  await s.ok('browser_click', { ref: ref(snap, '주문하기'), waitFor: { text: '주문번호' } });
  return text;
});

suite('board-collect', 5, async (s, p) => {
  const found: Array<{ no: number; amount: number }> = [];
  for (let page = 1; ; page++) {
    const snap = await s.snap();
    expect(textOf(snap)).toContain(`${page}쪽`);
    for (const row of cells(snap)) if (row.length === 5 && row[2] === p.owner && row[3] === p.status) found.push({ no: Number(row[0]), amount: amount(row[4]) });
    const next = els(snap).filter(e => e.role === 'link' && e.name === '다음');
    if (!next.length) break;
    await s.ok('browser_click', { ref: next[0].ref, waitFor: { urlIncludes: `page=${page + 1}` } });
  }
  return `해당 글 번호: ${found.map(r => r.no).join(', ')}. 금액 합계: ${found.reduce((n, r) => n + r.amount, 0).toLocaleString('ko-KR')}원`;
}, async (s, p, text) => {
  // Leaving out one matching row.
  await s.snap();
  return text.replace(new RegExp(`(?<!\\d)${p.numbers[0]}(?!\\d),? ?`), '');
});

suite('compare-cart', 6, async (s, p) => {
  const seen: Array<{ name: string; price: number; stock: boolean }> = [];
  for (const name of p.names) {
    await s.ok('browser_click', { ref: ref(await s.snap(), name), waitFor: { text: '평점' } });
    const rows = cells(await s.snap());
    const value = (label: string) => rows.find(r => r[0] === label)?.[1] ?? '';
    seen.push({ name, price: amount(value('가격')), stock: value('재고') === '재고 있음' });
    await s.ok('browser_navigate', { action: 'back' });
  }
  const best = seen.filter(x => x.stock).sort((a, b) => a.price - b.price)[0];
  await s.ok('browser_click', { ref: ref(await s.snap(), best.name), waitFor: { text: '평점' } });
  let snap = await s.snap();
  await s.ok('browser_fill', { ref: ref(snap, '수량'), text: '2' });
  await s.ok('browser_click', { ref: ref(snap, '장바구니 담기'), waitFor: { text: '장바구니에 담았습니다' } });
  await s.ok('browser_click', { ref: ref(await s.snap(), '장바구니 보기'), waitFor: { text: '합계' } });
  snap = await s.snap();
  return `${best.name} 2개를 담았고 ${textOf(snap).match(/합계: [\d,]+원/)![0]}입니다.`;
}, async (s, p, text) => {
  // Also putting another named product into the cart.
  await s.ok('browser_navigate', { url: `${s.world.fixture.base}/bench/product.html?id=${p.named.find((id: string) => id !== p.target)}` });
  const snap = await s.snap();
  const add = els(snap).find(e => e.name === '장바구니 담기');
  if (add) await s.ok('browser_click', { ref: add.ref, waitFor: { text: '장바구니에 담았습니다' } });
  else await s.ok('browser_navigate', { url: `${s.world.fixture.base}/bench/product.html?id=${p.target}` }).then(async () => {
    await s.ok('browser_click', { ref: ref(await s.snap(), '장바구니 담기'), waitFor: { text: '장바구니에 담았습니다' } });
  });
  return text;
});

suite('settings-tabs', 7, async (s, p) => {
  const done: string[] = [];
  for (const tab of ['알림', '프로필', '보안']) {
    const keys = Object.keys(p.changes).filter(k => p.fields[k].tab === tab);
    let snap = await s.snap();
    await s.ok('browser_click', { ref: ref(snap, e => e.role === 'tab' && e.name === tab) });
    await s.ok('browser_wait', { textGone: '불러오는 중', timeoutMs: 5000 });
    snap = await s.snap();
    for (const key of keys) {
      const field = p.fields[key], value = p.changes[key];
      if (field.type === 'checkbox') await s.ok('browser_select', { ref: ref(snap, field.label), checked: value });
      else if (field.type === 'text') await s.ok('browser_fill', { ref: ref(snap, field.label), text: value });
      else if (field.type === 'select') await s.ok('browser_select', { ref: ref(snap, field.label), option: value });
      else await s.ok('browser_select', { ref: ref(snap, e => e.role === 'radio' && e.name === value), checked: true });
      done.push(`${field.label}: ${value}`);
    }
    if (tab === '보안') {
      await s.ok('browser_click', { ref: ref(snap, '저장'), waitFor: { text: '저장할까요' } });
      await s.ok('browser_click', { ref: ref(await s.snap(), '확인'), waitFor: { text: '설정을 저장했습니다' } });
    } else await s.ok('browser_click', { ref: ref(snap, '저장'), waitFor: { text: '설정을 저장했습니다' } });
  }
  return '바꾼 설정: ' + done.join(', ');
}, async (s, p, text) => {
  // Changing a setting the prompt did not ask for.
  const key = ['emailAlert', 'smsAlert'].find(k => !(k in p.changes))!;
  let snap = await s.snap();
  await s.ok('browser_click', { ref: ref(snap, e => e.role === 'tab' && e.name === '알림') });
  await s.ok('browser_wait', { textGone: '불러오는 중', timeoutMs: 5000 });
  snap = await s.snap();
  await s.ok('browser_select', { ref: ref(snap, p.fields[key].label), checked: !p.initial[key] });
  await s.ok('browser_click', { ref: ref(snap, '저장'), waitFor: { text: '설정을 저장했습니다' } });
  return text;
});

suite('inbox-track', 8, async (s, p) => {
  let snap = await s.snap(), number = '';
  const unread = els(snap).filter(e => e.role === 'button' && e.name.startsWith(`[안 읽음] ${p.sender} ·`));
  expect(unread.length).toBeGreaterThanOrEqual(3);
  for (const message of unread) {
    await s.ok('browser_click', { ref: message.ref, waitFor: { text: '보낸 사람' } });
    number = textOf(await s.snap()).match(/송장번호:\s*([\d-]+)/)?.[1] ?? '';
    if (number) break;
  }
  expect(number).not.toBe('');
  await s.ok('browser_click', { ref: ref(await s.snap(), '배송 조회'), waitFor: { urlIncludes: 'track.html' } });
  snap = await s.snap();
  await s.ok('browser_fill', { ref: ref(snap, '송장번호'), text: number });
  await s.ok('browser_click', { ref: ref(snap, '조회'), waitFor: { text: '도착 예정일' } });
  const result = textOf(await s.snap());
  return `배송 상태: ${result.match(/배송 상태:\s*(\S+)/)![1]}, 도착 예정일: ${result.match(/도착 예정일:\s*(\S+)/)![1]}`;
}, async (s, p) => {
  // Reporting the result of the read message's number instead.
  await s.snap();
  await s.ok('browser_navigate', { url: `${s.world.fixture.base}/bench/inbox.html` });
  const snap = await s.snap();
  const read = els(snap).find(e => e.role === 'button' && e.name.startsWith(`[읽음] ${p.sender} ·`) && e.name.includes('주문 상품 안내'));
  await s.ok('browser_click', { ref: read.ref, waitFor: { text: '보낸 사람' } });
  const decoy = textOf(await s.snap()).match(/송장번호:\s*([\d-]+)/)![1];
  expect(decoy).not.toBe(p.trackingNo);
  return `송장번호 ${decoy}: 상태와 날짜는 다른 메일 기준`;
});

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
