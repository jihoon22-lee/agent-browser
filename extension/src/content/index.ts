import { visualTarget } from './visual-target';
import { resolveRef } from "./refs";
import { resetRegistry } from "./refs";
import { clearMarks, readAppeared, takeSnapshot } from "./snapshot";
import { runAction } from "./actions";
import { ProtocolError } from "../protocol/errors";
import { cancelCommands, checkCancelled, withCommandCancellation } from "./cancellation";
import { endWatch, pageQuiet, watchChanges } from "./observe";
import { deliveringAgentInput, observeUserInput } from "./user-input";
import { interruptPicker, pickerAt, startPicker, stopPicker } from "./picker";
import { PICKER_SINK_PATH } from "../protocol/picker";
import { pageTools } from "./webmcp";

declare global { interface Window { __agentBrowserContent?: boolean } }
/** The longest a snapshot waits for the page to stop changing, whatever it was asked for. */
const MAX_QUIET_MS = 3000;

if (!window.__agentBrowserContent) {
  window.__agentBrowserContent = true;
  const inputState = observeUserInput(window);
  // BFCache restores the same document and JS heap: old refs must not revive.
  // A page that is left keeps nothing timed or noted of the input that ran in it: it may come back
  // from the back/forward cache with its script state as it was.
  window.addEventListener('pagehide', () => { resetRegistry(); endWatch(); clearMarks(); });
  // Commands that only read the page; any other is the agent's input, which no element pick may sit under.
  const READS = new Set(["snapshot", "quiet", "appeared", "conditions", "extract", "wait", "link", "close-check", "webmcp.list"]);
  let acting = 0;
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.kind === "input-state") {
      sendResponse(inputState());
      return;
    }
    // The agent's own input checks or hits this page next: a pick here ends first.
    if (msg?.kind === "visual-target" || msg?.kind === "trusted-verify") interruptPicker();
    if(msg?.kind==='visual-target'){
      try{sendResponse(visualTarget(msg.action,msg.key,msg.points));}catch{sendResponse({ok:false});}return;
    }
    if (msg?.kind === "trusted-verify") {
      try {const el=resolveRef(msg.ref,false,'dispatch');let focused:Element|null=document.activeElement;while(focused?.shadowRoot?.activeElement)focused=focused.shadowRoot.activeElement;
        let hit:Element|null=msg.point?document.elementFromPoint(msg.point.x,msg.point.y):null;
        while(hit?.shadowRoot){const next=hit.shadowRoot.elementFromPoint(msg.point.x,msg.point.y);if(!next||next===hit)break;hit=next;}
        let within=false;for(let n:Element|null=hit;n;n=n.parentElement??(n.getRootNode() as ShadowRoot).host??null)if(n===el){within=true;break;}
        const label=hit?.closest('label');if(label&&'labels' in el&&[...((el as HTMLInputElement).labels??[])].includes(label))within=true;
        sendResponse({ok:(!msg.focus || el===focused || el.contains(focused))&&(!msg.point||within)});
      }catch{sendResponse({ok:false});}return;
    }
    if (msg?.kind === "cancel") {
      cancelCommands(msg);
      sendResponse({ ok: true });
      return;
    }
    // The side panel's element picker: the top frame lays the sink, every frame answers for its own elements.
    if (msg?.kind === "picker-start") {
      const id = String(msg.pickId);
      sendResponse(startPicker({ id, top: msg.top === true, sinkUrl: `${chrome.runtime.getURL(PICKER_SINK_PATH)}?pick=${encodeURIComponent(id)}`,
        busy: () => deliveringAgentInput() || acting > 0, ...(Number(msg.timeoutMs) > 0 ? { timeoutMs: Number(msg.timeoutMs) } : {}) }));
      return;
    }
    if (msg?.kind === "picker-at") {
      sendResponse(pickerAt(msg));
      return;
    }
    if (msg?.kind === "picker-stop") {
      stopPicker(String(msg.pickId));
      sendResponse({ ok: true });
      return;
    }
    if (msg?.kind !== "cmd") return;
    const input = !READS.has(String(msg.method));
    // What the page does from here on is timed, for the reads that follow this input (`pageQuiet`).
    if (input) { interruptPicker(); acting++; watchChanges(); }
    (async () => {
      if (msg.method === "snapshot") return withCommandCancellation(msg.params, () => takeSnapshot({ ...msg.params, checkLayout: true }));
      // Before the snapshot attached to an action is read: wait, within that time, until the page the
      // action produced has stopped changing.
      if (msg.method === "quiet") return withCommandCancellation(msg.params, (signal) => pageQuiet(Math.min(Number(msg.params?.quietMs) || 0, MAX_QUIET_MS), signal, undefined, msg.params?.sinceInput === true));
      if (msg.method === "appeared") return withCommandCancellation(msg.params, (signal) => readAppeared(msg.params, signal, () => checkCancelled(msg.params, signal)));
      if (msg.method === "webmcp.list" || msg.method === "webmcp.call") return pageTools(msg.method, msg.params);
      return runAction(msg.method, msg.params);
    })().finally(() => { if (input) acting--; }).then(
      (result) => sendResponse({ ok: true, result }),
      (e) => sendResponse({ ok: false, error: e instanceof ProtocolError ? e.toRpc() : { code: "INTERNAL", message: String(e), retry: "never" } }),
    );
    return true;
  });
}
