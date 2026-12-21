import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChartWidget, GaugeWidget, SegmentedBarWidget } from "../src/sidepanel/a2ui/widgets/Charts";
import {
  AccordionWidget,
  CalloutWidget,
  ChecklistWidget,
  CodeBlockWidget,
  ComparisonWidget,
  TimelineWidget,
} from "../src/sidepanel/a2ui/widgets/DocWidgets";
import {
  ActionBarWidget,
  ElementLinkWidget,
  FollowUpChipsWidget,
  ScreenshotCompareWidget,
} from "../src/sidepanel/a2ui/widgets/InteractiveWidgets";
import { AGENT_BROWSER_CATALOG_ID, parseA2uiBlock, parseA2uiStreaming } from "../src/sidepanel/a2ui/parser";
import { A2uiCard } from "../src/sidepanel/a2ui/A2uiCard";
import { buildA2uiSystemPrompt } from "../src/sidepanel/a2ui/skill";
import { SafeMarkdown } from "../src/sidepanel/SafeMarkdown";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const plainMd = ({ markdown }: { markdown: string }) => createElement(SafeMarkdown, { text: markdown });
const PNG_1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
const PNG_2 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("Pure SVG visualization widgets", () => {
  it("renders bar, line, pie, donut, sparkline charts, gauge, and segmented bar with SVG primitives", async () => {
    await act(async () =>
      root.render(
        createElement("div", null,
          createElement(ChartWidget, { title: "응답 시간", type: "bar", labels: ["A", "B", "C"], series: [{ name: "ms", values: [120, 240, 180] }], unit: "ms" }),
          createElement(ChartWidget, { title: "추이", type: "line", labels: ["1", "2", "3"], series: [{ name: "속도", values: [10, 30, 20] }] }),
          createElement(ChartWidget, { title: "비율", type: "donut", labels: ["성공", "실패"], series: [{ name: "건수", values: [8, 2] }] }),
          createElement(ChartWidget, { title: "스파크", type: "sparkline", labels: ["1", "2", "3", "4"], series: [{ name: "v", values: [5, 8, 6, 12] }] }),
          createElement(GaugeWidget, { label: "컨텍스트", value: 64, max: 100, unit: "%" }),
          createElement(SegmentedBarWidget, { label: "결과 분포", parts: [{ label: "성공", value: 7, tone: "success" }, { label: "실패", value: 3, tone: "danger" }] }),
        ),
      ),
    );
    expect(host.querySelectorAll("svg").length).toBeGreaterThanOrEqual(5);
    expect(host.textContent).toContain("응답 시간");
    expect(host.textContent).toContain("64%");
    expect(host.textContent).toContain("결과 분포");
  });
});

describe("Document and interactive widgets", () => {
  it("renders callout, accordion, code block wrap toggle, timeline, comparison, and interactive checklist", async () => {
    await act(async () =>
      root.render(
        createElement("div", null,
          createElement(CalloutWidget, { title: "안내", text: "핵심 포인트입니다.", tone: "ai" }),
          createElement(AccordionWidget, { items: [{ title: "세부 항목", body: "숨겨진 설명" }] }),
          createElement(CodeBlockWidget, { code: "const x = 1;", language: "ts" }),
          createElement(TimelineWidget, { title: "진행 이력", items: [{ time: "10:00", title: "시작", tone: "success" }] }),
          createElement(ComparisonWidget, {
            title: "상품 비교",
            leftLabel: "A안",
            rightLabel: "B안",
            rows: [{ criterion: "가격", left: "10,000원", right: "12,000원", winner: "left" }],
          }),
          createElement(ChecklistWidget, {
            title: "검토 목록",
            items: [{ id: "c1", label: "항목 1", checked: false }, { id: "c2", label: "항목 2", checked: true }],
          }),
        ),
      ),
    );

    expect(host.querySelector(".a2ui-callout.tone-ai")?.textContent).toContain("핵심 포인트입니다.");
    expect(host.querySelector(".a2ui-accordion details summary")?.textContent).toContain("세부 항목");
    const wrapBtn = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("줄바꿈"))!;
    expect(wrapBtn).toBeDefined();
    await act(async () => wrapBtn.click());
    expect(host.querySelector(".a2ui-code-block.wrapped")).not.toBeNull();

    expect(host.textContent).toContain("1/2 완료");
    const box = host.querySelector<HTMLInputElement>(".a2ui-checklist input[type=checkbox]")!;
    await act(async () => box.click());
    expect(host.textContent).toContain("2/2 완료");
  });

  it("executes local actions without LLM roundtrip, supports ElementLink highlight, and blocks remote images in ScreenshotCompare", async () => {
    const onPrompt = vi.fn();
    const onDraft = vi.fn();
    const sendMessage = vi.fn(async () => ({ ok: true }));
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await act(async () =>
      root.render(
        createElement("div", null,
          createElement(FollowUpChipsWidget, {
            prompts: [
              { label: "요약 더 보기", prompt: "표로 더 자세히 요약해줘" },
              { label: "초안 채우기", prompt: "이 내용으로 메일 초안 써줘", mode: "draft" },
            ],
            onSendPrompt: onPrompt,
            onDraftPrompt: onDraft,
          }),
          createElement(ActionBarWidget, {
            actions: [
              { label: "텍스트 복사", kind: "copy", text: "복사될 내용" },
              { label: "입력란에 넣기", kind: "draft", text: "이어서 질문" },
            ],
            onDraftPrompt: onDraft,
          }),
          createElement(ElementLinkWidget, { label: "결제 버튼 보기", tabId: 42, ref: "s1f0e5", url: "https://example.test/order" }),
          createElement(ScreenshotCompareWidget, {
            title: "화면 변화",
            before: { src: PNG_1, label: "이전" },
            after: { src: PNG_2, label: "이후" },
          }),
          createElement(ScreenshotCompareWidget, {
            title: "원격 차단",
            before: { src: "https://evil.example/a.png", label: "원격1" },
            after: { src: "data:image/svg+xml;base64,PHN2Zz4=", label: "SVG" },
          }),
        ),
      ),
    );

    const btn = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes(label))!;
    await act(async () => btn("요약 더 보기").click());
    expect(onPrompt).toHaveBeenCalledWith("표로 더 자세히 요약해줘");
    await act(async () => btn("초안 채우기").click());
    expect(onDraft).toHaveBeenCalledWith("이 내용으로 메일 초안 써줘");
    await act(async () => btn("텍스트 복사").click());
    expect(writeText).toHaveBeenCalledWith("복사될 내용");
    await act(async () => btn("결제 버튼 보기").click());
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "highlight-element", tabId: 42, ref: "s1f0e5" }));

    // Safe raster pair renders images; remote/svg pair renders zero <img> tags
    expect(host.querySelectorAll(".a2ui-shot-compare img")).toHaveLength(2);
    expect(host.textContent).toContain("안전한 인라인 캡처 이미지가 없습니다");
  });
});

describe("Progressive streaming A2UI, catalog integration, prompt modes, and Markdown auto-upgrade", () => {
  it("progressively renders completed JSONL A2UI messages while the fence is still open", async () => {
    const partialJsonl = [
      JSON.stringify({ version: "1.0", createSurface: { surfaceId: "live_1", catalogId: AGENT_BROWSER_CATALOG_ID, components: [
        { id: "root", component: "Column", children: ["c1", "ch1"] },
        { id: "c1", component: "Callout", title: "실시간 분석", text: "첫 번째 위젯 도착", tone: "ai" },
        { id: "ch1", component: "Chart", title: "속도", type: "bar", labels: ["A", "B"], series: [{ name: "ms", values: [10, 25] }] },
      ] } }),
      '{"version":"1.0","updateDataModel":{"surfaceId":"live_1","path":"/incomp',
    ].join("\n");

    const parsed = parseA2uiStreaming(partialJsonl);
    expect(parsed?.ok).toBe(true);

    await act(async () =>
      root.render(createElement(A2uiCard, { source: partialJsonl, streaming: true, markdownRenderer: plainMd })),
    );
    expect(host.querySelector(".a2ui-callout")?.textContent).toContain("첫 번째 위젯 도착");
    expect(host.querySelector("svg")).not.toBeNull();
    expect(host.textContent).toContain("실시간 구성 중");
  });

  it("parses and renders new catalog widgets via A2uiCard and supports 3-state system prompt modes", async () => {
    expect(buildA2uiSystemPrompt("off")).toBe("");
    expect(buildA2uiSystemPrompt("auto")).toContain("Chart");
    expect(buildA2uiSystemPrompt("always")).toContain("ALWAYS");

    const payload = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "rich_demo",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["g1", "s1", "f1"] },
          { id: "g1", component: "Gauge", label: "완료율", value: 85, max: 100, unit: "%" },
          { id: "s1", component: "SegmentedBar", label: "상태", parts: [{ label: "성공", value: 17, tone: "success" }, { label: "대기", value: 3 }] },
          { id: "f1", component: "FollowUpChips", prompts: ["다음 단계 진행"] },
        ],
      },
    });
    const parsed = parseA2uiBlock(payload);
    expect(parsed.ok).toBe(true);

    await act(async () =>
      root.render(createElement(A2uiCard, { source: payload, markdownRenderer: plainMd })),
    );
    expect(host.textContent).toContain("85%");
    expect(host.textContent).toContain("다음 단계 진행");
  });

  it("automatically upgrades Markdown tables, fenced code blocks, and alert blockquotes in assistant responses", async () => {
    const md = [
      "> [!WARNING] 주의 사항",
      "> 제출 전 확인하세요.",
      "",
      "| 이름 | 가격 |",
      "| --- | --- |",
      "| 상품 A | 10,000 |",
      "| 상품 B | 8,000 |",
      "| 상품 C | 15,000 |",
      "",
      "```json",
      '{"ok": true}',
      "```",
    ].join("\n");

    await act(async () =>
      root.render(createElement(SafeMarkdown, { text: md, enableA2ui: true })),
    );
    expect(host.querySelector(".a2ui-callout.tone-warning")?.textContent).toContain("제출 전 확인하세요.");
    expect(host.querySelector(".rich-table-card")).not.toBeNull();
    expect(host.querySelector(".a2ui-code-block")).not.toBeNull();
  });
});
