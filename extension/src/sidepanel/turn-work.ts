// What the agent did in the browser during an answer, as the calls kept in the chat tell it.
import { reportedOutcome } from "./browser-activity";
import { browserTool, nestedToolCalls } from "./tool-names";
import type { Data, UiMessage } from "./workbench-state";

export type WebPage = { url: string; title: string };
/** `tool`: without its prefix, as playbook steps name it. `page`: where the call left the browser, if that is known. */
export type BrowserCall = { tool: string; input: Data; result: Data | null; done: boolean; page?: WebPage };

const record = (value: unknown): Data => value && typeof value === "object" && !Array.isArray(value) ? value as Data : {};
const plain = (tool: string) => tool.replace(/^browser_/, "");
/** A call can fail after it did what it was asked to, and one whose outcome nobody knows did not count as done. */
const happened = (result: Data) => result.ok === true || result.executed === "yes";

function pageIn(...places: unknown[]): WebPage | undefined {
  for (const place of places) {
    const { url, title } = record(place);
    if (typeof url === "string" && /^https?:/i.test(url)) return { url, title: typeof title === "string" ? title : "" };
  }
}

function read(name: string, given: unknown, status: string | undefined, result: Data | null): BrowserCall[] {
  const tool = plain(browserTool(name) ?? ""), input = record(given), data = record(result?.data);
  if (!tool) return [];
  if (tool !== "batch") {
    const done = result ? happened(result) : status === "completed";
    // A link can open its page in another tab, where the work goes on at once.
    const opened = (Array.isArray(data.openedTabs) ? data.openedTabs.map(record) : []).filter(tab => tab.adopted).flatMap(tab => [tab, { ...tab, url: tab.pendingUrl }]);
    return [{ tool, input, result, done, page: done ? pageIn(...opened, data.snapshot, data.tab, data, result?.verified, tool === "navigate" || tool === "tabs" ? input : null) : undefined }];
  }
  const steps: Data[] = Array.isArray(input.steps) ? input.steps.map(record) : [], came: unknown[] = Array.isArray(data.steps) ? data.steps : [];
  const calls = steps.flatMap(({ tool, arguments: below, args, ...beside }, i) => read(`browser_${plain(String(tool))}`, { ...record(below ?? args), ...beside }, status, result && record(came[i])));
  const last = calls.filter(call => call.done).at(-1);
  if (last) last.page ??= pageIn(data.snapshot);
  return calls;
}

/** Every browser call in the order it was made, also those of a batch or a script. */
export const browserCalls = (messages: UiMessage[]): BrowserCall[] => messages.flatMap(message => message.parts.flatMap(part => {
  if (part.type !== "tool") return [];
  const state = part.state ?? {}, nested = nestedToolCalls(state);
  return nested.length ? nested.flatMap(call => read(call.tool, call.input, call.status, null)) : read(part.tool, state.input, state.status, reportedOutcome(state));
}));

/** `acts`: it did more than read the page it was on. `first`, `last`: the pages it began and ended on. */
export type TurnWork = { acts: boolean; first?: WebPage; last?: WebPage };
const ACTS = new Set(["navigate", "click", "fill", "select", "press"]), AROUND = new Set(["bookmarks", "downloads"]), ENTERS = new Set(["attach", "new", "switch"]);
/** Going to a page counts too: only reading what was already open does not. */
const acts = ({ tool, input }: BrowserCall) => ACTS.has(tool) ? input.mode !== "hover" : tool === "tabs" && input.action === "new" && !!input.url;
const known = new WeakMap<UiMessage, TurnWork | null>();

function workOf(message: UiMessage): TurnWork | null {
  const calls = browserCalls([message]).filter(({ tool, input, done }) => done && !AROUND.has(tool) && (tool !== "tabs" || ENTERS.has(input.action)));
  const pages = calls.flatMap(({ page }) => page ?? []);
  return calls.length ? { acts: calls.some(acts), first: pages[0], last: pages.at(-1) } : null;
}

/** Nothing when the answer did not work on a page. */
export function turnWork(messages: UiMessage[]): TurnWork | undefined {
  const works = messages.flatMap(message => {
    let work = known.get(message);
    if (work === undefined) known.set(message, work = workOf(message));
    return work ?? [];
  });
  return works.length ? { acts: works.some(work => work.acts), first: works.find(work => work.first)?.first, last: works.filter(work => work.last).at(-1)?.last } : undefined;
}

export type Turn = { key: string; user: boolean; messages: UiMessage[]; retryText: string };
/** The newest finished answer that worked on pages. `running`: the last answer is still being written. */
export function lastWork(turns: Turn[], running: boolean) {
  for (let at = turns.length - 1; at >= 0; at--) {
    const { key, user, messages, retryText: request } = turns[at]!, { time, error } = messages.at(-1)!.info;
    if (user || error || typeof time?.completed !== "number" || (running && at === turns.length - 1)) continue;
    const work = turnWork(messages);
    if (work) return { key, request, messages, acts: work.acts };
  }
}

/** A request's first line, cut to what fits a name. */
export function nameFrom(request: string): string {
  const letters = [...request.trim().split("\n")[0]!.trim()];
  return letters.length > 40 ? `${letters.slice(0, 39).join("").trimEnd()}…` : letters.join("");
}
