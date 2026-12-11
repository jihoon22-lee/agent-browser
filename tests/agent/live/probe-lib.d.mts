export function challengesIn(text: string | null | undefined): string[];
export function challengeIn(text: string | null | undefined): string | null;
export function classifyVisit(visit: { error?: string | null; status?: number | null; title?: string | null; text?: string | null }): { verdict: 'reachable' | 'blocked' | 'unreachable'; reason: string | null };
export function probeList(tasks: unknown[], options: { n: number; seed: number; reserve?: number | null }): Array<{ taskId: string; level: string; website: string; role: 'sample' | 'reserve'; rank: number }>;
export function buildSet(input: { list: unknown[]; visits: Record<string, unknown> }): unknown;
