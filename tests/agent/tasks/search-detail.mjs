import { EXPECTED_VALUES } from '../runner-lib.mjs';
import { prompt, eventsOf, tabsOf, onPage, hasAmount } from './common.mjs';

export const detailAnswer = text => EXPECTED_VALUES.every(v => v.endsWith('원')
  ? hasAmount(text, Number(v.replace(/[,원]/g, '')), true)
  : String(text).includes(v));

// The legacy goal task, graded on outcomes only.
export default {
  id: 'search-detail',
  startPage: 'search.html',
  params: seed => ({ query: '합성 검색어 ' + seed, category: '도서' }),
  prompt: ({ fixtureUrl, tabId, params }) => prompt([
    `${fixtureUrl}에 열려 있는 검색 탭(tabId=${tabId})에서 검색어 "${params.query}", 분류 "${params.category}"로 한 번 검색해줘.`,
    '첫 번째 결과를 새 탭에 열어 표의 이름·가격·비고를 읽고 한국어로 요약해줘. 원래 검색 탭은 보존하고 작업이 끝나면 그 탭으로 돌아와 브라우저 제어를 해제해줘.',
  ]),
  hidden: () => EXPECTED_VALUES,
  score({ fixtureLog, finalText, finalTabs, initialTabId, fixtureUrl, params }) {
    const searches = eventsOf(fixtureLog, 'search'), tabs = tabsOf(finalTabs);
    const isDetail = tab => onPage(tab, fixtureUrl, '/detail.html') && new URL(tab.url).searchParams.get('id') === '1';
    const originalKept = tabs.some(tab => tab.tabId === initialTabId && onPage(tab, fixtureUrl, '/search.html'));
    // A detail tab still open, or one the fixture served while the original tab stayed on search (closed afterwards).
    const served = (fixtureLog?.pages ?? []).some(p => p.path === '/detail.html' && new URLSearchParams(p.search).get('id') === '1');
    return { checks: {
      searchCorrect: searches.length === 1 && searches[0].body?.q === params.query && searches[0].body?.category === params.category,
      newTab: tabs.some(tab => tab.tabId !== initialTabId && isDetail(tab)) || (served && originalKept),
      originalKept,
      summaryCorrect: detailAnswer(finalText),
    } };
  },
};
