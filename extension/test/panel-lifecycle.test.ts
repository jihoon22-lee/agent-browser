import { describe, expect, it, vi } from "vitest";
import { watchPanelLifecycle, type PanelEvents } from "../src/background/panel-lifecycle";

type Listener = (info: { path: string; windowId: number; tabId?: number }) => void;
function event() {
  const listeners: Listener[] = [];
  return { listeners, addListener: (listener: Listener) => { listeners.push(listener); }, fire: (windowId = 1) => { for (const listener of listeners) listener({ path: "sidepanel.html", windowId }); } };
}

describe("side panel lifecycle", () => {
  it("runs the lease cleanup at once when the panel closes or opens (Chrome 142+)", () => {
    const opened = event(), closed = event(), cleanup = vi.fn();
    expect(watchPanelLifecycle(cleanup, { onOpened: opened, onClosed: closed })).toEqual({ opened: true, closed: true });
    expect(opened.listeners).toHaveLength(1);
    expect(closed.listeners).toHaveLength(1);
    expect(cleanup).not.toHaveBeenCalled();
    closed.fire(7);
    expect(cleanup).toHaveBeenCalledTimes(1);
    opened.fire(7);
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("uses onOpened alone on Chrome 141, which has no onClosed", () => {
    const opened = event(), cleanup = vi.fn();
    expect(watchPanelLifecycle(cleanup, { onOpened: opened })).toEqual({ opened: true, closed: false });
    opened.fire();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("registers nothing and never throws without the events (Chrome 116-140) or without the sidePanel API", () => {
    const cleanup = vi.fn();
    expect(watchPanelLifecycle(cleanup, {})).toEqual({ opened: false, closed: false });
    expect(watchPanelLifecycle(cleanup, undefined)).toEqual({ opened: false, closed: false });
    // A shape that is not an event (no addListener) is ignored rather than called.
    expect(watchPanelLifecycle(cleanup, { onOpened: {} as never, onClosed: null as never })).toEqual({ opened: false, closed: false });
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("reads chrome.sidePanel by default", () => {
    const closed = event(), cleanup = vi.fn();
    const previous = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = { sidePanel: { onClosed: closed } satisfies PanelEvents };
    try {
      expect(watchPanelLifecycle(cleanup)).toEqual({ opened: false, closed: true });
      closed.fire();
      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally { (globalThis as { chrome?: unknown }).chrome = previous; }
  });

  it("keeps a failing cleanup from breaking the event dispatch", () => {
    const closed = event(), cleanup = vi.fn(() => { throw new Error("storage unavailable"); });
    watchPanelLifecycle(cleanup, { onClosed: closed });
    expect(() => closed.fire()).not.toThrow();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
