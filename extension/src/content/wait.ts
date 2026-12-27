import { accessibleName, createStyleCache, isInteractive, isPointerTarget, isRendered, roleOf, walkDeep, type NameCache } from "./dom";
import { ariaChecked, ariaChoice, ariaOptions, checkableRole, selectOption } from "./choices";
import { ProtocolError } from "../protocol/errors";
import { pageText } from "./snapshot";
import { resolveRef, resolveRefForRead } from "./refs";
import { clipText } from "./text";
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

/** Count non-overlapping occurrences in rendered text. Only the count leaves the frame. */
export function textCount(wanted: string, text = pageText(document)): number {
  const needle = fold(wanted);
  if (!needle) return 0;
  const source = fold(text);
  let count = 0;
  for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + needle.length)) count++;
  return count;
}

function fieldCondition(p: Record<string,unknown>, result: Record<string,boolean>) {
  if (p.value === undefined && p.option === undefined && p.checked === undefined) return;
  const ref = String(p.ref);
  let el: Element;
  try {
    el = resolveRef(ref);
  } catch (err) {
    if (err instanceof ProtocolError && err.code === "STALE_ELEMENT") el = resolveRefForRead(ref);
    else throw err;
  }
  if (typeof p.value === "string" && (el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && !["password","file","hidden","checkbox","radio"].includes(el.type)))) {
    result.value = el.value === p.value;
  } else if (typeof p.checked === "boolean" && el instanceof HTMLInputElement && ["checkbox","radio"].includes(el.type)) {
    result.checked = !el.indeterminate && el.checked === p.checked;
  } else if (typeof p.checked === "boolean" && checkableRole(roleOf(el))) {
    result.checked = ariaChecked(el) === p.checked;
  } else if (typeof p.option === "string" && (el instanceof HTMLSelectElement || ["combobox", "listbox"].includes(roleOf(el)))) {
    // Resolve by the same priorities as a write. An option that is absent or
    // ambiguous while a list is loading does not yet confirm the requested state.
    try {
      result.option = el instanceof HTMLSelectElement ? selectOption(el,p.option).selected
        : ariaChoice(ariaOptions(el,false),p.option).getAttribute("aria-selected") === "true";
    }
    catch (error) {
      if (!(error instanceof ProtocolError) || error.code !== "ELEMENT_NOT_FOUND") throw error;
      result.option = false;
    }
  } else {
    throw new ProtocolError("INVALID_PARAMS", "The field does not support this check. Passwords and file paths cannot be checked.");
  }
}

/** Internal read-only probe used across document replacements by the background waiter. */
export function textConditions(p: Record<string,unknown>): Record<string,boolean> {
  const result: Record<string,boolean> = {};
  fieldCondition(p, result);
  if (p.text !== undefined || p.textGone !== undefined || p.newText !== undefined) {
    const text = pageText(document);
    if (typeof p.text === "string") result.text = shows(text,p.text);
    if (typeof p.textGone === "string") result.textGone = !shows(text,p.textGone);
    if (typeof p.newText === "string") result.newText = textCount(p.newText,text) > Number(p.beforeTextCount ?? 0);
  }
  if (typeof p.element === "string" || typeof p.elementGone === "string") {
    const names: NameCache = new WeakMap(), cache = createStyleCache();
    const present = new Set<string>();
    const wanted = [p.element,p.elementGone].filter((v): v is string => typeof v === "string").map(fold);
    const checkLayout = document.documentElement.getClientRects().length > 0;
    walkDeep(document, el => {
      if ((!isInteractive(el) && !isPointerTarget(el,cache)) || !isRendered(el,{checkLayout, cache})) return;
      const name = fold(accessibleName(el, false, Infinity, names));
      if (wanted.includes(name)) present.add(name);
    });
    if (typeof p.element === "string") result.element = present.has(fold(p.element));
    if (typeof p.elementGone === "string") result.elementGone = !present.has(fold(p.elementGone));
  }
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
  if (p.settle === true) {
    const timeout = Math.min(Math.max(100, Number(p.timeoutMs ?? 5000)), 30_000);
    const quietMs = Math.min(Math.max(50, Number(p.settleQuietMs ?? 350)), 2_000);
    const start = Date.now();
    return new Promise((resolve, reject) => {
      let finished = false;
      let quietTimer: ReturnType<typeof setTimeout> | undefined;
      const done = () => { finished = true; mo.disconnect(); clearTimeout(quietTimer); clearTimeout(hardTimer); signal?.removeEventListener("abort", abort); };
      const arm = () => {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(() => {
          if (finished) return;
          done();
          resolve({ executed: false, verified: { met: "settle", quietMs }, elapsedMs: Date.now() - start });
        }, quietMs);
      };
      const mo = observePage(() => { if (!finished) arm(); });
      const hardTimer = setTimeout(() => {
        if (finished) return;
        done();
        reject(new ProtocolError("TIMEOUT", `Page did not settle within ${timeout} ms.`, "safe", {
          conditions: ["settle"],
          observedDelta: { url: location.href, textExcerpt: clipText(pageText(document), 240) },
        }));
      }, timeout);
      const abort = () => { done(); reject(cancellationError()); };
      signal?.addEventListener("abort", abort, { once: true });
      arm();
    });
  }
  const startUrl = location.href;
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
    const timer = setTimeout(() => {
      done();
      reject(new ProtocolError("TIMEOUT", `Condition not met within ${timeout} ms.`, "safe", {
        conditions: conds.map(([k]) => k),
        observedDelta: {
          url: location.href,
          urlChanged: location.href !== startUrl,
          textExcerpt: clipText(pageText(document), 240),
        },
      }));
    }, timeout);
    const done = () => { settled = true; mo.disconnect(); clearInterval(poll); clearTimeout(timer); clearTimeout(trailing); signal?.removeEventListener("abort", abort); };
    const abort = () => { done(); reject(cancellationError()); };
    signal?.addEventListener("abort", abort, { once: true });
    check();
  });
}
