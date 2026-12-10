import type { AutomationInput, AutomationTrigger } from "../agents/types";

export type AutomationKind = "every" | "cron" | "at";
export type EveryUnit = "minute" | "hour";
/** The create form as typed. `at` is a `datetime-local` value ("2026-10-27T09:00"), a wall-clock time in `tz`. */
export type AutomationForm = { name: string; kind: AutomationKind; amount: string; unit: EveryUnit; cron: string; at: string; tz: string; sessionID: string; prompt: string };

export const AUTOMATION_STATUS: Readonly<Record<string, string>> = { active: "활성", paused: "일시 정지됨", done: "완료" };
export const AUTOMATION_OUTCOME: Readonly<Record<string, string>> = { fired: "실행됨", late: "늦게 실행됨", skipped: "건너뜀", disabled: "실행 안 함", failed: "실패", expired: "만료됨" };

/** The duration text the server reads ("1 minute", "5 minutes", "2 hours"). */
export const everyDuration = (amount: number, unit: EveryUnit) => `${amount} ${unit}${amount === 1 ? "" : "s"}`;

export function localTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; }
}

/** Checks the form; the panel sends only prompt automations to an existing session. Every is 1 minute or more (measured). */
export function automationInput(form: AutomationForm): { input: AutomationInput } | { error: string } {
  const name = form.name.trim(), prompt = form.prompt.trim(), tz = form.tz.trim();
  if (!name) return { error: "이름을 입력하세요." };
  let trigger: AutomationInput["trigger"];
  if (form.kind === "every") {
    const amount = /^\d+$/.test(form.amount.trim()) ? Number(form.amount.trim()) : NaN;
    if (!Number.isSafeInteger(amount) || amount < 1) return { error: "반복 간격은 1 이상의 정수로 입력하세요. 가장 짧은 간격은 1분입니다." };
    trigger = { type: "every", every: everyDuration(amount, form.unit) };
  } else if (form.kind === "cron") {
    const cron = form.cron.trim().split(/\s+/).filter(Boolean);
    if (cron.length < 5) return { error: "cron 식을 '분 시 일 월 요일' 다섯 칸으로 입력하세요." };
    trigger = { type: "cron", cron: cron.join(" "), ...(tz ? { tz } : {}) };
  } else {
    const at = form.at.trim();
    if (!at) return { error: "실행 시각을 입력하세요." };
    trigger = { type: "at", at, ...(tz ? { tz } : {}) };
  }
  if (!form.sessionID) return { error: "지시를 받을 세션을 선택하세요." };
  if (!prompt) return { error: "보낼 지시를 입력하세요." };
  return { input: { name, sessionID: form.sessionID, trigger, prompt } };
}

const UNITS: Readonly<Record<string, string>> = { second: "초", minute: "분", hour: "시간", day: "일" };
/** When it runs, in Korean. `tz` is the automation's own zone, used when the trigger names none. */
export function triggerText(trigger: AutomationTrigger | undefined, tz?: string): string {
  const zone = (value?: string) => value || tz ? ` · ${value || tz}` : "";
  if (trigger?.type === "every") {
    const match = /^(\d+)\s*(second|minute|hour|day)s?$/.exec(String(trigger.every).trim());
    return match ? `${match[1]}${UNITS[match[2]!]}마다` : `${trigger.every} 간격`;
  }
  if (trigger?.type === "cron") return `cron ${trigger.cron}${zone(trigger.tz)}`;
  if (trigger?.type === "at") return `한 번 · ${String(trigger.at).replace("T", " ")}${zone(trigger.tz)}`;
  if (trigger?.type === "event") return `이벤트 · ${trigger.server} ${trigger.event}`;
  return "알 수 없는 실행 시점";
}

/** The server's last output for a prompt automation is `Prompted <sessionID>`; say where the prompt went instead. */
export function outputText(text: string, sessions: ReadonlyArray<{ id?: string; title?: string }>): string {
  const id = /^Prompted (ses_[A-Za-z0-9_-]+)$/.exec(text.trim())?.[1];
  if (!id) return text;
  const title = sessions.find(session => session.id === id)?.title;
  return title ? `"${title}" 대화에 프롬프트를 보냄` : "대화에 프롬프트를 보냄";
}

export const clipOutput = (text: string, max = 280) => text.length > max ? `${text.slice(0, max)}…` : text;
export const automationTime = (at: number) => new Date(at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
