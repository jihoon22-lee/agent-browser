export type ActionVerified = Record<string, unknown> & {
  urlChanged?: boolean;
  domChanged?: boolean;
  submitted?: boolean;
  navigated?: boolean;
  noEffect?: boolean;
  dialogPending?: boolean;
  incomplete?: boolean;
  inputRecoveryRequired?: boolean;
  met?: string;
  conditions?: string[];
};
export type ActionResult = Record<string, unknown> & {
  executed?: boolean;
  verified?: ActionVerified;
  openedTabs?: unknown[];
  elapsedMs?: number;
  observedMs?: number;
  quietChanged?: boolean;
};

/** A click that saw no change, or a key press that submitted a form, may still be followed by a
 * script navigation. An action that opened a new tab already has its observed outcome. */
export function watchesLateNavigation(result: ActionResult | undefined): boolean {
  const verified = result?.verified;
  if (!verified || result?.openedTabs?.length || result?.quietChanged) return false;
  return (verified.urlChanged === false && verified.domChanged === false) || verified.submitted === true;
}
