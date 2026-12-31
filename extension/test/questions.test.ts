// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { questions, questionsOnScreen, type Question } from "../src/background/questions";

const ask = (id: string, params: Record<string, unknown> = {}) => ({
  v: 1 as const, type: "req" as const, id, method: "browser.confirm",
  params: { operationId: "op", tabId: 11, key: "pay", message: "이 클릭을 한 번 허용할까요?", waitMs: 40_000, ...params },
});

describe("questions for clients that cannot ask their own user", () => {
  let shown: Question[], visible: boolean, box: ReturnType<typeof questions>;
  beforeEach(() => {
    vi.useFakeTimers();
    shown = []; visible = true;
    box = questions(async list => { shown = list; return visible; });
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("waits for the answer and forgets the question", async () => {
    const answer = box.ask(ask("a"));
    await settle();
    expect(shown).toEqual([{ id: expect.any(String), message: "이 클릭을 한 번 허용할까요?", waiting: true }]);
    box.answer(shown[0]!.id, true);
    expect(await answer).toEqual({ answer: "accepted" });
    expect(shown).toEqual([]);
    const next = box.ask(ask("b"));
    await settle();
    box.answer(shown[0]!.id, false);
    expect(await next).toEqual({ answer: "declined" });
    expect(box.list()).toEqual([]);
  });

  it("keeps a question open past the wait and gives a late yes to the repeated call, once", async () => {
    const first = box.ask(ask("a"));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await first).toEqual({ answer: "open" });
    expect(shown).toMatchObject([{ waiting: false }]);
    box.answer(shown[0]!.id, true);
    expect(shown).toEqual([]);
    expect(await box.ask(ask("b"))).toEqual({ answer: "accepted" });
    const again = box.ask(ask("c"));
    await settle();
    expect(shown).toMatchObject([{ waiting: true }]);
    box.answer(shown[0]!.id, false);
    expect(await again).toEqual({ answer: "declined" });
  });

  it("joins a repeated call to the open question instead of asking twice", async () => {
    const first = box.ask(ask("a", { waitMs: 1_000 }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await first).toEqual({ answer: "open" });
    const second = box.ask(ask("b"));
    await settle();
    expect(shown).toHaveLength(1);
    expect(shown[0]!.waiting).toBe(true);
    box.answer(shown[0]!.id, true);
    expect(await second).toEqual({ answer: "accepted" });
  });

  it("lets one yes run one call only", async () => {
    const first = box.ask(ask("a")), second = box.ask(ask("b"));
    await settle();
    box.answer(shown[0]!.id, true);
    expect(await first).toEqual({ answer: "accepted" });
    expect(await second).toEqual({});
  });

  it("drops an answer nobody used within ten minutes, and a question nobody answered", async () => {
    const first = box.ask(ask("a", { waitMs: 1_000 }));
    await vi.advanceTimersByTimeAsync(1_000);
    await first;
    box.answer(shown[0]!.id, true);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const late = box.ask(ask("b", { waitMs: 1_000 }));
    await settle();
    expect(shown).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await late).toEqual({ answer: "open" });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(shown).toEqual([]);
  });

  it("says so when there is nowhere to show the question", async () => {
    visible = false;
    expect(await box.ask(ask("a"))).toEqual({});
    expect(box.list()).toEqual([]);
  });

  it("ends the question with its operation, and only the wait with its call", async () => {
    const stopped = box.ask(ask("a"));
    stopped.catch(() => {});
    await settle();
    box.cancel({ requestId: "a" });
    await expect(stopped).rejects.toMatchObject({ code: "CANCELLED" });
    expect(shown).toMatchObject([{ waiting: false }]);
    const other = box.ask(ask("b", { operationId: "other", key: "close" }));
    await settle();
    expect(shown).toHaveLength(2);
    box.cancel({ operationId: "op" });
    expect(shown).toMatchObject([{ waiting: true }]);
    box.keepOnly(["op"]);
    await expect(other).rejects.toMatchObject({ code: "CANCELLED" });
    expect(shown).toEqual([]);
  });

  it("keeps the question through a lost connection", async () => {
    const lost = box.ask(ask("a"));
    await settle();
    box.disconnect();
    await expect(lost).rejects.toMatchObject({ code: "CANCELLED" });
    box.answer(shown[0]!.id, true);
    expect(await box.ask(ask("b"))).toEqual({ answer: "accepted" });
  });

  it("lets go of a late answer once the page was acted on again", async () => {
    const wait = async (id: string, params = {}) => { const call = box.ask(ask(id, { waitMs: 1_000, ...params })); await vi.advanceTimersByTimeAsync(1_000); await call; };
    await wait("a");
    box.answer(shown[0]!.id, true);
    await wait("b", { key: "delete" });
    await wait("c", { operationId: "other" });
    const waiting = box.ask(ask("d", { key: "close" }));
    await settle();
    // A command that did nothing left the page as it was.
    for (const error of [{ code: "STALE_ELEMENT" }, { code: "ELEMENT_NOT_INTERACTABLE", details: { executed: false } }]) box.follow("op", Promise.reject(error));
    await settle();
    expect(shown).toHaveLength(3);
    box.follow("op", Promise.reject({ code: "EXECUTION_UNKNOWN" }));
    await settle();
    // The yes, and the question whose call had returned, were about the page as it was. A call that still waits blocks the others.
    expect(shown.map(question => question.waiting)).toEqual([false, true]);
    const again = box.ask(ask("e"));
    await settle();
    expect(shown).toHaveLength(3);
    for (const question of shown) box.answer(question.id, false);
    expect([await waiting, await again]).toEqual([{ answer: "declined" }, { answer: "declined" }]);
  });

  it("asks separately for another button, tab or operation", async () => {
    for (const [id, params] of [["a", {}], ["b", { key: "delete" }], ["c", { tabId: 12 }], ["d", { operationId: "op-2" }]] as const) void box.ask(ask(id, params)).catch(() => {});
    await settle();
    expect(shown).toHaveLength(4);
  });
});

describe("where a question shows", () => {
  type Listener = (id: number) => void;
  function browser(session: Record<string, unknown> = {}) {
    const windows = new Set<number>(session.askWindow ? [session.askWindow as number] : []), sent: Question[][] = [];
    let closed: Listener = () => {}, panel = false, next = 7;
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: async (message: { questions: Question[] }) => { sent.push(message.questions); return panel ? { shown: true, windowId: 1, focused: true } : undefined; } },
      storage: { session: { get: async () => ({ ...session }), set: async (items: object) => { Object.assign(session, items); } } },
      windows: {
        create: async () => { windows.add(next); return { id: next++ }; },
        update: async () => ({}), remove: async (id: number) => { windows.delete(id); closed(id); },
        onRemoved: { addListener: (fn: Listener) => { closed = fn; } },
      },
    });
    return { windows, sent, session, showPanel: () => { panel = true; }, box: questionsOnScreen(() => {}) };
  }
  afterEach(() => { vi.unstubAllGlobals(); });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  beforeEach(() => { vi.useFakeTimers(); });

  it("gets a window of its own only without a side panel, and the window goes with the question", async () => {
    const { box, windows, showPanel } = browser();
    const answer = box.ask(ask("a"));
    await settle();
    expect(windows.size).toBe(1);
    box.answer(box.list()[0]!.id, true);
    expect(await answer).toEqual({ answer: "accepted" });
    await settle();
    expect(windows.size).toBe(0);
    showPanel();
    void box.ask(ask("b")).catch(() => {});
    await settle();
    expect(windows.size).toBe(0);
  });

  it("closes the window a stopped worker left behind, and still finds its own after it", async () => {
    const session = { askWindow: 5 };
    const { box, windows, sent } = browser(session);
    await settle();
    expect([...windows]).toEqual([]);
    expect(sent).toEqual([[]]);
    // An answer to a question nobody waits for any more clears it from the pages that still show it.
    box.answer("from-the-old-worker", true);
    await settle();
    expect(sent).toEqual([[], []]);
    const answer = box.ask(ask("a"));
    await settle();
    expect(session.askWindow).toBe([...windows][0]);
    // Closing the window is a no.
    await chrome.windows.remove([...windows][0]!);
    expect(await answer).toEqual({ answer: "declined" });
  });
});
