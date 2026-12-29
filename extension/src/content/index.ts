import { observeEditorChanges } from "./editor-state";
import { clearReplayTargets } from "./replay-target";
import { visualTarget } from './visual-target';
import { resolveRef } from "./refs";
import { resetRegistry } from "./refs";
import { highlight } from "./highlight";
import { takeSnapshotAsync } from "./snapshot";
import { clearFrameHit, coveringFramePlace, frameHitFor, reaches, reachableOverlayRef, resetTyped, runAction, topAt } from "./actions";
import { ownPlace } from "./frame-place";
import { composedContains, deepActiveElement, isDisabled } from "./dom";
import { ProtocolError } from "../protocol/errors";
import { cancelCommands, withCommandCancellation } from "./cancellation";
import { deliveringAgentInput, observeUserInput } from "./user-input";
import { interruptPicker, pickerAt, startPicker, stopPicker } from "./picker";
import { PICKER_SINK_PATH } from "../protocol/picker";
import { pageTools } from "./webmcp";
import { attachDomRecorder } from "./recorder";
import { detectHitlBlocker } from "./hitl-detect";
import { createSomOverlay } from "./som-overlay";

declare global { interface Window { __agentBrowserContent?: boolean } }

if (!window.__agentBrowserContent) {
  window.__agentBrowserContent = true;
  const inputState = observeUserInput(window);
  observeEditorChanges(document);
  // BFCache restores the same document and JS heap: old refs and pending change listeners must not revive.
  window.addEventListener('pagehide', () => { resetRegistry(); clearReplayTargets(); resetTyped(); clearFrameHit(); });
  // Commands that only read the page; any other is the agent's input, which no element pick may sit under.
  const READS = new Set(["replayCheck", "snapshot", "conditions", "extract", "wait", "link", "close-check", "webmcp.list"]);
  let acting = 0;
  let stopDomRecorder: ReturnType<typeof attachDomRecorder> | null = null;
  let removeSomOverlay: (() => void) | null = null;
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.kind === "som-show") {
      try {
        removeSomOverlay?.();
        const overlay = createSomOverlay(document);
        removeSomOverlay = overlay.remove;
        sendResponse({ ok: true, marks: overlay.marks });
      } catch {
        sendResponse({ ok: false, marks: [] });
      }
      return;
    }
    if (msg?.kind === "som-hide") {
      removeSomOverlay?.();
      removeSomOverlay = null;
      sendResponse({ ok: true });
      return;
    }
    if (msg?.kind === "recorder-start") {
      if (!stopDomRecorder) {
        stopDomRecorder = attachDomRecorder(window, event => {
          void chrome.runtime.sendMessage({ kind: "recorder-event", event }).catch(() => {});
        });
      }
      sendResponse({ ok: true, recording: true });
      return;
    }
    if (msg?.kind === "recorder-stop") {
      const finalInput = stopDomRecorder?.();
      stopDomRecorder = null;
      sendResponse({ ok: true, recording: false, finalInput });
      return;
    }
    if (msg?.kind === "hitl-check") {
      try {
        const signal = detectHitlBlocker(document, {
          currentUrl: location.href,
          ...(typeof msg.expectedUrl === "string" ? { expectedUrl: msg.expectedUrl } : {}),
        });
        sendResponse({ ok: true, signal });
      } catch {
        sendResponse({ ok: false });
      }
      return;
    }
    if (msg?.kind === "input-state") {
      sendResponse(inputState());
      return;
    }
    if (msg?.kind === "ready-state") {
      sendResponse({ readyState: document.readyState });
      return;
    }
    if (msg?.kind === "overlay-place") {
      sendResponse(msg.frameHit === undefined ? ownPlace() : coveringFramePlace(msg.frameHit));
      return;
    }
    // The agent's own input checks or hits this page next: a pick here ends first.
    if (msg?.kind === "visual-target" || msg?.kind === "trusted-verify") interruptPicker();
    if(msg?.kind==='visual-target'){
      try{sendResponse(visualTarget(msg.action,msg.key,msg.points));}catch{sendResponse({ok:false});}return;
    }
    if (msg?.kind === "trusted-verify") {
      try {
        const el = resolveRef(msg.ref, false, 'dispatch');
        const focused = deepActiveElement(document);
        const hit = msg.point ? topAt({ clientX: msg.point.x, clientY: msg.point.y }) : null;
        const within = hit && !isDisabled(el) && reaches(hit, el);
        sendResponse({ ok: (!msg.focus || Boolean(focused && composedContains(el, focused))) && (!msg.point || within) });
      } catch { sendResponse({ ok: false }); }
      return;
    }
    if (msg?.kind === "highlight-element") {
      try {
        let el: Element | null = null;
        if (typeof msg.ref === "string" && msg.ref.trim()) {
          try { el = resolveRef(msg.ref.trim(), false); } catch { el = null; }
        }
        if (!el && typeof msg.query === "string" && msg.query.trim()) {
          const needle = msg.query.trim().toLowerCase();
          const candidates = document.querySelectorAll("a,button,input,select,textarea,[role],h1,h2,h3,h4,th,td,li,p,label");
          for (const node of candidates) {
            const label = (node.getAttribute("aria-label") || node.textContent || "").trim().toLowerCase();
            if (label && label.includes(needle)) {
              const rect = node.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) { el = node; break; }
            }
          }
        }
        if (!el) { sendResponse({ ok: false }); return; }
        if (typeof (el as HTMLElement).scrollIntoView === "function") {
          (el as HTMLElement).scrollIntoView({ behavior: "smooth", block: "center" });
        }
        const clear = highlight(el);
        setTimeout(clear, 2500);
        sendResponse({ ok: true });
      } catch {
        sendResponse({ ok: false });
      }
      return;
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
    if (input) { interruptPicker(); acting++; }
    (async () => {
      if (msg.method === "snapshot") return withCommandCancellation(msg.params, async (signal) => {
        if (msg.overlay && (!Number.isSafeInteger(msg.overlayIndex) || msg.overlayIndex < 0 || ownPlace() !== msg.overlayIndex)) return { elements: [] };
        const snapshot = await takeSnapshotAsync({ ...msg.params, checkLayout: true }, signal);
        if (!msg.overlay) return snapshot;
        return { elements: snapshot.elements.filter(el => !el.disabled && ["button", "link", "clickable"].includes(el.role)
          && reachableOverlayRef(el.ref)).map(({ ref, role, name }) => ({ ref, role, name })) };
      });
      if (msg.method === "webmcp.list" || msg.method === "webmcp.call") return pageTools(msg.method, msg.params);
      return runAction(msg.method, msg.params);
    })().finally(() => { if (input) acting--; }).then(
      (result) => sendResponse({ ok: true, result }),
      (e) => sendResponse({ ok: false, frameHit: frameHitFor(e), error: e instanceof ProtocolError ? e.toRpc() : { code: "INTERNAL", message: String(e), retry: "never" } }),
    );
    return true;
  });
}
