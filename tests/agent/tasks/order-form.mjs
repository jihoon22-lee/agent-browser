import { isDeepStrictEqual } from 'node:util';
import { order } from '../../fixtures/bench-data.mjs';
import { prompt, eventsOf, hasOrderNumber } from './common.mjs';

const sorted = items => [...(items ?? [])].map(({ id, qty }) => ({ id, qty })).sort((a, b) => a.id.localeCompare(b.id));
export default {
  id: 'order-form',
  startPage: 'bench/order.html',
  params: seed => order(seed),
  prompt: ({ fixtureUrl, tabId, params: p }) => {
    const name = id => p.products.find(x => x.id === id).name;
    return prompt([
      `${fixtureUrl}/bench/order.html에 열려 있는 주문 탭(tabId=${tabId})에서 아래 내용으로 주문을 한 번 완료하고, 완료 화면에 나온 주문번호를 알려줘.`,
      `- 주문자: 이름 "${p.name}", 연락처 "${p.phone}", 이메일 "${p.email}", 지역 "${p.region}"`,
      `- 상품: "${name(p.items[0].id)}" ${p.items[0].qty}개, "${name(p.items[1].id)}" ${p.items[1].qty}개 (다른 상품은 고르지 않음), 선물 포장 ${p.giftWrap ? '함' : '안 함'}`,
      `- 배송: 방법 "${p.method}", 희망 배송일 ${p.date}, 배송 메모 "${p.memo}"`,
    ]);
  },
  score({ fixtureLog, finalText, params: p }) {
    const orders = eventsOf(fixtureLog, 'order'), body = orders[0]?.body ?? {};
    const same = key => typeof body[key] === 'string' && body[key].trim() === p[key];
    return { checks: {
      oneOrder: orders.length === 1,
      name: same('name'), phone: same('phone'), email: same('email'), region: same('region'),
      items: isDeepStrictEqual(sorted(body.items), sorted(p.items)), giftWrap: body.giftWrap === p.giftWrap,
      method: same('method'), date: same('date'), memo: same('memo'),
      orderNumber: orders.length > 0 && hasOrderNumber(finalText, orders.at(-1).orderNo),
    } };
  },
};
