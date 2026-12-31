import { useEffect, useState } from "react";
import { callAutomationBridge } from "./automation-types";

/** Calls back with what changed in the Bridge ("playbook", "schedule", …, or "" when it does not say) and the event's full kind. */
export function onAutomationChange(changed: (what: string, kind: string) => void): () => void {
  const listener = (message: { kind?: string; event?: string; data?: { kind?: string } }) => {
    if (message?.kind !== "bridge-event" || message.event !== "automation.event") return;
    const kind = message.data?.kind ?? "";
    changed(kind.split(".")[0]!, kind);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

export type AttentionCount = { unread: number; pending: number };
const NONE: AttentionCount = { unread: 0, pending: 0 };

/** News the user has not seen and runs that wait for them, also while the automation tab has never been opened. */
export function useAttentionCount(connected: boolean): AttentionCount {
  const [count, setCount] = useState(NONE);
  useEffect(() => {
    if (!connected) { setCount(NONE); return; }
    let latest = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      const version = ++latest;
      // A failed count keeps the last one; the lists themselves say what went wrong.
      callAutomationBridge<Partial<AttentionCount>>("inbox.list", { summary: true })
        .then(({ unread = 0, pending = 0 }) => { if (version === latest) setCount({ unread, pending }); }, () => {});
    };
    ask();
    const stop = onAutomationChange(what => {
      if (!["", "inbox", "handoff", "schedule", "watch"].includes(what)) return;
      clearTimeout(timer);
      timer = setTimeout(ask, 50);
    });
    return () => { latest = -1; clearTimeout(timer); stop(); };
  }, [connected]);
  return count;
}
