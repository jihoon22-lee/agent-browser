export function prepareTaskTab(
  call: (name: string, args: Record<string, unknown>) => Promise<any>,
  options: { fixtureUrl: string; startPage: string; tabId: number; tabs: Array<{ tabId: number; url?: string }>; keep?: Set<number> },
): Promise<{ closedTabs: number[]; releasedStale: string | null; steps: Array<{ tool: string; action?: string; ok: boolean; code?: string | null }> }>;
