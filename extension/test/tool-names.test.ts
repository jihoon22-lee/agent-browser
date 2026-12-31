import { readFileSync } from "node:fs";
import { join } from "node:path";
import { nestedToolCalls, outcomeLabel, recordText, toolLabel } from "../src/sidepanel/tool-names";

it("names every browser tool in Korean whatever MCP server prefix OpenCode adds", () => {
  const contract = JSON.parse(readFileSync(join(__dirname, "..", "..", "protocol", "fixtures", "tools-list.json"), "utf8"));
  const tools: Array<{ name: string }> = contract.tools ?? contract.result?.tools ?? contract;
  expect(tools.length).toBeGreaterThan(10);
  for (const { name } of tools) {
    expect(toolLabel(name), name).toMatch(/[가-힣]/);
    expect(toolLabel(`browser_${name}`)).toBe(toolLabel(name));
    expect(toolLabel(`agent-browser_${name}`)).toBe(toolLabel(name));
  }
});

it("keeps unknown tools unnamed so the raw name stays visible", () => {
  expect(toolLabel("custom_lookup")).toBeUndefined();
  expect(toolLabel(undefined)).toBeUndefined();
  expect(toolLabel("bash")).toBe("셸 명령");
});

it("reports timeline outcomes in Korean", () => {
  expect(outcomeLabel("ok")).toBe("성공");
  expect(outcomeLabel("ELEMENT_NOT_FOUND")).toBe("실패 · 대상 없음");
});

it("names Code Mode's execute and the nested calls it reports by their namespaced name", () => {
  expect(toolLabel("execute")).toBe("코드 실행");
  expect(toolLabel("agentbrowser.browser_click")).toBe("클릭");
  expect(toolLabel("agentbrowser_browser_fill")).toBe("텍스트 입력");
  expect(toolLabel("browser.browser_tabs")).toBe("탭 관리");
});

it("reads the nested calls of an execute part from either metadata depth", () => {
  const calls = [{ tool: "agentbrowser.browser_tabs", status: "completed", input: { action: "attach" } }];
  expect(nestedToolCalls({ metadata: { toolCalls: calls, truncated: false } })).toEqual(calls);
  expect(nestedToolCalls({ metadata: { metadata: { toolCalls: calls } } })).toEqual(calls);
  expect(nestedToolCalls({ metadata: { toolCalls: [null, { status: "running" }, ...calls] } })).toEqual(calls);
  expect(nestedToolCalls({})).toEqual([]);
  expect(nestedToolCalls(undefined)).toEqual([]);
});

// The lines are what `summarize` in bridge/src/server/router/validate.rs writes.
it.each([
  ["browser_tabs", "browser_tabs action=attach tabId=1534182071", "탭에서 작업 시작", ""],
  ["browser_navigate", "browser_navigate action=goto url=https://intra.test/notice", "페이지 이동", "https://intra.test/notice"],
  ["browser_navigate", "browser_navigate action=back", "뒤로", ""],
  ["browser_click", "browser_click mode=double ref=s1f0e12", "두 번 클릭", ""],
  ["browser_click", "browser_click find(4 chars)", "클릭", ""],
  ["browser_extract", "browser_extract kind=table ref=s1f0e3", "내용 추출", "표"],
  ["browser_press", "browser_press key=a modifiers=Control", "키 입력", "Control+a"],
  ["browser_scroll", "browser_scroll direction=down", "스크롤", "아래로"],
  ["browser_batch", "browser_batch steps=3 (fill,click,wait)", "여러 단계 실행", "3단계 · 텍스트 입력, 클릭, 조건 대기"],
  ["browser_upload", "browser_upload ref=s1f0e3 file=보고서.xlsx", "파일 올리기", "보고서.xlsx"],
  ["browser_tabs", "다른 형식의 기록", "탭 관리", "다른 형식의 기록"],
])("reads a %s record as the person would say it", (tool, line, title, detail) => {
  expect(recordText(tool, line)).toEqual({ title, detail });
});
