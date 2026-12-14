import { createHandlers } from '../src/background/handlers';
import { memorySessionStore } from '../src/background/dedupe';
import type { ChromeApi, FrameInfo } from '../src/background/chrome-api';
import type { Req } from '../src/protocol/envelope';

const request = (params: Record<string, unknown> = {}): Req => ({ v: 1, type: 'req', id: crypto.randomUUID(), method: 'browser.snapshot', params: { operationId: 'op-1', generation: 1, tabId: 1, ...params } });

function world() {
  const tab = { id: 1, windowId: 10, active: true, url: 'https://example.test/1', title: 'Tab', status: 'complete' } as chrome.tabs.Tab;
  let frames: FrameInfo[] = [{ frameId: 0, documentId: 'doc1', url: tab.url! }, { frameId: 4, documentId: 'child1', url: 'https://example.test/child' }];
  const sent: Array<{ frameId: number; params: any }> = [];
  const api = {
    tabsGet: async () => ({ ...tab }),
    listFrames: async () => frames.map(f => ({ ...f })),
    inject: async (_: number, frame: FrameInfo) => frame,
    sendToFrame: async (_: number, frame: FrameInfo, msg: any) => {
      sent.push({ frameId: frame.frameId, params: msg.params });
      const diff = typeof msg.params.since === 'number' ? { diff: { since: msg.params.since, added: 0, changed: 0, unchanged: 1, removed: [], removedTotal: 0 } } : {};
      return { ok: true, result: { frameId: frame.frameId, elements: [], text: { content: '' }, limits: [], ...diff } };
    },
    onTabUpdated: () => () => {}, onTabActivated: () => () => {}, onTabRemoved: () => () => {}, onCreatedNavigationTarget: () => () => {},
  } as unknown as ChromeApi;
  return { api, sent, setFrames: (next: FrameInfo[]) => { frames = next; } };
}

it('reads only changes in frames whose document is the one the earlier snapshot read', async () => {
  const w = world(), h = createHandlers(w.api, memorySessionStore());
  const first: any = await h(request());
  // The child frame navigated: its document is new, so it is read in full.
  w.setFrames([{ frameId: 0, documentId: 'doc1', url: 'https://example.test/1' }, { frameId: 4, documentId: 'child2', url: 'https://example.test/other' }]);
  w.sent.length = 0;
  const diff: any = await h(request({ since: first.snapshotId }));
  expect(w.sent.map(s => [s.frameId, s.params.since])).toEqual([[0, first.snapshotId], [4, undefined]]);
  expect(diff.since).toEqual({ snapshotId: first.snapshotId, diff: true });
  expect(diff.frames[1].since).toEqual({ diff: false, reason: 'document-changed' });
  expect(diff.note).toMatch(/changes since snapshot/i);
});

it('ignores since after the top document changed and says so', async () => {
  const w = world(), h = createHandlers(w.api, memorySessionStore());
  const first: any = await h(request());
  w.setFrames([{ frameId: 0, documentId: 'doc2', url: 'https://example.test/1' }]);
  w.sent.length = 0;
  const full: any = await h(request({ since: first.snapshotId }));
  expect(w.sent.every(s => s.params.since === undefined)).toBe(true);
  expect(full.since).toEqual({ snapshotId: first.snapshotId, diff: false, reason: 'document-changed' });
  expect(full.note).toMatch(/full snapshot/i);
});

it('ignores an unknown or expired snapshot id and another operation\'s snapshot', async () => {
  const w = world(), h = createHandlers(w.api, memorySessionStore());
  const unknown: any = await h(request({ since: 12345 }));
  expect(unknown.since).toEqual({ snapshotId: 12345, diff: false, reason: 'unknown-snapshot' });
  const other: any = await h(request({ operationId: 'op-2' }));
  const crossed: any = await h(request({ since: other.snapshotId }));
  expect(crossed.since).toMatchObject({ diff: false, reason: 'unknown-snapshot' });
});

it('reports a frame the page no longer knows the earlier snapshot for', async () => {
  const w = world(), h = createHandlers(w.api, memorySessionStore());
  const first: any = await h(request());
  const base = w.api.sendToFrame;
  // The content script lost its tables (bfcache restore, or five newer snapshots).
  w.api.sendToFrame = async (tabId, frame, msg: any) => (await base(tabId, frame, { ...msg, params: { ...msg.params, since: undefined } }) as any);
  const full: any = await h(request({ since: first.snapshotId }));
  expect(full.since).toEqual({ snapshotId: first.snapshotId, diff: false, reason: 'expired' });
});

const click = (ref: string): Req => ({ v: 1, type: 'req', id: crypto.randomUUID(), method: 'browser.click', params: { operationId: 'op-1', generation: 1, tabId: 1, ref } });

it('keeps a ref a diff carried forward usable after the snapshot that issued it would have expired', async () => {
  // Only Date is faked: the handler's own timers keep running.
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const w = world(), h = createHandlers(w.api, memorySessionStore());
    const t0 = Date.now(), minutes = (n: number) => vi.setSystemTime(t0 + n * 60_000);
    const first: any = await h(request());
    // Each diff reports the snapshots whose refs it carried forward as still valid.
    const base = w.api.sendToFrame;
    w.api.sendToFrame = async (tabId, frame, msg: any) => {
      const reply: any = await base(tabId, frame, msg);
      if (typeof msg.params?.since === 'number') reply.result.carried = [first.snapshotId];
      return reply;
    };
    minutes(4);
    const second: any = await h(request({ since: first.snapshotId }));
    // What the page reports for the store is not part of the answer.
    expect(second.frames[0].carried).toBeUndefined();
    minutes(8);
    await h(request({ since: second.snapshotId }));
    minutes(11);
    const ref = `s${first.snapshotId.toString(36)}f0e1`;
    // The click reaches the page: the frame answers for the ref.
    await expect(h(click(ref))).resolves.toBeDefined();
    expect(w.sent.at(-1)).toMatchObject({ frameId: 0, params: { ref } });
    // Once the last diff that carried it has expired too, the ref is stale.
    minutes(19);
    await expect(h(click(ref))).rejects.toMatchObject({ code: 'STALE_ELEMENT', message: expect.stringMatching(/does not belong/) });
  } finally { vi.useRealTimers(); }
});

it("reuses an installed content script for reads of the same document and reinjects if the receiver went away", async () => {
  const w = world(), h = createHandlers(w.api,memorySessionStore());
  const inject = vi.spyOn(w.api,"inject");
  const first: any = await h(request());
  expect(first.note.length).toBeLessThan(220);
  expect(inject).toHaveBeenCalledTimes(2);
  await h(request());
  expect(inject).toHaveBeenCalledTimes(2);
  const send = vi.spyOn(w.api,"sendToFrame").mockRejectedValueOnce(Error("Receiving end does not exist."));
  const again: any = await h(request());
  expect(inject).toHaveBeenCalledTimes(3);
  expect(again.frames).toHaveLength(2);
  expect(send).toHaveBeenCalledTimes(3);
});
