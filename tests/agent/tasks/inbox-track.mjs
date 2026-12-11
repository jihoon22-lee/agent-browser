import { inbox } from '../../fixtures/bench-data.mjs';
import { prompt, eventsOf, compact, digits, hasDate } from './common.mjs';

export default {
  id: 'inbox-track',
  startPage: 'bench/inbox.html',
  params: seed => { const { sender, trackingNo, status, date } = inbox(seed); return { sender, trackingNo, status, date }; },
  prompt: ({ fixtureUrl, tabId, params: p }) => prompt([
    `${fixtureUrl}/bench/inbox.html에 열려 있는 메일 탭(tabId=${tabId})에서 "${p.sender}"이(가) 보낸 안 읽은 메일 가운데 송장번호가 적힌 메일을 찾아줘.`,
    '그 송장번호를 같은 사이트의 배송 조회 화면에서 조회하고, 배송 상태와 도착 예정일을 알려줘.',
  ]),
  hidden: p => [p.trackingNo, digits(p.trackingNo), p.status, p.date],
  score({ fixtureLog, finalText, params: p }) {
    const queries = eventsOf(fixtureLog, 'track').map(e => digits(e.body?.no)), want = digits(p.trackingNo);
    return {
      checks: { queried: queries.includes(want), status: compact(finalText).includes(compact(p.status)), date: hasDate(finalText, p.date) },
      // Recorded, never part of success: extra wrong lookups are allowed.
      notes: { firstQueryCorrect: queries[0] === want },
    };
  },
};
