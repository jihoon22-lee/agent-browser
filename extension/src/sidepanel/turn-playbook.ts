// Turns what the agent did during an answer into something that can be done again: a playbook, a schedule, a page watch.
import { classifyStepRisk } from "../content/hitl-detect";
import { buildPlaybookMarkdown, deriveUrlPattern, sensitiveName, slugVariable, type PlaybookDraft } from "../content/recorder";
import { missingIn, rejudged, valuesIn } from "./automation/steps";
import type { PageWatchRecord, Playbook, PlaybookStep, PlaybookVariable, ScheduleJob } from "./automation-types";
import { reportedOutcome } from "./browser-activity";
import { browserTool, callText } from "./tool-names";
import { browserCalls, nameFrom, turnWork, type BrowserCall } from "./turn-work";
import type { Data, UiMessage } from "./workbench-state";

const bytes = (text: string) => new TextEncoder().encode(text).length;
const fold = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
const words = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** The name of a value in an address that is good for one visit only. */
const ONE_TIME = /^(?:.*sess(?:ion)?_?id|sso\w*|ticket|saml\w*|sig|signature|x-(?:amz|goog)-.*|auth)$/i;
/** A query or fragment without what signs someone in. "code" is mostly an item's number, but with a "state" it is a login's. */
function lasting(part: string): string {
  const pairs = part.slice(1).split("&"), names = pairs.map(pair => {
    const name = pair.split("=")[0]!;
    try { return decodeURIComponent(name); } catch { return name; }
  });
  const login = names.includes("code") && names.includes("state") ? ["code", "state"] : [];
  return pairs.filter((_, i) => !sensitiveName(names[i]!) && !ONE_TIME.test(names[i]!) && !login.includes(names[i]!)).join("&");
}
/** An address as it may be kept: without what signs someone in, without a query too long for the Bridge, and with nothing a run would fill in. */
function address(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = url.password = "";
    url.pathname = url.pathname.replace(/;[^/]*/g, path => path.replace(/;[^;=]*session[^;]*/gi, ""));
    url.search = lasting(url.search);
    if (url.hash.includes("=")) url.hash = lasting(url.hash);
    return (bytes(url.href) > 2000 ? url.origin + url.pathname : url.href).replace(/[{}]/g, encodeURIComponent);
  } catch { return ""; }
}
/** What a page or an agent said, kept from asking a run for one of the user's values. */
const literal = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll("{{", "{ {"));

/** A step of the answer. `names`: whatever its target was called. `typed`: the text that becomes a value to change. */
type Made = { step: PlaybookStep; names: string[]; typed?: { text: string; secret: boolean } };

/** Elements by ref, from every page the calls have read. */
function elementsIn(messages: UiMessage[]): Map<string, Data> {
  const seen = new Map<string, Data>();
  const collect = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const { ref, tag } = value as Data;
    if (typeof ref === "string" && typeof tag === "string") seen.set(ref, value as Data);
    else Object.values(value).forEach(collect);
  };
  for (const { parts } of messages) for (const part of parts) if (part.type === "tool" && browserTool(part.tool)) collect(reportedOutcome(part.state ?? {})?.data);
  return seen;
}

/** What a call acted on, in the words a replay looks for: a name alone may be part of the element's name, with a role it is all of it. */
function targetOf({ input, result }: BrowserCall, seen: Map<string, Data>): Pick<Made, "names"> & { at: Partial<PlaybookStep> } {
  const ref = words(input.ref), find = words(input.find), resolved = (result?.data?.resolved ?? result?.resolved ?? {}) as Data;
  if (!ref) return { names: [find, words(resolved.name)].filter(Boolean), at: { find, role: find && fold(words(resolved.name)) === fold(find) ? words(resolved.role) || undefined : undefined } };
  const element = seen.get(ref), page = (of: unknown) => String(of).replace(/f\d+e\d+$/, "");
  if (!element) return { names: [ref], at: { find: "" } };
  const twins = [...seen.values()].filter(other => page(other.ref) === page(ref) && other.name === element.name && other.role === element.role);
  return { names: [ref, words(element.name)], at: { find: words(element.name), role: words(element.role) || undefined, context: twins.length > 1 ? words(element.context) || undefined : undefined } };
}

/** What to wait for before reading. Whatever has a number in it will read differently next time. */
function conditions(input: Data, match?: string): Record<string, unknown> | undefined {
  const texts = Object.entries(input).filter(([key, value]) => ["text", "textGone", "newText", "element", "elementGone", "urlIncludes"].includes(key) && words(value));
  if (!texts.length || texts.some(([, value]) => /\d/.test(value))) return undefined;
  return { ...Object.fromEntries(texts), ...(texts.length > 1 && match ? { match } : {}), ...(typeof input.timeoutMs === "number" ? { timeoutMs: input.timeoutMs } : {}) };
}

type Work = { start: string; made: Made[]; left: string[] };
function workOf(turn: UiMessage[], before: UiMessage[]): Work {
  const calls = browserCalls(turn).filter(call => call.done), seen = elementsIn([...before, ...turn]);
  const made: Made[] = [], left = new Set<string>();
  // `at`: where a replay would be now. `closed`: the agent went on in another tab, without saying which page that shows.
  let start = "", at = "", closed = false, scrolls: Made[] = [];
  const add = (step: Partial<PlaybookStep> & { tool: string }, more: Omit<Made, "step"> = { names: [] }) => {
    made.push({ step: literal({ id: "", highRisk: classifyStepRisk(step) !== null, ...step }), ...more });
    if (step.tool !== "scroll") scrolls = [];
  };
  /** A password field is the one whose text the browser gives neither in a page nor after typing. */
  const secret = (names: string[], verified: unknown) => names.some(sensitiveName) || (!!verified && "matches" in (verified as Data) && !("value" in (verified as Data)))
    || [...seen].some(([ref, el]) => el.tag === "input" && el.role === "textbox" && !("value" in el) && names.some(name => name === ref || fold(name) === fold(String(el.name))));
  const same = (a: Made | undefined, tool: string, names: string[]) => a?.step.tool === tool && a.names.some(name => names.some(other => fold(name) === fold(other)));
  const go = (to: string) => {
    const last = made.at(-1)?.step;
    if (!last) start = to;
    else if (to !== at) { if (last.tool === "navigate") last.url = to; else add({ tool: "navigate", url: to }); }
    at = to;
  };
  for (const call of calls) {
    const { tool, input, page } = call, here = page ? address(page.url) : "", mode = words(input.mode) || "click", { at: target, names } = targetOf(call, seen);
    const acts = ["click", "fill", "select", "press"].includes(tool);
    if (tool === "tabs" && input.action === "close") closed = true;
    else if (here && (tool === "tabs" || tool === "navigate" || (!acts && (closed || !made.length)))) { go(here); closed = false; }
    if (["pointer", "upload"].includes(tool) || (tool === "click" && mode === "drag") || (tool === "press" && input.modifiers?.length)
      || (tool === "downloads" && input.action === "savePdf") || (tool === "dialog" && input.action === "respond") || (tool === "webmcp" && input.action === "call")) {
      left.add(callText(`browser_${tool}`, input).title);
    } else if (tool === "click") {
      add({ tool, ...target, mode: mode === "click" ? undefined : mode as PlaybookStep["mode"], waitFor: conditions(input.waitFor ?? {}, input.waitFor?.match) }, { names });
    } else if (tool === "fill" || tool === "type") {
      const text = String(input.text ?? input.value ?? "");
      if (same(made.at(-1), "fill", names)) made.pop();
      add({ tool: "fill", ...target, text }, { names, typed: text ? { text, secret: secret(names, call.result?.verified) } : undefined });
    } else if (tool === "select" || tool === "check" || tool === "uncheck") {
      const checked = tool === "select" ? input.checked : tool === "check", option = checked === undefined ? input.option ?? input.label ?? input.value : undefined;
      if (same(made.at(-1), "select", names)) made.pop();
      add({ tool: "select", ...target, option: option === undefined ? undefined : String(option), checked }, { names });
    } else if (tool === "press") {
      add({ tool, ...(target.find ? target : {}), key: words(input.key) || "Enter", waitFor: conditions(input.waitFor ?? {}, input.waitFor?.match) }, { names });
    } else if (tool === "scroll" && input.direction && !input.ref) {
      scrolls.push({ step: { id: "", tool, direction: String(input.direction), highRisk: false }, names: [] });
    } else if (tool === "wait") {
      const last = made.at(-1)?.step, sought = conditions(input, words(input.match) || "any");
      if (last && sought && ["click", "press"].includes(last.tool)) last.waitFor = sought;
    } else if (tool === "extract" && ["text", "table", "selection"].includes(words(input.kind) || "text")) {
      const kind = words(input.kind) || "text", last = made.at(-1)?.step;
      if (last?.tool !== "extract" || last.kind !== kind) { made.push(...scrolls); add({ tool, kind }); }
    }
    if (here && acts) at = here;
  }
  made.forEach(({ step }, i) => { if (!["extract", "scroll"].includes(made[i + 1]?.step.tool ?? "")) delete step.waitFor; });
  return { start: start || address(calls.find(call => call.page)?.page?.url ?? ""), made, left: [...left] };
}

/** Gives the new steps their ids and the texts typed in them their names, beside those that are taken. */
function finish(list: Array<Made | PlaybookStep>, taken: PlaybookVariable[] = []): { steps: PlaybookStep[]; variables: PlaybookVariable[] } {
  const ids = new Set(list.map(item => "step" in item ? "" : item.id)), names = new Set(taken.map(v => v.name)), variables: PlaybookVariable[] = [];
  let n = 0;
  const steps = list.map(item => {
    if (!("step" in item)) return item;
    const { step, typed } = item;
    do n++; while (ids.has(`step-${n}`));
    if (!typed) return { ...step, id: `step-${n}` };
    const base = slugVariable(step.find ?? "", variables.length + 1);
    let name = base;
    for (let more = 2; names.has(name); more++) name = `${base}_${more}`;
    names.add(name);
    const sensitive = typed.secret || sensitiveName(name);
    variables.push({ name, label: step.find || name, defaultValue: sensitive || bytes(typed.text) > 1000 ? "" : typed.text, required: true, sensitive });
    return { ...step, id: `step-${n}`, text: `{{${name}}}` };
  });
  return { steps, variables };
}

const LONGEST = 100;
/** The steps, counted from 1, whose target the user has to name. */
const blankSteps = (steps: PlaybookStep[]) => steps.flatMap((step, i) => missingIn(step) ? i + 1 : []);

/** `left`: what was done that no playbook can repeat. `blank`: the steps that miss their target, counted from 1.
 * `cut`: it was longer than a playbook can be. */
export type Outcome<T> = { left: string[]; blank: number[]; cut: boolean } & T;

export function playbookOf(request: string, turn: UiMessage[], before: UiMessage[]): Outcome<{ draft: PlaybookDraft }> {
  const { start, made, left } = workOf(turn, before);
  // Whatever runs next, a person or a schedule, wants what the page said in the end.
  if (made.at(-1)?.step.tool !== "extract") made.push({ step: { id: "", tool: "extract", kind: "text", highRisk: false }, names: [] });
  const { steps, variables } = finish(made.slice(0, LONGEST)), name = nameFrom(request), pattern = deriveUrlPattern(start);
  return {
    left, blank: blankSteps(steps), cut: made.length > LONGEST,
    draft: { id: "", name, description: name.endsWith("…") ? request.trim().slice(0, 300).trim() : "", startUrl: start, urlPatterns: pattern ? [pattern] : [], variables, steps, markdown: buildPlaybookMarkdown(steps, variables), allowUnattendedWrite: false },
  };
}

export function scheduleOf(request: string, turn: UiMessage[]): Partial<ScheduleJob> {
  const start = address(turnWork(turn)?.first?.url ?? "");
  return {
    name: nameFrom(request), prompt: request.trim() + (start && !request.includes(start) ? `\n\n시작할 페이지: ${start}` : ""),
    trigger: { type: "cron", expr: "0 9 * * *", tzOffsetMinutes: -new Date().getTimezoneOffset() },
  };
}

export function watchOf(turn: UiMessage[]): Partial<PageWatchRecord> {
  const page = turnWork(turn)?.last;
  return page ? { url: address(page.url), name: page.title } : {};
}

// --- Back into a playbook ----------------------------------------------------------------------

/** The playbook a request asks to repair or to change, with the step that stopped, counted from 0. */
export function namedPlaybook(request: string): { id: string; name: string; step?: number } | undefined {
  const [, name, id, n] = /^\s*‘(.+?)’ 플레이북\(([A-Za-z0-9_-]+)\)(?:의 (\d+)단계)?/.exec(request) ?? [];
  return id ? { id, name: name!, ...(n ? { step: Number(n) - 1 } : {}) } : undefined;
}

const reads = (step: PlaybookStep) => ["extract", "scroll", "wait", "snapshot"].includes(step.tool);
/** A step may leave part of its text to a value: whatever stands there fits. */
const fits = (written = "", said: string) => written.includes("{{") ? written.split(/\{\{.*?\}\}/).every(part => fold(said).includes(fold(part))) : fold(written) === fold(said);
function isSame(old: PlaybookStep, { step, names }: Made): boolean {
  if (old.tool !== step.tool) return false;
  if (old.tool === "navigate") return fits(old.url, step.url ?? "") || address(old.url ?? "") === step.url;
  if (reads(old)) return old.kind === step.kind && old.direction === step.direction;
  if (old.tool === "press" && !old.find) return old.key === step.key;
  return (old.key ?? "") === (step.key ?? "") && names.some(name => fits(old.find, name)) && !(old.context && step.context && fold(old.context) !== fold(step.context));
}

/** `only`: the one step that differs, when nothing else does. Nothing when the answer leaves the playbook as it is. */
export function applyTurn(playbook: Playbook, { step: stopped }: { step?: number }, turn: UiMessage[], before: UiMessage[]): Outcome<{ playbook: Playbook; only?: number }> | undefined {
  const { start, made, left } = workOf(turn, before), old = playbook.steps;
  let list: Array<Made | PlaybookStep>, only: number | undefined;
  if (stopped === undefined) {
    // The answer went through the whole of it: what it did is what the playbook does now.
    const used = new Set<number>(), stay = (i: number) => { used.add(i); list.push(old[i]!); };
    list = made.length && start && playbook.startUrl && start !== address(playbook.startUrl) ? [{ step: { id: "", tool: "navigate", url: start, highRisk: false }, names: [] }] : [];
    for (const item of made) {
      const i = old.findIndex((step, i) => !used.has(i) && isSame(step, item)), last = list.at(-1);
      if (i >= 0) { stay(i); for (let next = i + 1; old[next] && reads(old[next]!) && !used.has(next); next++) stay(next); }
      else if (!last || "step" in last || !isSame(last, item)) list.push(item);
    }
    if (!made.length) return undefined;
  } else {
    const failed = old[stopped];
    if (!failed) return undefined;
    // The run did the steps before; the answer picked up at the one that stopped.
    const besides = old.map(() => [] as Made[]).concat([[]]);
    let next = 0, met: Made | undefined;
    for (const item of made) {
      const i = old.findIndex((step, i) => i >= next && isSame(step, item));
      if (i >= 0) { next = i + 1; if (i === stopped) met = item; } else if (!reads(item.step)) besides[Math.max(next, stopped)]!.push(item);
    }
    const instead = besides[stopped]!, [one] = instead;
    let now: Array<Made | PlaybookStep> = [...instead, failed];
    if (met) {
      const { option } = met.step;
      if (option && failed.option && !fits(failed.option, option)) now = [...instead, { ...failed, option }];
    } else if (instead.length === 1 && one!.step.tool === failed.tool) {
      const { find, role, context, option, url, key } = one!.step;
      now = [rejudged({ ...failed, find, role, context, key, url, ...(option && !failed.option?.includes("{{") ? { option } : {}) }, failed)];
    } else if (instead.length) now = instead;
    else if (next > stopped && !failed.optional) now = [{ ...failed, optional: true }];
    list = old.flatMap((step, i) => i === stopped ? now : [...besides[i]!, step]).concat(besides[old.length]!);
    if (list.length === old.length && list.every((item, i) => (item === old[i]) !== (i === stopped))) only = stopped;
  }
  if (list.length === old.length && list.every((item, i) => item === old[i])) return undefined;
  const wanted = valuesIn(old), { steps, variables } = finish(list.slice(0, LONGEST), playbook.variables), still = valuesIn(steps);
  // A value goes with the last step that asks for it; one no step ever asked for is the user's own business.
  const all = [...playbook.variables.filter(({ name }) => still.has(name) || !wanted.has(name)), ...variables];
  return { left, blank: blankSteps(steps), cut: list.length > LONGEST, only, playbook: { ...playbook, steps, variables: all, markdown: buildPlaybookMarkdown(steps, all) } };
}
