export type TaskScore = { checks: Record<string, boolean>; notes?: Record<string, boolean> };
export type ScoreInput = { fixtureLog: any; finalText: string; finalTabs: any; initialTabId: number; fixtureUrl: string; params: any };
export type Task = {
  id: string; startPage: string;
  params(seed: number): any;
  prompt(input: { fixtureUrl: string; tabId: number; params: any }): string;
  score(input: ScoreInput): TaskScore;
  hidden?(params: any): unknown[];
};
export const TASKS: Record<string, Task>;
export const TASK_IDS: string[];
export function getTask(id: string): Task;
