// An answer as the chat holds it, with results in the shape the Bridge gives them.
import type { Data, UiMessage } from "../src/sidepanel/workbench-state";

let parts = 0;
const part = (tool: string, state: Data): Data => ({ id: `t${++parts}`, type: "tool", tool: `browser_browser_${tool}`, state: { status: "completed", ...state } });

/** One browser call. `result` adds to what every answer has. */
export const call = (tool: string, input: Data = {}, result: Data = {}): Data =>
  part(tool, { input: { operationId: "op-1", ...input }, output: JSON.stringify({ ok: true, tool: `browser_${tool}`, executed: "yes", verified: null, data: { executed: true }, ...result }) });
/** What a script inside `execute` called; the chat gets no results of it. */
export const script = (...toolCalls: Array<[string, Data, string?]>): Data => ({
  id: `t${++parts}`, type: "tool", tool: "execute",
  state: { status: "completed", input: {}, output: "undefined", metadata: { toolCalls: toolCalls.map(([tool, input, status = "completed"]) => ({ tool: `agentbrowser.browser_${tool}`, status, input })) } },
});

export type Element = { ref?: string; role: string; name: string } & Data;
/** A page as `browser_snapshot` tells it. Elements get the refs `s1f0e1`, `s1f0e2`… */
export const page = (url: string, title: string, elements: Element[] = [], shot = 1): Data => ({
  snapshotId: shot, tabId: 7, url, title,
  frames: [{ frameId: 0, frameRef: `s${shot}f0`, url, title, text: { content: title }, elements: elements.map((element, i) => ({ ref: `s${shot}f0e${i + 1}`, tag: "input", ...element })) }],
});
export const read = (...of: Parameters<typeof page>) => call("snapshot", {}, { executed: "no", data: page(...of) });
export const failed = (tool: string, input: Data, code = "ELEMENT_NOT_FOUND") => call(tool, input, { ok: false, executed: code === "EXECUTION_UNKNOWN" ? "unknown" : "no", data: null, error: { code, message: "no" } });

export const says = (text: string): Data => ({ id: `t${++parts}`, type: "text", text });
export const answer = (...given: Data[]): UiMessage => ({ info: { id: `a${++parts}`, role: "assistant", time: { created: 1, completed: 2 } }, parts: given });
