// What the automation screens say. The Bridge keeps states, triggers and steps as codes and reports some
// failures in English for agents; everything a person reads about them is put into words here.
import type { AuditStep, BatchSummary, HandoffPause, Playbook, PlaybookStep, PlaybookVariable, ScheduleTrigger } from "../automation-types";
import { friendlyError, pageError } from "../error-text";

const HANGUL = /[가-힣]/;
const pad = (n: number) => String(n).padStart(2, "0");

export type Tone = "ok" | "bad" | "";
const OUTCOMES: Readonly<Record<string, readonly [string, Tone]>> = {
  "": ["아직 실행 안 함", ""],
  pending: ["대기", ""],
  ok: ["성공", "ok"],
  running: ["실행 중", ""],
  dispatched: ["지시 전달", "ok"],
  changed: ["변화 있음", "ok"],
  paused_handoff: ["확인 필요", "bad"],
  partial_failure: ["후속 작업 실패", "bad"],
  needs_self_heal: ["고쳐야 함", "bad"],
  execution_unknown: ["결과 확인 필요", "bad"],
  failed: ["실패", "bad"],
  skipped: ["건너뜀", ""],
  cancelled: ["그만둠", ""],
};
export function outcome(status = ""): { text: string; tone: Tone } {
  const [text, tone] = OUTCOMES[status] ?? ["상태를 알 수 없음", ""];
  return { text, tone };
}

const SOURCES: Readonly<Record<string, string>> = { schedule: "예약", watch: "페이지 감시", batch: "표로 실행", qa: "화면 점검", handoff: "이어서 실행" };
/** What started a run; nothing when the user or a chat did. */
export const sourceText = (source: string) => SOURCES[source] ?? "";

/** The Bridge puts what happened and the name it happened to into one title. */
export function newsText(title: string): { name: string; what?: string } {
  const [, what, name] = /^(페이지 변화 감지|놓친 예약 건너뜀|예약 [^:·]+|실행 결과 확인 필요)(?:: | · )(.+)$/s.exec(title) ?? [];
  return name ? { name, what } : { name: title };
}

const STOPS: Readonly<Record<HandoffPause["reason"], string>> = {
  login_redirect: "로그인 화면에서 멈췄습니다",
  captcha2fa: "본인 확인 화면에서 멈췄습니다",
  payment: "결제 단계 앞에서 멈췄습니다",
  unapproved_write: "실행 전에 확인이 필요합니다",
  repeated_failure: "화면을 확인해야 합니다",
};
/** Stops the button next to them explains well enough. */
const PLAIN_STOP = /^(?:로그인 화면 감지|로그인 필요|CAPTCHA 또는 2단계 인증 감지)$/;

/** A run that waits for the user: its playbook, why it stopped, what lets it go on, and more when that is not obvious. */
export function stopText(pause: HandoffPause): { name: string; why: string; go: string; detail?: string } {
  const [, name, title = ""] = /^'(.+)' — (.+)$/s.exec(pause.title) ?? [];
  // Only a playbook's pause can go on; anything else is a notice the user takes note of.
  if (!name) return { name: pause.title, why: "확인이 필요합니다", go: "확인했어요", detail: pause.detail };
  return {
    name,
    why: STOPS[pause.reason] ?? "확인이 필요합니다",
    go: pause.approveStep ? "허용하고 계속" : pause.reason === "login_redirect" ? "로그인했어요, 계속" : "확인했어요, 계속",
    detail: PLAIN_STOP.test(title) ? undefined : pause.detail,
  };
}

export const count = (n: number) => n.toLocaleString("ko-KR");
const BATCHES: Readonly<Record<string, readonly [string, Tone]>> = {
  idle: ["시작 전", ""], running: ["실행 중", ""], paused: ["멈춤", ""], completed: ["마침", "ok"], cancelled: ["그만둠", ""],
};
/** Where a table job is: its state first, then the numbers that matter. */
export function batchFacts(batch: BatchSummary): { state: string; tone: Tone; facts: string[] } {
  const [state, tone] = BATCHES[batch.status] ?? ["상태를 알 수 없음", ""], waiting = (batch.paused || 0) + (batch.needsReview || 0);
  return { state, tone: batch.failed || waiting ? "bad" : tone, facts: [
    `${count(batch.total)}행 중 ${count(batch.succeeded + batch.failed)}행 처리`,
    ...(batch.failed ? [`실패 ${count(batch.failed)}행`] : []),
    ...(waiting ? [`확인 필요 ${count(waiting)}행`] : []),
  ] };
}

/** A time by the day it falls on: 오늘 07:51, 내일 09:00, 1월 5일 09:00. */
export function when(ms: number, now = Date.now()): string {
  const at = new Date(ms), midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(at) - midnight(new Date(now))) / 864e5);
  const near = ["어제", "오늘", "내일"][days + 1];
  const day = near ?? `${Math.abs(days) > 300 ? `${at.getFullYear()}년 ` : ""}${at.getMonth() + 1}월 ${at.getDate()}일`;
  return `${day} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

export function took(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  if (hours) return `${hours}시간${minutes % 60 ? ` ${minutes % 60}분` : ""}`;
  return minutes ? `${minutes}분${seconds % 60 ? ` ${seconds % 60}초` : ""}` : `${seconds}초`;
}

// --- Schedules -------------------------------------------------------------------------------

export type PlanKind = "daily" | "weekdays" | "weekly" | "monthly" | "every" | "once" | "cron";
/** A trigger as the form shows it. Every choice keeps its own value while the user compares them. */
export type Plan = { kind: PlanKind; time: string; days: number[]; date: number; minutes: number; at: string; expr: string };
export const DAYS = ["일", "월", "화", "수", "목", "금", "토"];

const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function planOf(trigger?: ScheduleTrigger): Plan {
  const plan: Plan = { kind: "weekdays", time: "09:00", days: [1], date: 1, minutes: 60, at: "", expr: "0 9 * * 1-5" };
  if (!trigger) return plan;
  if (trigger.type === "every") return { ...plan, kind: "every", minutes: trigger.minutes };
  if (trigger.type === "at") return { ...plan, kind: "once", at: localInput(new Date(trigger.atMs)) };
  const expr = trigger.expr.trim().replace(/\s+/g, " "), custom: Plan = { ...plan, kind: "cron", expr };
  const [, minute, hour, date, week] = /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) \* (\*|1-5|[0-7](?:,[0-7])*)$/.exec(expr) ?? [];
  if (minute === undefined || Number(minute) > 59 || Number(hour) > 23) return custom;
  const timed = { ...custom, time: `${pad(Number(hour))}:${pad(Number(minute))}` };
  if (date !== "*") return week === "*" ? { ...timed, kind: "monthly", date: Number(date) } : custom;
  if (week === "*") return { ...timed, kind: "daily" };
  const days = week === "1-5" ? [1, 2, 3, 4, 5] : [...new Set(week!.split(",").map(day => Number(day) % 7))].sort();
  return days.join() === "1,2,3,4,5" ? { ...timed, kind: "weekdays" } : { ...timed, kind: "weekly", days };
}

export function triggerOf(plan: Plan): ScheduleTrigger {
  if (plan.kind === "every") return { type: "every", minutes: plan.minutes };
  if (plan.kind === "once") return { type: "at", atMs: Date.parse(plan.at) || 0 };
  const [hour, minute] = plan.time.split(":").map(Number), start = `${minute || 0} ${hour || 0}`;
  const expr = plan.kind === "daily" ? `${start} * * *`
    : plan.kind === "weekdays" ? `${start} * * 1-5`
    : plan.kind === "weekly" ? `${start} * * ${[...plan.days].sort().join(",")}`
    : plan.kind === "monthly" ? `${start} ${plan.date} * *` : plan.expr.trim();
  return { type: "cron", expr, tzOffsetMinutes: -new Date().getTimezoneOffset() };
}

export function every(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "하루마다" : `${minutes / 1440}일마다`;
  return minutes % 60 === 0 ? `${minutes / 60}시간마다` : `${minutes}분마다`;
}

export function triggerText(trigger: ScheduleTrigger, now = Date.now()): string {
  const plan = planOf(trigger);
  switch (plan.kind) {
    case "daily": return `매일 ${plan.time}`;
    case "weekdays": return `평일 ${plan.time}`;
    case "weekly": return `매주 ${plan.days.map(day => DAYS[day]).join("·")} ${plan.time}`;
    case "monthly": return `매월 ${plan.date}일 ${plan.time}`;
    case "every": return every(plan.minutes);
    case "once": return `${when((trigger as { atMs: number }).atMs, now)} 한 번`;
    default: return `직접 정한 일정 (${plan.expr})`;
  }
}

// --- Page watches ----------------------------------------------------------------------------

export const COMPARE: ReadonlyArray<readonly [string, string]> = [[">=", " 이상이면"], [">", "보다 크면"], ["<=", " 이하이면"], ["<", "보다 작으면"], ["!=", "이 아니면"]];

export function conditionText(condition: Record<string, unknown>): string {
  switch (condition.kind) {
    case "keyword_added": return `‘${condition.keyword}’ 문구가 나타나면`;
    case "keyword_removed": return `‘${condition.keyword}’ 문구가 사라지면`;
    case "table_row_added": return "표에 새 행이 생기면";
    case "number_threshold": return `‘${condition.label}’ 숫자가 ${condition.threshold}${COMPARE.find(([sign]) => sign === condition.operator)?.[1] ?? ""}`;
    default: return "내용이 바뀌면";
  }
}

// --- Playbook steps --------------------------------------------------------------------------

const shortUrl = (url: string) => url.replace(/^https?:\/\//i, "").replace(/[?#].*$/, "").replace(/\/$/, "").slice(0, 60);
const SCROLL: Readonly<Record<string, string>> = { up: "위로", down: "아래로", left: "왼쪽으로", right: "오른쪽으로", top: "맨 위로", bottom: "맨 아래로" };

/** One step as an instruction to a person. A value the user gives at run time appears by its label. */
export function stepText(step: PlaybookStep, variables: PlaybookVariable[] = []): string {
  const words = (text?: string) => (text ?? "").replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, name: string) => `[${variables.find(v => v.name === name)?.label || name}]`);
  const target = `‘${words(step.find) || "항목"}’`, wait = step.waitFor ?? {};
  switch (step.tool.replace(/^browser_/, "")) {
    case "navigate": return `${shortUrl(words(step.url)) || "페이지"} 열기`;
    case "click":
      return step.mode === "hover" ? `${target}에 마우스 올리기` : step.mode === "double" ? `${target} 두 번 누르기`
        : step.mode === "right" ? `${target} 오른쪽 버튼으로 누르기` : `${target} 누르기`;
    case "fill": {
      const text = words(step.text);
      return !text ? `${target} 비우기` : text === `[${words(step.find)}]` ? `${target} 입력하기` : `${target}에 ‘${text}’ 입력하기`;
    }
    case "select": return step.option ? `${target}에서 ‘${words(step.option)}’ 고르기` : `${target} ${step.checked === false ? "끄기" : "켜기"}`;
    case "press": return `${step.key || "Enter"} 키 누르기`;
    case "scroll": return `${SCROLL[step.direction ?? ""] ?? "화면을"} 스크롤하기`;
    case "wait": {
      const text = words(step.text) || String(wait.text ?? wait.newText ?? ""), element = String(wait.element ?? "");
      return text ? `‘${text}’ 문구가 나올 때까지 기다리기` : element ? `‘${element}’ 항목이 나올 때까지 기다리기` : "화면이 준비될 때까지 기다리기";
    }
    case "extract": return step.kind === "table" ? "표 읽기" : step.kind === "selection" ? "선택한 부분 읽기" : "본문 읽기";
    case "snapshot": return "화면 확인하기";
    default: return `${step.find ? `${target} ` : ""}다루기`;
  }
}

/** One step of a record. The Bridge keeps the step as it ran, with passwords blacked out; `target` is all some steps have. */
export function recordText({ tool, target, paramsRedacted, url }: AuditStep): string {
  if (tool === "tabs.new") return `${shortUrl(target || url || "")} 열기`;
  if (tool === "hitl.check") return /^'.+' — (.+)$/s.exec(target)?.[1] ?? target;
  if (tool === "login") return target;
  const ran = JSON.parse(JSON.stringify(paramsRedacted ?? {}).replaceAll("[REDACTED]", "●●●●")) as Partial<PlaybookStep>;
  return stepText({ id: "", highRisk: false, find: target, url: target, text: tool === "fill" ? target : undefined, ...ran, tool });
}

/** Asks the agent to change a playbook by showing the new way, which can then go into it. The user adds what should change before sending it. */
export const fixRequest = (playbook: Playbook) => [
  `‘${playbook.name}’ 플레이북(${playbook.id})을 고치려고 합니다. 지금 단계는 이렇습니다.`,
  ...playbook.steps.map((step, i) => `${i + 1}. ${stepText(step, playbook.variables)}`),
  "",
  ...(playbook.startUrl ? [`시작 페이지: ${playbook.startUrl}`] : []),
  "브라우저에서 처음부터 고친 대로 한 번 해 주세요. 해 보인 순서를 플레이북에 반영하겠습니다.",
  "",
  "이렇게 고쳐 주세요: ",
].join("\n");

/** A playbook that came as prose has no steps to replay; an agent reads it and does the work. */
export const proseRequest = (playbook: Playbook) => `‘${playbook.name}’ 작업을 해 주세요.\n\n${playbook.markdown}`;

// --- Failures --------------------------------------------------------------------------------

// Written in English for agents and logs, which read them as they are. The first match wins.
const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Missing required playbook variable: (.+)$/, "‘$1’ 값을 입력하세요."],
  [/^Unresolved variable\(s\) in step '.*?': (.+)$/, "‘$1’ 값이 없어 실행하지 못했습니다. 플레이북의 입력값을 확인하세요."],
  [/^Playbook not found|^Missing playbook/, "플레이북을 찾지 못했습니다. 삭제됐는지 확인하세요."],
  [/^No previous playbook revision|revision not found|^Backup revision/, "되돌릴 이전 버전이 없습니다."],
  [/^Failed to open background tab/, "실행할 탭을 열지 못했습니다. 잠시 후 다시 하세요."],
  [/^Failed to attach to target tab/, "작업할 탭에 연결하지 못했습니다. 탭이 열려 있는지 확인하세요."],
  [/^Another Chrome profile is currently selected/, "지금은 다른 Chrome에서 자동화를 실행하고 있습니다. 브라우저 탭에서 이 브라우저를 선택하세요."],
  [/^Schedule not found/, "예약을 찾지 못했습니다. 삭제됐는지 확인하세요."],
  [/^Watch not found/, "페이지 감시를 찾지 못했습니다. 삭제됐는지 확인하세요."],
  [/^playbook name is required|^schedule name is required|^watch name is required|^batch name is required|note title is required/, "이름을 입력하세요."],
  [/^schedule requires either/, "실행할 플레이북을 고르거나 지시를 적으세요."],
  [/^watch url must start/, "감시할 페이지의 주소를 http:// 또는 https://로 시작하게 적으세요."],
  [/^origin must be a valid/, "사이트 주소를 http:// 또는 https://로 시작하게 적으세요."],
  [/^urlPattern must share/, "메모를 쓸 페이지 주소가 같은 사이트여야 합니다."],
  [/note body is required/, "메모 내용을 적으세요."],
  [/^intervalMinutes must be/, "확인 간격은 1분에서 1,440분(하루) 사이로 정하세요."],
  [/^every\.minutes must be/, "간격은 1분에서 43,200분(30일) 사이로 정하세요."],
  [/^cron expression must have 5/, "일정은 분·시·일·월·요일의 다섯 칸으로 적으세요."],
  [/never occurs/, "달력에 없는 날짜입니다. 날짜와 달을 확인하세요."],
  [/cron/, "일정을 읽지 못했습니다. 분·시·일·월·요일 순서와 숫자 범위를 확인하세요."],
  [/^Store item limit reached \((\d+)\)/, "$1개까지 저장할 수 있습니다. 쓰지 않는 항목을 지운 뒤 다시 저장하세요."],
  [/^Batch job not found/, "표 작업을 찾지 못했습니다. 삭제됐는지 확인하세요."],
  [/^A row of this batch is already running/, "이 표 작업은 이미 실행 중입니다."],
  [/batch progress|^Batch row indices/, "표 작업의 진행 기록이 손상되어 이어갈 수 없습니다. 새로 만드세요."],
  [/^Configure a harness profile working directory/, "파일을 읽을 작업 폴더가 없습니다. 설정의 연결에서 작업 폴더를 정하거나 파일을 직접 고르세요."],
  [/^Path must stay strictly inside/, "설정의 연결에 등록한 작업 폴더 안의 파일만 경로로 읽을 수 있습니다. 다른 파일은 직접 고르세요."],
  [/^Credential directories|^Bridge internal configuration/, "인증 정보나 설정이 든 폴더의 파일은 읽지 않습니다."],
  [/paths are not allowed|device names are not allowed|^NUL byte|^Symbolic links/, "읽을 수 없는 형식의 경로입니다. 파일을 직접 고르세요."],
  [/^Selected path is not a regular file/, "경로에 파일이 없습니다. 폴더가 아니라 파일의 경로인지 확인하세요."],
  [/must be valid UTF-8/, "글자 형식을 읽지 못했습니다. 파일을 UTF-8로 저장하세요."],
  [/exceeds 5,000 rows/, "5,000행까지 읽을 수 있습니다. 파일을 나눠 주세요."],
  [/exceeds (\d+) MiB/, "파일이 너무 큽니다. $1MB까지 읽을 수 있습니다."],
  [/^Unclosed quoted field/, "표에서 닫히지 않은 따옴표를 찾았습니다. 파일을 확인하세요."],
  [/^Invalid JSON batch/, "JSON 파일을 읽지 못했습니다. 객체의 목록인지 확인하세요."],
  [/^Sheet not found: (.+)$/, "‘$1’ 시트가 없습니다."],
  [/^Cannot read sheet '(.*?)'/, "‘$1’ 시트를 읽지 못했습니다."],
  [/[Ss]preadsheet/, "엑셀 파일을 읽지 못했습니다. 다른 이름으로 다시 저장하거나 CSV로 바꿔 보세요."],
  [/^Unsupported (batch file )?format/, "CSV, TSV, JSON, XLSX 파일만 읽을 수 있습니다."],
  [/^Site notes must be explicitly approved/, "직접 확인한 메모만 저장할 수 있습니다."],
];

/** A run's summary begins in Korean and may end with what the browser reported. */
const RUN = /^(\d+단계(?:에서 실패했습니다| 실행 결과를 직접 확인하세요)\.) (.+)$/s;

/** A failure for the person, with the original kept for whoever has to look into it. */
export function explain(message: string): { text: string; original?: string } {
  const [, start, rest] = RUN.exec(message) ?? [];
  if (start) { const why = explain(rest!); return { ...why, text: `${start} ${why.text}` }; }
  for (const [pattern, text] of RULES) {
    const found = pattern.exec(message);
    if (found) return { text: text.replace("$1", () => found[1] ?? ""), original: message };
  }
  const known = friendlyError(message);
  if (known.original) return known;
  const page = pageError(message);
  if (HANGUL.test(page)) return page === message ? { text: page } : { text: page, original: message };
  return { text: "처리하지 못했습니다.", original: message };
}
export const runText = (summary = "") => summary && explain(summary).text;
