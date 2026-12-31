/** 누르기 전에 물어보는 범위. 정하지 않으면 결제·송금·주문 확정만 한 번 묻는다. */
export type ConfirmClicks = "none" | "payment" | "all";
export const CONFIRM_CLICKS_KEYS = ["confirmClicks", "confirmHighRisk"];

/** `confirmHighRisk` was the switch for submits and deletes up to 0.14. */
export function confirmClicksOf(stored: Record<string, unknown>): ConfirmClicks {
  const chosen = stored.confirmClicks;
  if (chosen === "none" || chosen === "payment" || chosen === "all") return chosen;
  return stored.confirmHighRisk === true ? "all" : "payment";
}

export const asksBefore = (level: unknown, risk: string | null): boolean =>
  !!risk && level !== "none" && (level === "all" || risk === "payment");
