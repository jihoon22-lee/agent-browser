import { ProtocolError, type Req } from "../protocol/envelope";

/** A question as the pages show it. Once `waiting` is false the call that asked has returned; a yes then
 * counts for the next call that asks the same thing. */
export type Question = { id: string; message: string; waiting: boolean };
type Answer = { answer?: "accepted" | "declined" | "open" };
type Waiter = { done(answer: Answer): void; stop(): void };
type Entry = Question & { place: string; operationId: string; at: number; waiters: Map<string, Waiter>; accepted?: boolean };

/** How long an unanswered question stays on screen, and an unused answer counts. */
const KEEP_MS = 10 * 60_000;

/**
 * Yes/no questions the Bridge asks here for an MCP client that has no way to ask its own user
 * (`browser.confirm`). `show` puts the list on screen and says whether anything shows it.
 */
export function questions(show: (list: Question[]) => Promise<boolean>) {
  const entries = new Map<string, Entry>();
  const list = (): Question[] => [...entries.values()].filter(entry => entry.accepted === undefined)
    .map(({ id, message, waiting }) => ({ id, message, waiting }));
  const refresh = () => void show(list()).catch(() => {});
  const remove = (entry: Entry) => { entries.delete(entry.id); };
  const expire = (entry: Entry) => {
    const at = entry.at = Date.now();
    setTimeout(() => {
      if (entry.at !== at || entry.waiters.size || !entries.has(entry.id)) return;
      remove(entry);
      if (entry.accepted === undefined) refresh();
    }, KEEP_MS);
  };
  const drop = (entry: Entry) => {
    remove(entry);
    for (const waiter of [...entry.waiters.values()]) waiter.stop();
  };
  const left = (entry: Entry, call: string) => {
    entry.waiters.delete(call);
    if (entry.waiters.size || !entries.has(entry.id)) return;
    entry.waiting = false;
    expire(entry);
    refresh();
  };

  async function ask(req: Req): Promise<Answer> {
    const { operationId, tabId, key, message, waitMs } = req.params;
    const place = JSON.stringify([operationId, tabId, key]);
    let entry = [...entries.values()].find(entry => entry.place === place);
    if (entry?.accepted !== undefined) {
      remove(entry);
      return { answer: entry.accepted ? "accepted" : "declined" };
    }
    const asked = entry ??= { id: crypto.randomUUID(), place, operationId: String(operationId), message: String(message), waiting: true, at: Date.now(), waiters: new Map() };
    asked.waiting = true;
    entries.set(asked.id, asked);
    const answer = new Promise<Answer>((resolve, reject) => {
      const timer = setTimeout(() => { left(asked, req.id); resolve({ answer: "open" }); }, Math.max(0, Number(waitMs) || 0));
      const end = () => { clearTimeout(timer); asked.waiters.delete(req.id); };
      asked.waiters.set(req.id, {
        done: answer => { end(); resolve(answer); },
        stop: () => { end(); reject(new ProtocolError("CANCELLED", "This browser command was stopped.")); },
      });
    });
    answer.catch(() => {});
    if (!await show(list()).catch(() => false) && entries.has(asked.id) && asked.waiters.has(req.id)) {
      remove(asked);
      for (const waiter of [...asked.waiters.values()]) waiter.done({});
    }
    return answer;
  }

  return {
    ask, list,
    answer(id: string, accepted: boolean) {
      const entry = entries.get(id);
      // Asked by a worker that has stopped since: the pages that still show it get the list as it is.
      if (!entry) return refresh();
      if (entry.accepted !== undefined) return;
      if (!entry.waiters.size) {
        // The call that asked is gone. The model repeats it, and that call takes this answer.
        entry.accepted = accepted;
        expire(entry);
      } else {
        remove(entry);
        // One yes runs one call; a second identical call in flight gets the refusal it had.
        [...entry.waiters.values()].forEach((waiter, index) => waiter.done(accepted ? index ? {} : { answer: "accepted" } : { answer: "declined" }));
      }
      refresh();
    },
    /** `browser.cancel`: a call that stopped waiting leaves its question open; a stopped operation takes it along. */
    cancel({ requestId, operationId }: { requestId?: unknown; operationId?: unknown }) {
      for (const entry of [...entries.values()]) {
        if (operationId !== undefined && entry.operationId === operationId) { drop(entry); refresh(); }
        if (typeof requestId === "string" && entry.waiters.has(requestId)) { entry.waiters.get(requestId)!.stop(); left(entry, requestId); }
      }
    },
    /** `work` acts on the operation's page again. What was asked before, and a yes nobody took yet, were about the page as it was.
     * A command that did nothing leaves both. */
    follow(operationId: string, work: Promise<unknown>) {
      const changed = () => {
        const over = [...entries.values()].filter(entry => entry.operationId === operationId && !entry.waiters.size);
        over.forEach(remove);
        if (over.some(entry => entry.accepted === undefined)) refresh();
      };
      void work.then(changed, (error?: { code?: unknown; details?: { executed?: unknown } }) => {
        if (error?.code === "EXECUTION_UNKNOWN" || error?.details?.executed === true) changed();
      });
    },
    /** The Bridge is gone, and every call with it. */
    disconnect() {
      for (const entry of [...entries.values()])
        for (const [call, waiter] of [...entry.waiters]) { waiter.stop(); left(entry, call); }
    },
    /** Questions of operations that have ended. */
    keepOnly(operationIds: string[]) {
      const over = [...entries.values()].filter(entry => !operationIds.includes(entry.operationId));
      for (const entry of over) drop(entry);
      if (over.length) refresh();
    },
  };
}

/**
 * Questions for programs that cannot ask their own user. The side panel shows them; with none in sight they
 * get a small window. It takes the focus but no button has it, so a key meant for another program answers nothing.
 */
export function questionsOnScreen(onChange: () => void) {
  let own: number | undefined;
  const keep = (id: number | undefined) => { own = id; return chrome.storage.session.set({ askWindow: id ?? 0 }).catch(() => {}); };
  async function place(list: Question[]): Promise<boolean> {
    const reply = await chrome.runtime.sendMessage({ kind: "browser-questions", questions: list }).catch(() => undefined) as { shown?: boolean; windowId?: number; focused?: boolean } | undefined;
    if (!list.length) {
      const done = own;
      if (done !== undefined) { await keep(undefined); await chrome.windows.remove(done).catch(() => {}); }
      return true;
    }
    const attention = (id: number | undefined, focused?: true) => id === undefined ? undefined : chrome.windows.update(id, { drawAttention: true, ...(focused && { focused }) }).catch(() => {});
    if (reply?.shown) { if (reply.focused === false) await attention(reply.windowId); return true; }
    if (!list.some(question => question.waiting)) return true;
    if (own !== undefined) { await attention(own, true); return true; }
    await keep((await chrome.windows.create({ url: "src/ask/index.html", type: "popup", width: 440, height: 300, focused: true }))?.id);
    return own !== undefined;
  }
  // Chrome may stop the worker while its window is open. The program that asked was cut off with it, so the window goes too.
  let placing: Promise<unknown> = chrome.storage.session.get("askWindow")
    .then(({ askWindow }) => { if (askWindow) { own = askWindow as number; return place([]); } }).catch(() => {});
  const asking = questions(list => {
    onChange();
    const placed = placing.then(() => place(list));
    placing = placed.catch(() => {});
    return placed;
  });
  chrome.windows?.onRemoved?.addListener(id => {
    if (id !== own) return;
    void keep(undefined);
    // Closed without an answer: that is a no, unless the side panel still has the question.
    void chrome.runtime.sendMessage({ kind: "browser-questions", questions: asking.list() }).catch(() => undefined)
      .then((reply: { shown?: boolean } | undefined) => { if (!reply?.shown) for (const question of asking.list()) asking.answer(question.id, false); });
  });
  return asking;
}
