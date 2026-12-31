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
      if (!entry || entry.accepted !== undefined) return;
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
    /** The operation acted on its page again. What was asked before, and a yes nobody took yet, were about the page as it was. */
    changed(operationId: string) {
      const over = [...entries.values()].filter(entry => entry.operationId === operationId && !entry.waiters.size);
      over.forEach(remove);
      if (over.some(entry => entry.accepted === undefined)) refresh();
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
