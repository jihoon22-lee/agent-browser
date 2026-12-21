import { searchSessionMessages } from "../src/sidepanel/SessionSearchBar";
import { buildA2uiHtmlReport, buildSessionHtmlReport } from "../src/sidepanel/report-export";
import { AGENT_BROWSER_CATALOG_ID } from "../src/sidepanel/a2ui/action";
import type { UiMessage } from "../src/sidepanel/workbench-state";

describe("In-session search across messages and collapsed activity groups", () => {
  it("finds matches inside text and collapsed tool outputs and returns group IDs to auto-expand", () => {
    const messages: UiMessage[] = [
      { info: { id: "u1", role: "user" }, parts: [{ id: "p1", type: "text", text: "가격을 찾아줘" }] },
      {
        info: { id: "a1", role: "assistant" },
        parts: [
          { id: "t1", type: "tool", tool: "browser_snapshot", state: { status: "completed", input: {}, output: "특별가 49,000원" } },
          { id: "t2", type: "tool", tool: "browser_click", state: { status: "completed", input: { find: "확인" }, output: "ok" } },
          { id: "txt", type: "text", text: "최저가는 49,000원입니다." },
        ],
      },
    ];

    const result = searchSessionMessages(messages, "49,000원");
    expect(result.matches).toHaveLength(2);
    expect(result.groupIdsToOpen.size).toBe(1);
    expect(result.matches[0]!.messageId).toBe("a1");
  });
});

describe("Safe static HTML report export", () => {
  it("renders tables and inline SVG charts while escaping XSS payloads and emitting zero scripts", () => {
    const payload = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "rep1",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["s1", "c1", "t1", "cal1"] },
          { id: "s1", component: "StatCard", label: "위험<script>alert(1)</script>", value: "100건" },
          { id: "c1", component: "Chart", title: "비교", type: "bar", labels: ["A", "B"], series: [{ name: "점수", values: [40, 80] }] },
          { id: "t1", component: "DataTable", title: "표", columns: ["이름", "값"], rows: [["<img src=x onerror=alert(1)>", "OK"]] },
          { id: "cal1", component: "Callout", title: "메모", text: "정상 완료", tone: "success" },
        ],
      },
    });

    const html = buildA2uiHtmlReport("테스트 리포트", payload);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<svg");
    expect(html).toContain("<table");
    expect(html).toContain("100건");
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<img\b/i);
    const parsedDoc = new DOMParser().parseFromString(html, "text/html");
    expect(parsedDoc.querySelectorAll("script, img")).toHaveLength(0);
    for (const el of parsedDoc.querySelectorAll("*")) {
      expect([...el.attributes].some(attr => attr.name.toLowerCase().startsWith("on"))).toBe(false);
    }
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("exports a full session report including assistant replies and embedded A2UI tables", () => {
    const messages: UiMessage[] = [
      { info: { id: "u1", role: "user" }, parts: [{ id: "p1", type: "text", text: "비교해줘" }] },
      { info: { id: "a1", role: "assistant" }, parts: [{ id: "p2", type: "text", text: "정리 결과입니다." }] },
    ];
    const html = buildSessionHtmlReport("주간 조사", messages);
    expect(html).toContain("주간 조사");
    expect(html).toContain("비교해줘");
    expect(html).toContain("정리 결과입니다.");
    expect(html).not.toMatch(/<script\b/i);
  });
});
