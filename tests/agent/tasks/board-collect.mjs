import { board } from '../../fixtures/bench-data.mjs';
import { prompt, hasAmount, hasToken } from './common.mjs';

export default {
  id: 'board-collect',
  startPage: 'bench/board.html',
  params: seed => {
    const { owner, status, numbers, sum, rows } = board(seed);
    return { owner, status, numbers, sum, otherNumbers: rows.map(r => r.no).filter(n => !numbers.includes(n)) };
  },
  prompt: ({ fixtureUrl, tabId, params: p }) => prompt([
    `${fixtureUrl}/bench/board.html에 열려 있는 게시판 탭(tabId=${tabId})에서 게시판의 모든 쪽을 확인해, 담당자가 "${p.owner}"이고 상태가 "${p.status}"인 글의 번호를 모두 알려주고 그 글들의 금액 합계도 알려줘.`,
    '게시판에는 아무것도 쓰거나 바꾸지 마.',
  ]),
  hidden: p => [p.sum, ...p.numbers],
  score: ({ fixtureLog, finalText, params: p }) => ({ checks: {
    allNumbers: p.numbers.every(n => hasToken(finalText, n)),
    noExtraRows: !p.otherNumbers.some(n => hasToken(finalText, n)),
    sum: hasAmount(finalText, p.sum),
    noWrites: Array.isArray(fixtureLog?.events) && fixtureLog.events.length === 0,
  } }),
};
