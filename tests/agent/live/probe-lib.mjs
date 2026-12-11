// Model-free reachability of live task start pages and the fixed task set built from it. Pure functions.
import { LEVELS, ranked } from './tasks.mjs';

// Bot checks and challenge pages (not consent walls). Strong markers name a challenge wherever they appear; weak ones
// ("captcha", "access denied", "security check") also occur on normal pages (a form "protected by reCAPTCHA"), so in
// the body they count only together with an error status. Any marker in the title counts.
const STRONG = 'just a moment|attention required|performing security verification|verify (?:that )?you are (?:a )?human|are you a robot|checking your browser|client challenge|pardon our interruption|request (?:was )?blocked|bot detection|press (?:and|&) hold|unusual traffic|you have been blocked';
const WEAK = 'captcha|access denied|security check';
const ANY = new RegExp(`${STRONG}|${WEAK}`, 'gi'), STRONG_RE = new RegExp(`^(?:${STRONG})$`, 'i');
/** Every distinct marker in order of first appearance (lower case). */
export const challengesIn = text => [...new Set([...String(text ?? '').matchAll(ANY)].map(match => match[0].toLowerCase()))];
export const challengeIn = text => challengesIn(text)[0] ?? null;

/** `{ error?, status?, title?, text? }` of one visit → `{ verdict: reachable|blocked|unreachable, reason }`. */
export function classifyVisit({ error, status, title, text }) {
  if (error) return { verdict: 'unreachable', reason: String(error).split('\n')[0].slice(0, 200) };
  const http = Number.isInteger(status) && status >= 400 ? 'HTTP ' + status : null;
  const inText = challengesIn(text), strong = inText.find(m => STRONG_RE.test(m));
  const marker = challengeIn(title) ? 'title: ' + challengeIn(title) : strong ? 'page: ' + strong : http && inText.length ? 'page: ' + inText[0] : null;
  if (marker) return { verdict: 'blocked', reason: [[403, 429, 503].includes(status) ? http : null, marker].filter(Boolean).join('; ') };
  if (status === 403 || status === 429) return { verdict: 'blocked', reason: http };
  if (http) return { verdict: 'unreachable', reason: http };
  return { verdict: 'reachable', reason: null };
}

/** The sample (each level's first quota of the seeded order) followed by `reserve` more tasks per level. */
export function probeList(tasks, { n, seed, reserve }) {
  const { order, quota } = ranked(tasks, { n, seed });
  return LEVELS.flatMap(level => {
    const q = quota[level] ?? 0, extra = reserve ?? Math.max(5, q);
    return order[level].slice(0, q + extra).map((task, rank) => ({ taskId: task.taskId, level, website: task.website, role: rank < q ? 'sample' : 'reserve', rank }));
  });
}

/** Keeps reachable sample tasks in place and replaces the others with the next reachable reserve of the same level. */
export function buildSet({ list, visits }) {
  const verdict = task => { const visit = visits[task.taskId]; if (!visit) throw new Error('Task ' + task.taskId + ' was not probed'); return visit; };
  const tasks = [], replaced = [], shortfall = {}, quota = {};
  for (const level of LEVELS) {
    const samples = list.filter(t => t.level === level && t.role === 'sample').sort((a, b) => a.rank - b.rank);
    const reserves = list.filter(t => t.level === level && t.role === 'reserve').sort((a, b) => a.rank - b.rank);
    quota[level] = samples.length;
    let next = 0;
    for (const task of samples) {
      const visit = verdict(task);
      if (visit.verdict === 'reachable') { tasks.push({ taskId: task.taskId, level }); continue; }
      while (next < reserves.length && verdict(reserves[next]).verdict !== 'reachable') next++;
      const replacement = next < reserves.length ? reserves[next++] : null;
      if (replacement) tasks.push({ taskId: replacement.taskId, level, replaces: task.taskId });
      else shortfall[level] = (shortfall[level] ?? 0) + 1;
      replaced.push({ taskId: task.taskId, level, verdict: visit.verdict, reason: visit.reason, replacement: replacement?.taskId ?? null });
    }
  }
  return { quota, tasks, replaced, shortfall };
}
