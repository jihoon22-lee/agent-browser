type Status = 'passed' | 'failed' | 'unknown' | 'unscored';
type Counters = Record<'passed' | 'failed' | 'skipped' | 'unknown', number>;
type Checks = Record<'fill' | 'select' | 'wait', Counters>;
type Goal = {
  steps?: Array<{tool: string; input: Record<string, unknown>; verified: Record<string, unknown>; once?: boolean}>;
  final: {url: string; element?: {role: string; name: string; checked?: boolean; value?: string}};
  answer?: string;
};
export function verifyRun(events: unknown[], options?: {
  goal?: Goal; answer?: string; stopReason?: string | null; notExecutable?: string | null;
}): {status: Status; checks: Checks};
export function validateGoals(tasks: {taskId: string}[], goals: Record<string, Goal>): void;
export function verifyDirectory(dir: string, options?: {root?: string; goals?: Record<string, Goal>}):
  Promise<{criteria: 'none' | 'retrospective' | 'saved'; tasks: Record<Status | 'missing', number>; checks: Checks}>;
