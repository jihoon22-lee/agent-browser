import { ProtocolError } from "../protocol/errors";
import { pageText } from "./snapshot";
import { resolveRef } from "./refs";
import { cancellationError } from "./cancellation";
import { observePage } from "./observe";
import { pauseMs } from "../protocol/conditions";

/** Words as a person reads them: case, runs of spaces, the tab between table cells and a
 * non-breaking space do not matter. browser_snapshot's query reads the page the same way. */
const fold = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
const shows = (text: string, wanted: string) => text.includes(wanted) || fold(text).includes(fold(wanted));
/** A whole-page text read cheaper than this is never paced: an ordinary page answers at once. */
const CHEAP_READ_MS = 4;
/** After a costly read the next one waits ten times its cost (text reads use about a tenth of the page's time), capped here. */
const MAX_READ_GAP_MS = 250;

/** Internal read-only probe used across document replacements by the background waiter. */
export function textConditions(p: Record<string,unknown>): Record<string,boolean> {
  const text=pageText(document),result:Record<string,boolean>={};
  if(typeof p.text==='string')result.text=shows(text,p.text);
  if(typeof p.textGone==='string')result.textGone=!shows(text,p.textGone);
  return result;
}

export function waitFor(p: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  if (signal?.aborted) return Promise.reject(cancellationError());
  const pause = pauseMs(p);
  if (pause !== undefined) return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve({ executed: false, verified: { waitedMs: pause } }); }, pause);
    const abort = () => { clearTimeout(timer); reject(cancellationError()); };
    signal?.addEventListener("abort", abort, { once: true });
  });
  const conds: [string, (text: () => string) => boolean][] = [];
  if (typeof p.text === "string") conds.push(["text", text => shows(text(), p.text as string)]);
  if (typeof p.textGone === "string") conds.push(["textGone", text => !shows(text(), p.textGone as string)]);
  if (typeof p.refGone === "string") {
    // Capture the known node once: snapshot-cache eviction says nothing about its DOM lifetime.
    try {
      const node = resolveRef(p.refGone, true);
      conds.push(["refGone", () => !node.isConnected]);
    } catch (error) { return Promise.reject(error); }
  }
  if (typeof p.urlIncludes === "string") conds.push(["urlIncludes", () => location.href.includes(p.urlIncludes as string)]);
  if (!conds.length) return Promise.reject(new ProtocolError("INVALID_PARAMS", "browser_wait conditions must be text."));
  const timeout = Math.min(Number(p.timeoutMs ?? 5000), 30_000);
  const start = Date.now();
  return new Promise((resolve, reject) => {
    let settled = false, nextRead = -Infinity, trailing: ReturnType<typeof setTimeout> | undefined;
    const readsText = (key: string) => key === "text" || key === "textGone";
    const check = () => {
      if (settled) return true;
      // Reading the whole page is the costly part. On a large page that keeps changing, every change would
      // read it again; a costly read is followed by a pause, with one trailing read so the last change is not
      // missed. Other conditions stay immediate.
      const paced = performance.now() < nextRead;
      if (paced && trailing === undefined && conds.some(([key]) => readsText(key))) {
        trailing = setTimeout(() => { trailing = undefined; check(); }, Math.max(0, Math.ceil(nextRead - performance.now())));
      }
      let cachedText: string | undefined;
      const text = () => {
        if (cachedText === undefined) {
          const began = performance.now();
          cachedText = pageText(document);
          const cost = performance.now() - began;
          nextRead = cost < CHEAP_READ_MS ? -Infinity : performance.now() + Math.min(MAX_READ_GAP_MS, cost * 10);
        }
        return cachedText;
      };
      const holds = ([key, test]: (typeof conds)[number]) => !(paced && readsText(key)) && test(text);
      const met = p.match === 'all' ? (conds.every(holds) ? 'all' : undefined) : conds.find(holds)?.[0];
      if (met) { done(); resolve({ executed: false, verified: { met }, elapsedMs: Date.now() - start }); return true; }
      return false;
    };
    const mo = observePage(() => { check(); });
    const poll = setInterval(() => { mo.refresh(); check(); }, 250);
    const timer = setTimeout(() => { done(); reject(new ProtocolError("TIMEOUT", `Condition not met within ${timeout} ms.`, "safe", { conditions: conds.map(([k]) => k) })); }, timeout);
    const done = () => { settled = true; mo.disconnect(); clearInterval(poll); clearTimeout(timer); clearTimeout(trailing); signal?.removeEventListener("abort", abort); };
    const abort = () => { done(); reject(cancellationError()); };
    signal?.addEventListener("abort", abort, { once: true });
    check();
  });
}
