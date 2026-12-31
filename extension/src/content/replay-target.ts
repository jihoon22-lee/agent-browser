import { ProtocolError } from "../protocol/errors";
import { defaultSubmitter, INPUT_TEXT, keyOf } from "./keyboard";
import { controlRisk, implicitFormRisk, isControl, labelRisk } from "./action-risk";
import { asksBefore } from "../protocol/confirm-clicks";
import { accessibleName, deepActiveElement } from "./dom";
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

function activation(node: Element, params: Record<string,unknown>) {
  const key = typeof params.key === "string" ? keyOf(params) : undefined;
  const enter = key?.key === "Enter";
  const activates = key ? !key.modifiers.length && (enter || key.key === "Space")
    : !params.mode || params.mode === "click" || params.mode === "double";
  const form = enter && node instanceof HTMLInputElement && INPUT_TEXT.has(node.type) ? node.form : null;
  const submitter = form ? defaultSubmitter(form) : undefined;
  const risk = !activates ? null : form && !submitter ? implicitFormRisk(form) : controlRisk(submitter ?? node);
  return {risk, submitter, activates};
}

function inspect(node: Element, params: Record<string,unknown>) {
  const {risk,submitter} = activation(node,params);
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
  const node = targetFor(params);
  const {id, risk} = inspect(node, params);
  // A playbook can name an element that only its script makes a button. Its name is all there is to go by.
  const named = risk || !activation(node, params).activates || isControl(node) ? risk : labelRisk(accessibleName(node) || node.textContent || "");
  return {targetId:id, risk:named, confirmClicks:pressLevel(params)};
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

/** Enter is asked about only when it pays: a search or a login box is submitted with it all the time. */
const pressLevel = (params: Record<string,unknown>) => params.key && params.confirmClicks === "all" ? "payment" : params.confirmClicks ?? "payment";

/** Asks once before a click or key press the user wants to confirm. Their answer comes back as
 * `userConfirmed` and counts only for this very element, unchanged, on this page. */
export function confirmFirst(params: Record<string,unknown>, node: Element) {
  const confirmed = params.userConfirmed as Record<string, unknown> | undefined;
  const {risk} = activation(node, params);
  if (confirmed?.kind !== "highRiskClick" && !asksBefore(pressLevel(params), risk)) return;
  const {id, submitter} = inspect(node, params);
  const facts = {kind:"highRiskClick", risk, name:risk ? accessibleName(submitter ?? node) : "", target:id, url:location.href,
    ...(params.key ? {key:keyOf(params).key} : params.mode === "double" ? {mode:"double"} : {})};
  if (confirmed) {
    if (!risk || (Object.keys(facts) as Array<keyof typeof facts>).some(key => confirmed[key] !== facts[key]))
      throw new ProtocolError("ELEMENT_NOT_INTERACTABLE","The confirmed target or page changed. Inspect it again.","never",{executed:false});
    targets.delete(node);
    return;
  }
  throw new ProtocolError("ELEMENT_NOT_INTERACTABLE",`High-risk ${risk} ${params.key ? "key press" : "click"} requires user confirmation before proceeding.`,"never",
    {highRisk:risk, executed:false, ...(params.mayConfirm === true ? {confirm:{...facts, ...(params.ref ? {ref:String(params.ref)} : {})}} : {})});
}

export function checkPress(params: Record<string,unknown>) {
  const node = targetFor(params);
  if (!checkReplayTarget(params, node)) confirmFirst(params, node);
}
