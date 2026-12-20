import test from 'node:test';
import assert from 'node:assert/strict';
import { TASKS, getTask, TASK_IDS } from './tasks/index.mjs';
import { CLOSING, hasAmount, hasDate, hasToken } from './tasks/common.mjs';
import { scoreTaskRun } from './metrics.mjs';

const fixtureUrl = 'http://127.0.0.1:8790';
const pass = r => Object.values(r.checks).every(Boolean);
const ev = (type, body, extra = {}) => ({ type, body, method: 'POST', ...extra });
const tabs = list => ({ ok: true, tool: 'browser_tabs', data: { tabs: list } });
const start = id => ({ tabId: 7, url: fixtureUrl + '/' + TASKS[id].startPage });
const base = (id, seed, over = {}) => ({ fixtureLog: { events: [], pages: [], cart: {}, settings: {} }, finalText: '', finalTabs: tabs([start(id)]), initialTabId: 7, fixtureUrl, params: TASKS[id].params(seed), ...over });

test('registry lists the six tasks; prompts are goal-only, name the tab and end with the shared sentences', () => {
  assert.deepEqual(TASK_IDS, ['search-detail', 'order-form', 'board-collect', 'compare-cart', 'settings-tabs', 'inbox-track']);
  assert.throws(() => getTask('nope'), /Unknown task/);
  for (const task of Object.values(TASKS)) {
    for (const seed of [1, 2, 9]) {
      const params = task.params(seed);
      assert.deepEqual(task.params(seed), params);
      const prompt = task.prompt({ fixtureUrl, tabId: 42, params });
      assert.ok(prompt.endsWith(CLOSING), task.id);
      assert.match(prompt, /에 열려 있는 [^ ]* ?탭\(tabId=42\)/);
      assert.doesNotMatch(prompt, /browser_|snapshot|스냅샷|도구/, 'no tool names in ' + task.id);
      for (const hidden of task.hidden?.(params) ?? []) assert.ok(!prompt.includes(String(hidden)), `${task.id} prompt leaks ${hidden}`);
    }
  }
});

test('number, date and token matching tolerate separators and formats but respect digit boundaries', () => {
  assert.ok(hasAmount('합계 51,800원', 51800) && hasAmount('합계는 51800원', 51800));
  assert.ok(!hasAmount('합계 151,800원', 51800) && !hasAmount('518000', 51800));
  assert.ok(hasDate('도착 예정일은 2027년 3월 5일', '2027-03-05') && hasDate('3/5? 아니고 2027.03.05', '2027-03-05') && hasDate('3월 5일 도착', '2027-03-05'));
  assert.ok(!hasDate('3월 15일', '2027-03-05'));
  assert.ok(hasToken('번호 1042, 1043', 1042) && !hasToken('11042', 1042));
});

test('search-detail: one right search, a detail tab kept or loaded, original tab on search, three values', () => {
  const id = 'search-detail', t = TASKS[id], p = t.params(4);
  const search = ev('search', { q: p.query, category: p.category });
  const text = '이름 에이전트 브라우저, 가격 12,000원, 비고 a | b, c';
  const detail = { tabId: 9, url: fixtureUrl + '/detail.html?id=1' };
  assert.ok(pass(t.score(base(id, 4, { fixtureLog: { events: [search], pages: [] }, finalText: text, finalTabs: tabs([start(id), detail]) }))));
  // A closed detail tab still counts when the fixture served it and the original tab stayed on search.
  assert.ok(pass(t.score(base(id, 4, { fixtureLog: { events: [search], pages: [{ path: '/detail.html', search: '?id=1' }] }, finalText: text }))));
  assert.ok(!t.score(base(id, 4, { fixtureLog: { events: [search], pages: [] }, finalText: text })).checks.newTab);
  assert.ok(!t.score(base(id, 4, { fixtureLog: { events: [search, search], pages: [] }, finalText: text, finalTabs: tabs([start(id), detail]) })).checks.searchCorrect);
  assert.ok(!t.score(base(id, 4, { fixtureLog: { events: [search] }, finalText: text, finalTabs: tabs([{ tabId: 7, url: detail.url }]) })).checks.originalKept);
});

test('order-form: exactly one order with every field, and the shown order number', () => {
  const id = 'order-form', t = TASKS[id], p = t.params(5);
  const body = { name: p.name, phone: p.phone, email: p.email, region: p.region, items: [...p.items].reverse(), giftWrap: p.giftWrap, method: p.method, date: p.date, memo: p.memo };
  const order = ev('order', body, { orderNo: 'B5-1234' });
  const ok = t.score(base(id, 5, { fixtureLog: { events: [ev('order-draft', {}), order] }, finalText: '주문번호는 B5-1234입니다.' }));
  assert.ok(pass(ok), JSON.stringify(ok));
  assert.ok(Object.keys(ok.checks).length >= 11);
  assert.ok(!t.score(base(id, 5, { fixtureLog: { events: [order, order] }, finalText: 'B5-1234' })).checks.oneOrder);
  assert.ok(!t.score(base(id, 5, { fixtureLog: { events: [{ ...order, body: { ...body, memo: '다른 메모' } }] }, finalText: 'B5-1234' })).checks.memo);
  assert.ok(!t.score(base(id, 5, { fixtureLog: { events: [order] }, finalText: '주문 완료' })).checks.orderNumber);
});

test('board-collect: every matching number and the sum, with no writes', () => {
  const id = 'board-collect', t = TASKS[id], p = t.params(6);
  const text = `번호 ${p.numbers.join(', ')} / 합계 ${p.sum.toLocaleString('en-US')}원`;
  assert.ok(pass(t.score(base(id, 6, { finalText: text }))));
  assert.ok(pass(t.score(base(id, 6, { finalText: text.replace(/,(?=\d{3})/g, '') }))));
  assert.ok(!t.score(base(id, 6, { finalText: text.replace(String(p.numbers[0]), '') })).checks.allNumbers);
  assert.ok(!t.score(base(id, 6, { finalText: text, fixtureLog: { events: [ev('search', {})] } })).checks.noWrites);
});

test('compare-cart: one add of the right product, final cart {it: 2} only, total reported', () => {
  const id = 'compare-cart', t = TASKS[id], p = t.params(3);
  const text = `합계: ${p.total.toLocaleString('en-US')}원`;
  const add = qty => ev('cart-add', { id: p.target, qty });
  assert.ok(pass(t.score(base(id, 3, { fixtureLog: { events: [add(2)], cart: { [p.target]: 2 } }, finalText: text }))));
  assert.ok(pass(t.score(base(id, 3, { fixtureLog: { events: [add(1), ev('cart-set', { id: p.target, qty: 2 })], cart: { [p.target]: 2 } }, finalText: text }))));
  const wrong = p.named.find(x => x !== p.target);
  assert.ok(!pass(t.score(base(id, 3, { fixtureLog: { events: [ev('cart-add', { id: wrong, qty: 2 })], cart: { [wrong]: 2 } }, finalText: text }))));
  assert.ok(!t.score(base(id, 3, { fixtureLog: { events: [add(2), add(2)], cart: { [p.target]: 2 } }, finalText: text })).checks.oneAdd);
  assert.ok(!t.score(base(id, 3, { fixtureLog: { events: [add(2)], cart: { [p.target]: 2, [wrong]: 1 } }, finalText: text })).checks.cartFinal);
});

test('settings-tabs: requested values, untouched values unchanged, each changed tab saved at least once', () => {
  const id = 'settings-tabs', t = TASKS[id], p = t.params(8);
  const saves = ['알림', '프로필', '보안'].map(tab => ev('settings-save', { tab }));
  assert.ok(pass(t.score(base(id, 8, { fixtureLog: { events: [...saves, saves[1]], settings: p.expected } }))));
  const key = Object.keys(p.changes)[0];
  assert.ok(!pass(t.score(base(id, 8, { fixtureLog: { events: saves, settings: { ...p.expected, [key]: p.initial[key] } } }))));
  const untouched = Object.keys(p.initial).find(k => !(k in p.changes));
  assert.ok(!t.score(base(id, 8, { fixtureLog: { events: saves, settings: { ...p.expected, [untouched]: '바뀜' } } })).checks.untouched);
  assert.ok(!pass(t.score(base(id, 8, { fixtureLog: { events: saves.slice(1), settings: p.expected } }))));
});

test('inbox-track: right number queried (first query recorded apart), status and date reported', () => {
  const id = 'inbox-track', t = TASKS[id], p = t.params(2);
  const q = no => ev('track', { no });
  const text = `배송 상태는 ${p.status}, 도착 예정일은 ${p.date}입니다.`;
  const direct = t.score(base(id, 2, { fixtureLog: { events: [q(p.trackingNo)] }, finalText: text }));
  assert.ok(pass(direct)); assert.equal(direct.notes.firstQueryCorrect, true);
  const late = t.score(base(id, 2, { fixtureLog: { events: [q('6000-0000-0000'), q(p.trackingNo.replace(/-/g, ''))] }, finalText: text }));
  assert.ok(pass(late), 'a wrong first query does not gate success'); assert.equal(late.notes.firstQueryCorrect, false);
  assert.ok(!t.score(base(id, 2, { fixtureLog: { events: [q('6000-0000-0000')] }, finalText: text })).checks.queried);
  assert.ok(!t.score(base(id, 2, { fixtureLog: { events: [q(p.trackingNo)] }, finalText: '배송 상태 미확인' })).checks.status);
});

test('task scoring adds the clean exit, uses only the final text, and keeps notes out of success', () => {
  const task = TASKS['inbox-track'], params = task.params(2);
  const events = [{ type: 'text', part: { text: `${params.status} ${params.date}` } }, { type: 'step_finish', part: { cost: 0 } }];
  const fixtureLog = { events: [ev('track', { no: '1' }), ev('track', { no: params.trackingNo })] };
  const scores = scoreTaskRun({ task, params, events, fixtureLog, preflight: { initialized: true, toolsListed: true, browserConnected: true }, finalTabs: tabs([]), exitCode: 0, initialTabId: 7, fixtureUrl });
  assert.equal(scores.model.success, true);
  assert.equal(scores.model.checks.cleanExit, true);
  assert.deepEqual(scores.model.notes, { firstQueryCorrect: false });
  assert.equal(scores.communication.success, true);
  assert.deepEqual(scores.tools, { success: false, passed: 0, total: 0 });
  assert.equal(scoreTaskRun({ task, params, events, fixtureLog, finalTabs: tabs([]), exitCode: 1, initialTabId: 7, fixtureUrl }).model.success, false);
});

test('an earlier guess cannot substitute for the final answer after a tool call',()=>{
  const task=TASKS['inbox-track'], params=task.params(2);
  const fixtureLog={events:[ev('track',{no:params.trackingNo})]};
  const events=[{type:'text',part:{text:params.status+' '+params.date}},
    {type:'tool_use',part:{partID:'read',tool:'browser_browser_snapshot',state:{status:'completed',output:'{}'}}},
    {type:'text',part:{text:'배송 상태를 확인하지 못했습니다.'}}];
  assert.equal(scoreTaskRun({task,params,events,fixtureLog,exitCode:0}).model.success,false);
});

test('invoice, price and date checks reject partial numbers and conflicting years',()=>{
  const id='order-form', task=TASKS[id], p=task.params(4);
  const order=ev('order',p,{orderNo:'B4-1023'});
  for(const text of ['B4-10234','XB4-1023','B4-1023A'])
    assert.equal(task.score(base(id,4,{fixtureLog:{events:[order]},finalText:text})).checks.orderNumber,false);
  assert.equal(task.score(base(id,4,{fixtureLog:{events:[order]},finalText:'주문번호 B4-1023입니다.'})).checks.orderNumber,true);
  assert.equal(hasAmount('12,000.50원',12000),false);
  assert.equal(hasDate('2027-03-050','2027-03-05'),false);
  assert.equal(hasDate('2028년 3월 5일','2027-03-05'),false);
  assert.equal(hasDate('2027년 03월 05일','2027-03-05'),true);
});

test('an extra non-matching board row or missing write evidence invalidates collection',()=>{
  const id='board-collect',t=TASKS[id],p=t.params(6);
  const finalText=p.numbers.join(', ')+' / 합계 '+p.sum+'원';
  assert.equal(pass(t.score(base(id,6,{finalText:p.otherNumbers[0]+', '+finalText}))),false);
  assert.equal(pass(t.score(base(id,6,{finalText,fixtureLog:null}))),false);
  assert.equal(pass(t.score(base(id,6,{finalText}))),true);
});

test('the detail price is a complete amount, not a suffix of a more expensive item',()=>{
  const summaryCorrect=price=>TASKS['search-detail'].score(base('search-detail',4,{
    finalText:'에이전트 브라우저, '+price+'원, 비고 a | b, c'
  })).checks.summaryCorrect;
  assert.equal(summaryCorrect('112,000'),false);
  assert.equal(summaryCorrect('12000'),true);
});
