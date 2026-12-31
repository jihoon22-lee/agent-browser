// Korean names for tool cards and the browser timeline. The raw tool name stays with a card's input.
import { errorName } from "./error-text.ts";

const BROWSER_TOOLS: Record<string, string> = {
  browser_tabs: "탭 관리", browser_bookmarks: "북마크 읽기", browser_snapshot: "페이지 읽기", browser_navigate: "페이지 이동",
  browser_batch: "여러 단계 실행", browser_click: "클릭", browser_fill: "텍스트 입력", browser_select: "항목 선택", browser_press: "키 입력",
  browser_scroll: "스크롤", browser_wait: "조건 대기", browser_extract: "내용 추출", browser_screenshot: "화면 캡처",
  browser_pointer: "화면 좌표 조작", browser_dialog: "대화상자 응답", browser_downloads: "다운로드 확인", browser_upload: "파일 올리기",
  browser_webmcp: "페이지 WebMCP 도구",
};
const OPENCODE_TOOLS: Record<string, string> = {
  bash: "셸 명령", read: "파일 읽기", edit: "파일 수정", write: "파일 쓰기", grep: "내용 검색", glob: "파일 찾기",
  list: "폴더 목록", webfetch: "웹 가져오기", todowrite: "할 일 갱신", todoread: "할 일 읽기", task: "하위 작업",
  execute: "코드 실행",
};

/**
 * OpenCode prefixes MCP tools with the server name (`browser_browser_click`), so browser tools match by suffix.
 * Calls made inside Code Mode's `execute` are reported as `<server>.<tool>` (`agentbrowser.browser_click`).
 */
export function toolLabel(tool: string | undefined): string | undefined {
  if (!tool) return undefined;
  return OPENCODE_TOOLS[tool] ?? BROWSER_TOOLS[browserTool(tool) ?? ""];
}
/** The browser tool behind a name a harness has added its own prefix to. */
export const browserTool = (tool: string) => Object.keys(BROWSER_TOOLS).find(name => tool === name || tool.endsWith(`_${name}`) || tool.endsWith(`.${name}`));

export type NestedToolCall = { tool: string; status?: string; input?: unknown };
/**
 * The tool calls an `execute` script made, as OpenCode reports them in the part's metadata:
 * `state.metadata.toolCalls` in the v2 API, one level deeper in `opencode run --format json`.
 * Only the name, status and input are reported; results stay inside the script.
 */
export function nestedToolCalls(state: { metadata?: unknown } | undefined): NestedToolCall[] {
  const metadata = state?.metadata as { toolCalls?: unknown; metadata?: { toolCalls?: unknown } } | undefined;
  const calls = metadata?.toolCalls ?? metadata?.metadata?.toolCalls;
  return Array.isArray(calls) ? calls.filter((call): call is NestedToolCall => !!call && typeof call === "object" && typeof call.tool === "string") : [];
}

/** One argument shown beside a tool or batch step. A `find` target is an element's visible name, so it reads as a quoted name where a ref would show. */
export function targetText(key: string, value: string, max: number): string {
  const text = value.trim().replace(/\s+/g, " ");
  return key === "find" ? `"${text.slice(0, max - 2)}"` : text.slice(0, max);
}

const HINT_KEYS = ["url", "ref", "find", "text", "query", "action", "selector", "command", "filePath", "path", "pattern", "description"];
/** What one call does and what it touches. An `action` or `mode` that the title already says is not repeated beside it. */
export function callText(tool: string | undefined, input: unknown, max = 80): { title: string; hint: string } {
  const given = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const said = tool && RECORD[`${browserTool(tool)}.${given.action ?? given.mode}`];
  const key = HINT_KEYS.find(key => !(said && key === "action") && typeof given[key] === "string" && (given[key] as string).trim());
  return { title: said || toolLabel(tool) || tool || "도구", hint: key ? targetText(key, given[key] as string, max) : "" };
}

/** Timeline outcomes are "ok" or a protocol error code. */
export const outcomeLabel = (outcome: string) => outcome === "ok" ? "성공" : `실패 · ${errorName(outcome)}`;

// A record line is what the Bridge logs: the tool, then `key=value` for what matters and only the length of typed or page text.
const RECORD: Record<string, string> = {
  "browser_tabs.list": "탭 목록 확인", "browser_tabs.windows": "창 목록 확인", "browser_tabs.attach": "탭에서 작업 시작", "browser_tabs.new": "새 탭 열기",
  "browser_tabs.switch": "탭 바꾸기", "browser_tabs.close": "탭 닫기", "browser_tabs.release": "작업 마침",
  "browser_navigate.goto": "페이지 이동", "browser_navigate.back": "뒤로", "browser_navigate.forward": "앞으로", "browser_navigate.reload": "새로고침",
  "browser_click.double": "두 번 클릭", "browser_click.right": "오른쪽 클릭", "browser_click.hover": "마우스 올리기", "browser_click.drag": "끌어서 놓기",
  "browser_downloads.savePdf": "PDF로 저장", "browser_bookmarks.search": "북마크 찾기",
};
const EXTRACTED: Record<string, string> = { text: "본문", selection: "선택 영역", table: "표", console: "콘솔 기록", network: "네트워크 요청", accessibility: "접근성 구조" };
const DIRECTION: Record<string, string> = { up: "위로", down: "아래로", left: "왼쪽으로", right: "오른쪽으로", top: "맨 위로", bottom: "맨 아래로" };

/** One line of the action record in the user's words. Text in another form is shown as it came. */
export function recordText(tool: string, summary: string): { title: string; detail: string } {
  const name = toolLabel(tool) ?? tool;
  if (!summary.startsWith(tool)) return { title: name, detail: summary };
  const value = (key: string) => new RegExp(`(?:^| )${key}=(\\S+)`).exec(summary)?.[1];
  const steps = /steps=(\d+) \(([^)]*)\)/.exec(summary), kind = value("kind"), direction = value("direction"), keys = value("key");
  const modifiers = value("modifiers");
  const parts = [
    value("url") ?? value("urlIncludes"),
    steps && `${steps[1]}단계 · ${steps[2]!.split(",").map(step => toolLabel(`browser_${step}`) ?? step).join(", ")}`,
    tool.endsWith("browser_extract") && kind && (EXTRACTED[kind] ?? kind),
    direction && (DIRECTION[direction] ?? direction),
    keys && (modifiers ? `${modifiers}+${keys}` : keys),
    value("file"),
  ];
  return { title: RECORD[`${tool}.${value("action") ?? value("mode")}`] ?? name, detail: parts.filter(Boolean).join(" · ") };
}
