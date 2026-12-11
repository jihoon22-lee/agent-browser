import { isDeepStrictEqual } from 'node:util';
import { settings, SETTINGS_TABS } from '../../fixtures/bench-data.mjs';
import { prompt, eventsOf } from './common.mjs';

const say = (field, value) => field.type === 'checkbox' ? `"${field.label}" ${value ? '켜기' : '끄기'}` : `"${field.label}"을(를) "${value}"(으)로 바꾸기`;
export default {
  id: 'settings-tabs',
  startPage: 'bench/settings.html',
  params: seed => settings(seed),
  prompt: ({ fixtureUrl, tabId, params: p }) => prompt([
    `${fixtureUrl}/bench/settings.html에 열려 있는 설정 탭(tabId=${tabId})에서 아래 설정을 바꾸고, 바꾼 분류마다 저장해줘. 나머지 설정은 그대로 둬.`,
    ...SETTINGS_TABS.flatMap(tab => Object.entries(p.changes).filter(([k]) => p.fields[k].tab === tab).map(([k, v]) => `- ${tab} 분류: ${say(p.fields[k], v)}`)),
    '끝나면 바꾼 내용을 짧게 알려줘.',
  ]),
  score({ fixtureLog, params: p }) {
    const saved = eventsOf(fixtureLog, 'settings-save'), now = fixtureLog?.settings ?? {};
    const tabs = [...new Set(Object.keys(p.changes).map(k => p.fields[k].tab))];
    return { checks: {
      ...Object.fromEntries(Object.keys(p.changes).map(k => ['changed:' + k, isDeepStrictEqual(now[k], p.expected[k])])),
      untouched: Object.keys(p.initial).filter(k => !(k in p.changes)).every(k => isDeepStrictEqual(now[k], p.initial[k])),
      ...Object.fromEntries(tabs.map(tab => ['saved:' + tab, saved.some(e => e.body?.tab === tab)])),
    } };
  },
};
