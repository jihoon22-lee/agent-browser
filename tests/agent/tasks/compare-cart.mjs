import { isDeepStrictEqual } from 'node:util';
import { catalogue } from '../../fixtures/bench-data.mjs';
import { prompt, hasAmount, eventsOf } from './common.mjs';

export default {
  id: 'compare-cart',
  startPage: 'bench/shop.html',
  params: seed => { const c = catalogue(seed); return { names: c.named.map(id => c.products.find(p => p.id === id).name), named: c.named, target: c.target, total: c.total }; },
  prompt: ({ fixtureUrl, tabId, params: p }) => prompt([
    `${fixtureUrl}/bench/shop.html에 열려 있는 상점 탭(tabId=${tabId})에서 ${p.names.map(n => `"${n}"`).join(', ')} 세 상품의 가격과 재고를 확인해, 재고가 있는 것 중 가장 싼 상품 하나를 수량 2개로 장바구니에 담아줘. 다른 상품은 담지 마.`,
    '그다음 장바구니를 열어 합계 금액을 알려줘.',
  ]),
  hidden: p => [p.total, p.total.toLocaleString('en-US')],
  score({ fixtureLog, finalText, params: p }) {
    const adds = eventsOf(fixtureLog, 'cart-add');
    return { checks: {
      // One add of the right product; a quantity corrected on the cart page counts through cartFinal.
      oneAdd: adds.length === 1 && adds[0].body?.id === p.target,
      cartFinal: isDeepStrictEqual(fixtureLog?.cart ?? null, { [p.target]: 2 }),
      total: hasAmount(finalText, p.total),
    } };
  },
};
