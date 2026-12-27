// Task modules for `run-agent.mjs --task <id>`. Each default-exports
// { id, startPage, params(seed), prompt({fixtureUrl, tabId, params}), score({fixtureLog, finalText, finalTabs, initialTabId, fixtureUrl, params}) -> {checks, notes?}, hidden?(params) }.
// `score` reads outcomes only; `notes` are recorded but never gate success; `hidden` lists answers a prompt must not contain.
import searchDetail from './search-detail.mjs';
import orderForm from './order-form.mjs';
import boardCollect from './board-collect.mjs';
import compareCart from './compare-cart.mjs';
import settingsTabs from './settings-tabs.mjs';
import inboxTrack from './inbox-track.mjs';
import { WORKPLACE_TASKS } from '../workplace-bench/tasks.mjs';

export const TASKS = Object.fromEntries([searchDetail, orderForm, boardCollect, compareCart, settingsTabs, inboxTrack].map(task => [task.id, task]));
export const TASK_IDS = Object.keys(TASKS);
export const WORKPLACE_MAP = Object.fromEntries(WORKPLACE_TASKS.map(task => [task.id, task]));
export const WORKPLACE_TASK_IDS = Object.keys(WORKPLACE_MAP);
export function getTask(id) {
  if (Object.hasOwn(TASKS, id)) return TASKS[id];
  if (Object.hasOwn(WORKPLACE_MAP, id)) return WORKPLACE_MAP[id];
  throw new Error('Unknown task ' + JSON.stringify(id) + '; known: ' + TASK_IDS.join(', '));
}
