import { ProtocolError } from "../protocol/errors";
import { controlRisk } from "./action-risk";
import { deepActiveElement } from "./dom";
import { bindTarget, resolveRef } from "./refs";

// A fresh snapshot produces new refs even in the same document. This identity lives
// only on the actual node and also checks its record, form and destination.
type Target = { id: string; url: string; risk: string | null; submitter?: Element; check: () => void };
let targets = new WeakMap<Element, Target>();
export function clearReplayTargets() { targets = new WeakMap(); }

function targetFor(params: Record<string,unknown>) {
  const node = typeof params.ref === "string" ? resolveRef(params.ref) : deepActiveElement(document);
  if (!node) throw new ProtocolError("STALE_ELEMENT","작업 대상을 확인할 수 없습니다.");
  return node;
}

function inspect(node: Element, params: Record<string,unknown>) {
  const pressing = typeof params.key === "string";
  const enter = pressing && params.key === "Enter";
  const activates = pressing ? enter || params.key === "Space" || params.key === " "
    : !params.mode || params.mode === "click" || params.mode === "double";
  const submitter = enter && node instanceof HTMLInputElement && node.form
    ? Array.from(node.form.elements).find(e => (e instanceof HTMLButtonElement || e instanceof HTMLInputElement) && e.type === "submit")
    : undefined;
  const risk = activates ? controlRisk(submitter ?? node) : null;
  const old = targets.get(node);
  if (old && old.url === location.href && old.risk === risk && old.submitter === submitter) {
    try { old.check(); return old; } catch { /* the node was repurposed */ }
  }
  const bound = bindTarget(node);
  const action = submitter && bindTarget(submitter);
  const target = {id: crypto.randomUUID(), url:location.href, risk, submitter, check: () => { bound(); action?.(); }};
  targets.set(node, target);
  return target;
}

export function reviewReplayTarget(params: Record<string,unknown>) {
  const {id, risk} = inspect(targetFor(params), params);
  return {targetId:id, risk, confirmClick:!params.key && params.confirmHighRisk === true && !!risk};
}

/** No token in public tool arguments grants permission. Only the Bridge sends
 * this internal field, on the one click/press it already inspected. */
export function checkReplayTarget(params: Record<string,unknown>, node: Element): boolean {
  if (!params.replayTargetId) return false;
  const target = inspect(node, params);
  if (target.id !== params.replayTargetId)
    throw new ProtocolError("STALE_ELEMENT","확인한 대상이 변경됐습니다. 동작을 실행하지 않았습니다.","never",{executed:false});
  targets.delete(node);
  return params.replayApproved === true;
}

export function checkReplayPress(params: Record<string,unknown>) {
  if (params.replayTargetId) checkReplayTarget(params, targetFor(params));
}
