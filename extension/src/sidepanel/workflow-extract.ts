import type { TurnPartItem } from "./activity-grouping";
import { nestedToolCalls, toolLabel } from "./tool-names";
import type { Data } from "./workbench-state";

export type WorkflowDraft = {
  name: string;
  description: string;
  content: string;
  expected?: string;
  stepCount: number;
};

function stripUrlQuery(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
  } catch { /* ignore */ }
  return raw.slice(0, 120);
}

function placeholderFor(target: string | undefined, index: number): string {
  const cleaned = (target ?? "")
    .replace(/[^\p{L}\p{N}_]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
  return cleaned ? `{{${cleaned}}}` : `{{입력값_${index}}}`;
}

function normalizeBrowserTool(tool: string): string {
  const idx = tool.lastIndexOf("browser_");
  return idx >= 0 ? tool.slice(idx) : tool;
}

function describeStep(
  tool: string,
  input: Data,
  fillIndex: { current: number },
  expectations: string[],
): string | null {
  const name = normalizeBrowserTool(tool);
  const target = typeof input.find === "string" && input.find.trim()
    ? input.find.trim().slice(0, 80)
    : typeof input.ref === "string" && input.ref.trim()
      ? `요소(${input.ref.trim()})`
      : undefined;

  const waitFor = input.waitFor && typeof input.waitFor === "object" ? input.waitFor as Data : undefined;
  if (waitFor) {
    for (const key of ["text", "newText", "element", "urlIncludes"] as const) {
      if (typeof waitFor[key] === "string" && waitFor[key].trim()) {
        expectations.push(waitFor[key].trim().slice(0, 120));
      }
    }
  }

  switch (name) {
    case "browser_navigate": {
      const url = typeof input.url === "string" ? stripUrlQuery(input.url) : "";
      if (url) return `페이지 이동: ${url}`;
      const action = typeof input.action === "string" ? input.action : "이동";
      return `페이지 탐색(${action})`;
    }
    case "browser_tabs": {
      const action = typeof input.action === "string" ? input.action : "관리";
      const url = typeof input.url === "string" ? ` (${stripUrlQuery(input.url)})` : "";
      return `탭 ${action}${url}`;
    }
    case "browser_snapshot": {
      const q = typeof input.query === "string" && input.query.trim() ? ` (검색어: "${input.query.trim().slice(0, 60)}")` : "";
      return `현재 페이지 상태 확인${q}`;
    }
    case "browser_fill":
    case "fill":
    case "type": {
      fillIndex.current++;
      const ph = placeholderFor(typeof input.find === "string" ? input.find : undefined, fillIndex.current);
      return `${target ? `'${target}' 칸에 ` : ""}값 ${ph} 입력`;
    }
    case "browser_click":
    case "click": {
      const waitNote = expectations.length ? ` 후 "${expectations.at(-1)}" 확인` : "";
      return `${target ? `'${target}' ` : ""}클릭${waitNote}`;
    }
    case "browser_select":
    case "select": {
      const opt = typeof input.option === "string" ? input.option.slice(0, 80)
        : typeof input.checked === "boolean" ? (input.checked ? "체크" : "해제")
          : "선택";
      return `${target ? `'${target}'에서 ` : ""}'${opt}' 선택`;
    }
    case "browser_press":
    case "press": {
      const key = typeof input.key === "string" ? input.key.slice(0, 30) : "키";
      return `${target ? `'${target}'에서 ` : ""}${key} 키 입력`;
    }
    case "browser_wait":
    case "wait": {
      const cond = typeof input.text === "string" ? input.text.slice(0, 80)
        : typeof input.element === "string" ? input.element.slice(0, 80)
          : typeof input.urlIncludes === "string" ? stripUrlQuery(input.urlIncludes)
            : "상태 변화";
      if (cond && cond !== "상태 변화") expectations.push(cond);
      return `'${cond}' 대기`;
    }
    case "browser_extract":
    case "extract": {
      const kind = typeof input.kind === "string" ? input.kind : "내용";
      return `페이지 ${kind} 추출 및 정리`;
    }
    case "browser_scroll":
    case "scroll":
      return `화면 스크롤(${typeof input.direction === "string" ? input.direction : "down"})`;
    case "browser_screenshot":
      return "작업 화면 캡처";
    default: {
      const label = toolLabel(name);
      return label ? `${label}${target ? ` (${target})` : ""}` : null;
    }
  }
}

/**
 * Deterministically converts a completed activity group's verified browser tool sequence
 * into a reusable parameterized playbook draft (stripping URL query strings and literal
 * typed inputs into `{{placeholder}}` variables).
 */
export function extractWorkflowDraft(items: TurnPartItem[], userPrompt?: string): WorkflowDraft {
  const steps: string[] = [];
  const expectations: string[] = [];
  const fillIndex = { current: 0 };

  for (const item of items) {
    if (item.part.type !== "tool") continue;
    const state = item.part.state ?? {};
    if (state.status === "error") continue;
    const input = state.input && typeof state.input === "object" ? (state.input as Data) : {};
    const tool = String(item.part.tool ?? "");

    if (normalizeBrowserTool(tool) === "browser_batch" && Array.isArray(input.steps)) {
      for (const sub of input.steps as Data[]) {
        if (!sub || typeof sub !== "object") continue;
        const subTool = typeof sub.tool === "string" ? sub.tool : "";
        const subArgs = sub.arguments && typeof sub.arguments === "object"
          ? { ...(sub.arguments as Data), ...sub }
          : sub;
        const line = describeStep(subTool, subArgs, fillIndex, expectations);
        if (line) steps.push(line);
      }
      continue;
    }

    const nested = nestedToolCalls(state);
    if (nested.length > 0) {
      for (const call of nested) {
        if (call.status === "error") continue;
        const line = describeStep(call.tool, (call.input && typeof call.input === "object" ? call.input : {}) as Data, fillIndex, expectations);
        if (line) steps.push(line);
      }
      continue;
    }

    const line = describeStep(tool, input, fillIndex, expectations);
    if (line) steps.push(line);
  }

  const headerLines: string[] = [];
  if (userPrompt?.trim()) {
    headerLines.push(`목표: ${userPrompt.trim().slice(0, 240)}`);
    headerLines.push("");
  }
  headerLines.push("단계:");
  if (steps.length > 0) {
    steps.forEach((step, idx) => headerLines.push(`${idx + 1}. ${step}`));
  } else {
    headerLines.push("1. 현재 페이지 상태를 확인하고 요청한 작업을 수행합니다.");
  }
  headerLines.push("");
  headerLines.push("주의: 자리표시자(`{{...}}`) 값은 실행 시 사용자 입력에 맞게 채우고, 제출·삭제 전 결과를 확인하세요.");

  const expected = expectations.at(-1);
  return {
    name: "browser-workflow",
    description: userPrompt?.trim().slice(0, 120) || `브라우저 ${steps.length}단계 자동화 흐름`,
    content: headerLines.join("\n"),
    ...(expected ? { expected } : {}),
    stepCount: steps.length,
  };
}

/** Optional LLM polish prompt when the user clicks "AI로 다듬기" inside SaveAsPanel. */
export function buildAiRefinePrompt(draft: WorkflowDraft): string {
  return [
    "아래는 방금 완료된 브라우저 작업에서 추출한 재사용 스킬/커맨드 초안입니다.",
    "민감한 값은 절대 넣지 말고, 입력 매개변수(`{{...}}`)와 실패 시 확인 규칙을 깔끔하게 다듬어 Markdown 코드 블록으로 정리해줘.",
    "",
    "```markdown",
    draft.content,
    "```",
  ].join("\n");
}
