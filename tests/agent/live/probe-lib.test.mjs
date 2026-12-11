import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyVisit, challengeIn, challengesIn, probeList, buildSet } from './probe-lib.mjs';
import { parseResult, sample } from './tasks.mjs';

test('the classifier: errors are unreachable, challenge pages and 403/429 are blocked, consent walls are reachable', () => {
  assert.deepEqual(classifyVisit({ error: 'net::ERR_NAME_NOT_RESOLVED at https://x.test/\nCall log: ...' }), { verdict: 'unreachable', reason: 'net::ERR_NAME_NOT_RESOLVED at https://x.test/' });
  assert.deepEqual(classifyVisit({ error: 'Timeout 30000ms exceeded.' }).verdict, 'unreachable');
  assert.deepEqual(classifyVisit({ status: 403, title: 'Just a moment...', text: 'Checking your browser' }), { verdict: 'blocked', reason: 'HTTP 403; title: just a moment' });
  assert.deepEqual(classifyVisit({ status: 200, title: 'example.edu', text: 'Performing security verification. Verify you are human.' }), { verdict: 'blocked', reason: 'page: performing security verification' });
  assert.deepEqual(classifyVisit({ status: 503, title: 'Service Unavailable', text: 'Please complete the CAPTCHA to continue' }), { verdict: 'blocked', reason: 'HTTP 503; page: captcha' });
  assert.deepEqual(classifyVisit({ status: 429, title: 'Too Many Requests', text: '' }), { verdict: 'blocked', reason: 'HTTP 429' });
  assert.deepEqual(classifyVisit({ status: 403, title: 'Forbidden', text: '' }), { verdict: 'blocked', reason: 'HTTP 403' });
  assert.deepEqual(classifyVisit({ status: 200, title: 'Access Denied', text: 'You don\'t have permission to access this server.' }), { verdict: 'blocked', reason: 'title: access denied' });
  assert.deepEqual(classifyVisit({ status: 404, title: 'Not found', text: '' }), { verdict: 'unreachable', reason: 'HTTP 404' });
  assert.deepEqual(classifyVisit({ status: 503, title: 'Maintenance', text: 'Back soon' }), { verdict: 'unreachable', reason: 'HTTP 503' });
  assert.deepEqual(classifyVisit({ status: 200, title: 'Shop', text: 'We use cookies. Accept all cookies or manage your consent preferences.' }), { verdict: 'reachable', reason: null });
  assert.deepEqual(classifyVisit({ status: 200, title: 'Robots and robotics news', text: 'A blocked drain and a captain.' }), { verdict: 'reachable', reason: null });
  // Weak markers in the body of a normal page are not a block; a strong one later in the text still is.
  assert.deepEqual(classifyVisit({ status: 200, title: 'Health news', text: 'This form is protected by reCAPTCHA.' }), { verdict: 'reachable', reason: null });
  assert.deepEqual(classifyVisit({ status: 200, title: 'Store', text: 'access denied | unusual traffic' }), { verdict: 'blocked', reason: 'page: unusual traffic' });
  assert.deepEqual(classifyVisit({ status: 200, title: 'Client Challenge', text: '' }), { verdict: 'blocked', reason: 'title: client challenge' });
  assert.deepEqual(challengesIn('CAPTCHA, then captcha and Access Denied'), ['captcha', 'access denied']);
  assert.equal(challengeIn('Attention Required! | Cloudflare'), 'attention required');
  assert.equal(challengeIn('Pardon Our Interruption'), 'pardon our interruption');
  assert.equal(challengeIn('Fresh produce'), null);
});

const synthetic = counts => Object.entries(counts).flatMap(([level, count]) => Array.from({ length: count }, (_, i) => parseResult({ task_id: level + String(i).padStart(3, '0'), level, task: 'Synthetic task ' + i, website: `https://${level}${i}.example.test/` })));

test('the probe list is the sample followed by seeded reserves of each level', () => {
  const tasks = synthetic({ easy: 20, medium: 30, hard: 10 });
  const list = probeList(tasks, { n: 6, seed: 1, reserve: 2 });
  const picked = sample(tasks, { n: 6, seed: 1 });
  assert.deepEqual(list.filter(t => t.role === 'sample').map(t => t.taskId), picked.map(t => t.taskId));
  assert.deepEqual(['easy', 'medium', 'hard'].map(level => list.filter(t => t.level === level && t.role === 'reserve').length), [2, 2, 2]);
  assert(list.every(t => typeof t.website === 'string' && Number.isInteger(t.rank)));
  assert.deepEqual(probeList(tasks, { n: 6, seed: 1, reserve: 2 }), list, 'deterministic');
});

test('blocked or unreachable sample tasks are replaced by the next reachable reserve of the same level', () => {
  const tasks = synthetic({ easy: 20, medium: 30, hard: 10 });
  const list = probeList(tasks, { n: 6, seed: 1, reserve: 3 });
  const s = list.filter(t => t.role === 'sample'), r = list.filter(t => t.role === 'reserve');
  const easyS = s.filter(t => t.level === 'easy'), easyR = r.filter(t => t.level === 'easy'), hardS = s.filter(t => t.level === 'hard'), hardR = r.filter(t => t.level === 'hard');
  const visits = Object.fromEntries(list.map(t => [t.taskId, { verdict: 'reachable', reason: null }]));
  visits[easyS[1].taskId] = { verdict: 'blocked', reason: 'HTTP 403' };
  visits[easyR[0].taskId] = { verdict: 'unreachable', reason: 'HTTP 404' };
  visits[hardS[0].taskId] = { verdict: 'unreachable', reason: 'timeout' };
  for (const t of hardR) visits[t.taskId] = { verdict: 'blocked', reason: 'HTTP 403' };
  const set = buildSet({ list, visits });
  assert.equal(set.tasks.length, 5, 'hard has no reachable reserve, so one slot stays empty');
  assert.deepEqual(set.tasks.find(t => t.taskId === easyR[1].taskId), { taskId: easyR[1].taskId, level: 'easy', replaces: easyS[1].taskId });
  assert.deepEqual(set.replaced, [
    { taskId: easyS[1].taskId, level: 'easy', verdict: 'blocked', reason: 'HTTP 403', replacement: easyR[1].taskId },
    { taskId: hardS[0].taskId, level: 'hard', verdict: 'unreachable', reason: 'timeout', replacement: null },
  ]);
  assert.deepEqual(set.shortfall, { hard: 1 });
  assert.deepEqual(set.quota, { easy: 2, medium: 3, hard: 1 });
  // Kept sample tasks keep their place; the replacement takes the slot of the task it replaces.
  assert.deepEqual(set.tasks.filter(t => t.level === 'easy').map(t => t.taskId), [easyS[0].taskId, easyR[1].taskId]);
  assert.throws(() => buildSet({ list, visits: { ...visits, [s[0].taskId]: undefined } }), /not probed/);
});
