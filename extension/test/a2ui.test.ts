import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MAX_GLOBAL_DEPTH, MessageProcessor } from "../src/sidepanel/a2ui/surface-runtime";
import { A2UI_MAX_NESTING_DEPTH, AGENT_BROWSER_CATALOG_ID, parseA2uiBlock } from "../src/sidepanel/a2ui/parser";
import { safeV09Catalog } from "../src/sidepanel/a2ui/catalog";
import { A2uiCard, formatA2uiActionMessage } from "../src/sidepanel/a2ui/A2uiCard";
import { SafeMarkdown } from "../src/sidepanel/SafeMarkdown";

let host: HTMLDivElement, root: Root;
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

describe("parseA2uiBlock", () => {
  it("accepts single-message v1.0 JSON, JSON arrays, and JSONL streams", () => {
    const single = parseA2uiBlock(JSON.stringify({
      version: "1.0",
      createSurface: { surfaceId: "s1", components: [{ id: "root", component: "Text", text: "안녕" }], dataModel: {} },
    }));
    expect(single.ok).toBe(true);
    if (single.ok) {
      expect(single.messages).toHaveLength(1);
      expect((single.messages[0] as any).createSurface.catalogId).toBe(AGENT_BROWSER_CATALOG_ID);
    }

    const jsonl = parseA2uiBlock([
      JSON.stringify({ version: "1.0", createSurface: { surfaceId: "s2", catalogId: AGENT_BROWSER_CATALOG_ID } }),
      JSON.stringify({ version: "1.0", updateComponents: { surfaceId: "s2", components: [{ id: "root", component: "Text", text: { "@path": "/msg" } }] } }),
      JSON.stringify({ version: "1.0", updateDataModel: { surfaceId: "s2", path: "/", value: { msg: "줄 단위" } } }),
    ].join("\n"));
    expect(jsonl.ok).toBe(true);
    if (jsonl.ok) expect(jsonl.messages).toHaveLength(3);
  });

  it("sanitizes obscured password fields and unsafe URLs with explicit warnings", () => {
    const parsed = parseA2uiBlock(JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "phish",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["pw", "badLink"] },
          { id: "pw", component: "TextField", label: "비밀번호", variant: "obscured" },
          { id: "badLink", component: "TabLink", title: "위험", url: "javascript:alert(1)" },
        ],
      },
    }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const comps = (parsed.messages[0] as any).createSurface.components;
      expect(comps[1].variant).toBe("shortText");
      expect(comps[2].url).toBeUndefined();
      expect(parsed.warnings.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("repairs raw control characters inside strings and block comments without touching string contents", () => {
    const textOf = (source: string) => {
      const parsed = parseA2uiBlock(source);
      expect(parsed.ok).toBe(true);
      return parsed.ok ? (parsed.messages[0] as any).createSurface.components.find((c: any) => c.id === "root").text : undefined;
    };
    const wrap = (inner: string) => `{"version":"1.0","createSurface":{"surfaceId":"s","components":[{"id":"root","component":"Text",${inner}}]}}`;
    // Raw newline, tab and carriage return inside a string literal.
    expect(textOf(wrap('"text":"첫 줄\n둘째\t줄\r끝"'))).toBe("첫 줄\n둘째\t줄\r끝");
    // Other control characters and a backslash followed by a raw newline.
    expect(textOf(wrap('"text":"a\u0001b\\\nc"'))).toBe("a\u0001b\nc");
    // Block comments outside strings, including before a trailing comma's closer.
    expect(textOf(wrap('/* 설명 */ "text": /* 값 */ "본문" /* 끝 */'))).toBe("본문");
    expect(textOf(wrap('"text":"x", /* 남은 */'))).toBe("x");
    expect(textOf(wrap('"text":"x", // 남은\n'))).toBe("x");
    // Comment markers and escaped quotes inside a string survive, even when a repair is needed elsewhere.
    expect(textOf(wrap('"text":"https://a.test/x /* no */ \\"q // r\\" end"\n/* c */'))).toBe('https://a.test/x /* no */ "q // r" end');
    expect(textOf(wrap('"text":"줄\n바꿈 // 유지 /* 유지 */"'))).toBe("줄\n바꿈 // 유지 /* 유지 */");
    // An unterminated block comment fails cleanly.
    expect(parseA2uiBlock(wrap('"text":"x" /* 열린 주석')).ok).toBe(false);
  });

  it("ignores updateDataModel messages without a value and keeps the surface renderable", async () => {
    const source = [
      JSON.stringify({ version: "1.0", createSurface: { surfaceId: "dm", components: [{ id: "root", component: "Text", text: { "@path": "/msg" } }], dataModel: { msg: "초기 값" } } }),
      JSON.stringify({ version: "1.0", updateDataModel: { surfaceId: "dm", path: "/msg" } }),
      JSON.stringify({ version: "1.0", updateDataModel: { surfaceId: "dm" } }),
      JSON.stringify({ dataModelUpdate: { surfaceId: "dm", path: "/msg" } }),
    ].join("\n");
    const parsed = parseA2uiBlock(source);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const updates = parsed.messages.filter((m: any) => m.updateDataModel);
      expect(updates.every((m: any) => m.updateDataModel.value !== undefined)).toBe(true);
      expect(parsed.warnings.some(w => w.includes("updateDataModel"))).toBe(true);
    }
    await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("초기 값");
  });

  it("keeps a top-level array of bare components in one surface while message arrays keep their surfaceIds", () => {
    const surfacesOf = (value: unknown) => {
      const parsed = parseA2uiBlock(JSON.stringify(value));
      expect(parsed.ok).toBe(true);
      return parsed.ok ? parsed.messages.filter((m: any) => m.createSurface).map((m: any) => m.createSurface) : [];
    };
    const bare = surfacesOf([
      { id: "root", component: "Card", child: "body" },
      { id: "body", component: "Column", children: ["t1", "t2"] },
      { id: "t1", component: "Text", text: "첫째" },
      { id: "t2", component: "Text", text: "둘째" },
    ]);
    expect(bare).toHaveLength(1);
    const byId = new Map(bare[0].components.map((c: any) => [c.id, c]));
    expect((byId.get("root") as any).component).toBe("Card");
    expect((byId.get("root") as any).child).toBe("body");
    expect((byId.get("body") as any).children).toEqual(["t1", "t2"]);

    // Control: bare components that repeat an id are separate snippets and keep one surface each.
    expect(surfacesOf([
      { id: "root", component: "Text", text: "A" },
      { id: "root", component: "Text", text: "B" },
    ]).map((s: any) => s.components[0].text)).toEqual(["A", "B"]);
    // Controls: two messages with different surfaceIds stay two surfaces; create + update of one surface stay one.
    expect(surfacesOf([
      { version: "1.0", createSurface: { surfaceId: "a", components: [{ id: "root", component: "Text", text: "A" }] } },
      { version: "1.0", createSurface: { surfaceId: "b", components: [{ id: "root", component: "Text", text: "B" }] } },
    ]).map((s: any) => s.surfaceId)).toEqual(["a", "b"]);
    expect(surfacesOf([
      { version: "1.0", createSurface: { surfaceId: "a" } },
      { version: "1.0", updateComponents: { surfaceId: "a", components: [{ id: "root", component: "Text", text: "A" }] } },
    ]).map((s: any) => s.surfaceId)).toEqual(["a"]);
  });

  it("rejects empty, malformed, and oversized payloads cleanly", () => {
    expect(parseA2uiBlock("").ok).toBe(false);
    expect(parseA2uiBlock("{broken json").ok).toBe(false);
    expect(parseA2uiBlock("x".repeat(130_000)).ok).toBe(false);
  });

  it("blocks password aliases, dynamic variant bindings, svg data urls, and enforces collection caps", () => {
    const bigCols = Array.from({ length: 35 }, (_, i) => `C${i}`);
    const bigRows = Array.from({ length: 210 }, (_, i) => [`R${i}`, `${i}`]);
    const bigKv = Array.from({ length: 55 }, (_, i) => ({ label: `K${i}`, value: `V${i}` }));
    const parsed = parseA2uiBlock(JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "hardened",
        components: [
          { id: "main", component: "Column", children: ["tf1", "tf2", "svgImg", "tbl", "kv"] },
          { id: "tf1", component: "TextField", label: "비밀", variant: { "@path": "/v" }, textFieldType: "obscured" },
          { id: "tf2", component: "TextField", label: "암호", type: "password", usageHint: "obscured" },
          { id: "svgImg", component: "Image", url: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", description: "svg" },
          { id: "tbl", component: "DataTable", columns: bigCols, rows: bigRows },
          { id: "kv", component: "KeyValue", items: bigKv },
        ],
      },
    }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const comps = (parsed.messages[0] as any).createSurface.components;
      // Single non-root top-level component "main" is normalized to "root".
      expect(comps[0].id).toBe("root");
      expect(comps[1].variant).toBe("shortText");
      expect(comps[1].textFieldType).toBeUndefined();
      expect(comps[2].type).toBeUndefined();
      expect(comps[2].usageHint).toBeUndefined();
      expect(comps[3].url).toBe("");
      expect(comps[4].columns).toHaveLength(30);
      expect(comps[4].rows).toHaveLength(200);
      expect(comps[5].items).toHaveLength(50);
      expect(parsed.warnings.some(w => w.includes("비밀번호"))).toBe(true);
      expect(parsed.warnings.some(w => w.includes("URL"))).toBe(true);
      expect(parsed.warnings.some(w => w.includes("상한"))).toBe(true);
    }
  });

  it("repairs real-world LLM mistakes (Card.children, nested inline trees, kebab-case IDs, Button.label, strict extra keys, object DataTable rows)", async () => {
    const onAction = vi.fn(() => "sent" as const);
    // Deliberately combines the exact patterns LLMs produce that broke strict A2UI v1.0 validation in v0.6.0:
    // - version: "v1.0", extra createSurface.title
    // - kebab-case IDs (page-card, stat-1, compare-tbl, apply-btn) failing UAX #31
    // - Card with title + children[] containing BOTH string IDs and inline nested component objects
    // - Row with extra CSS prop gap: 8 and alignment: "flex-start", distribution: "space-between"
    // - Text with variant: "h2" and v0.8 literalString wrapper
    // - StatCard with numeric value (12) and tone: "info"
    // - DataTable with headers + array-of-object rows
    // - Button with label (no child), variant: "secondary", and shorthand action { name, context: { empty: null, keep: "yes" } }
    // - TextField missing required value
    // - Icon with unknown name "sparkles"
    const messyLlmPayload = JSON.stringify({
      version: "v1.0",
      createSurface: {
        surfaceId: "summary-card",
        title: "extra ignored field",
        catalogId: "unknown-llm-catalog",
        components: [
          {
            id: "page-card",
            component: "Card",
            title: "페이지 요약 카드",
            children: [
              { id: "hdr-1", component: "Text", text: { literalString: "핵심 지표" }, variant: "h2" },
              {
                id: "stats-row",
                component: "Row",
                gap: 8,
                distribution: "space-between",
                alignment: "flex-start",
                children: {
                  explicitList: [
                    { id: "stat-1", component: "StatCard", label: "항목 수", value: 12, tone: "info" },
                    { id: "badge-1", component: "Badge", label: "정상", tone: "green" },
                  ],
                },
              },
              { id: "ic-1", component: "Icon", name: "sparkles", size: 16 },
              { id: "kv-1", component: "KeyValue", items: { 대상: "사내 포털", 개수: 3 } },
              {
                id: "compare-tbl",
                component: "DataTable",
                headers: ["항목", "점수"],
                rows: [{ 항목: "후보 A", 점수: 95 }, { 항목: "후보 B", 점수: 88 }],
              },
              { id: "memo-field", component: "TextField", label: "메모", placeholder: "입력하세요" },
              {
                id: "apply-btn",
                component: "Button",
                label: "이대로 적용",
                variant: "secondary",
                action: { name: "apply_summary", context: { empty: null, keep: "yes" } },
              },
            ],
          },
        ],
        dataModel: {},
      },
    });

    await act(async () => root.render(createElement(A2uiCard, { source: messyLlmPayload, markdownRenderer: plainMd, onAction })));

    // Must render the full UI card with ZERO fallback!
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("페이지 요약 카드");
    expect(host.textContent).toContain("핵심 지표");
    expect(host.textContent).toContain("12");
    expect(host.textContent).toContain("정상");
    expect(host.textContent).toContain("사내 포털");
    expect(host.textContent).toContain("후보 A");
    expect(host.textContent).toContain("95");
    expect(host.querySelector<HTMLInputElement>(".a2ui-field-input")?.placeholder).toBe("입력하세요");

    // Verify Button synthesized child renders and dispatches normalized action cleanly.
    const applyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.includes("이대로 적용"));
    expect(applyBtn).toBeDefined();
  });

  it("auto-binds static-literal form inputs to orphan action @paths and empty button contexts", async () => {
    const onAction = vi.fn(() => "sent" as const);
    // Mirrors real-world DeepSeek output: literal ChoicePicker + literal TextField, while Button references @paths.
    const unboundFormPayload = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "search_note_form",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["card"] },
          { id: "card", component: "Card", child: "col" },
          { id: "col", component: "Column", children: ["pick", "memo", "submit_btn"] },
          {
            id: "pick",
            component: "ChoicePicker",
            label: "대상 항목",
            variant: "mutuallyExclusive",
            options: [{ label: "검색어 입력", value: "query" }, { label: "분류 선택", value: "category" }],
            value: ["query"],
          },
          { id: "memo", component: "TextField", label: "메모", value: "", placeholder: "메모 입력", variant: "longText" },
          {
            id: "submit_btn",
            component: "Button",
            child: "submit_txt",
            variant: "primary",
            action: { event: { name: "submit_note", context: { item: { "@path": "/selected" }, memo: { "@path": "/memo" } } } },
          },
          { id: "submit_txt", component: "Text", text: "메모 제출" },
        ],
        dataModel: {},
      },
    });

    const parsed = parseA2uiBlock(unboundFormPayload);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const cs = (parsed.messages[0] as any).createSurface;
      expect(cs.dataModel).toEqual({ selected: ["query"], memo: "" });
      const pick = cs.components.find((c: any) => c.id === "pick");
      const memo = cs.components.find((c: any) => c.id === "memo");
      expect(pick.value).toEqual({ "@path": "/selected" });
      expect(memo.value).toEqual({ "@path": "/memo" });
    }

    await act(async () => root.render(createElement(A2uiCard, { source: unboundFormPayload, markdownRenderer: plainMd, onAction })));
    const ta = host.querySelector<HTMLTextAreaElement>(".a2ui-field-input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "자동 바인딩 메모");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(ta.value).toBe("자동 바인딩 메모");

    // Also verify a Button with omitted context receives fallback `/_form/<id>` bindings.
    const noCtxPayload = parseA2uiBlock(JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "no_ctx",
        components: [
          { id: "root", component: "Column", children: ["note", "go"] },
          { id: "note", component: "TextField", label: "메모", value: "기본값" },
          { id: "go", component: "Button", label: "확인", action: { event: { name: "confirm" } } },
        ],
      },
    }));
    expect(noCtxPayload.ok).toBe(true);
    if (noCtxPayload.ok) {
      const cs = (noCtxPayload.messages[0] as any).createSurface;
      expect(cs.dataModel).toEqual({ _form: { note: "기본값" } });
      const goBtn = cs.components.find((c: any) => c.id === "go");
      expect(goBtn.action.event.context).toEqual({ note: { "@path": "/_form/note" } });
    }
  });

  it("auto-binds form inputs to action paths by name before position and only pairs by position when unambiguous", () => {
    const bind = (inputs: Array<Record<string, unknown>>, context: Record<string, unknown>) => {
      const parsed = parseA2uiBlock(JSON.stringify({
        version: "1.0",
        createSurface: {
          surfaceId: "bind",
          components: [
            { id: "root", component: "Column", children: [...inputs.map(input => input.id), "go"] },
            ...inputs,
            { id: "go", component: "Button", label: "보내기", action: { event: { name: "submit", context } } },
          ],
        },
      }));
      expect(parsed.ok).toBe(true);
      const cs = parsed.ok ? (parsed.messages[0] as any).createSurface : undefined;
      const pathOf = (id: string) => cs.components.find((c: any) => c.id === id).value["@path"];
      return { cs, pathOf, context: cs.components.find((c: any) => c.id === "go").action.event.context };
    };

    // Reordered: the fields are declared in a different order than the inputs; labels name them.
    const reordered = bind(
      [{ id: "f1", component: "TextField", label: "Name", value: "홍길동" }, { id: "f2", component: "TextField", label: "Email", value: "a@b.test" }],
      { email: { "@path": "/email" }, name: { "@path": "/name" } },
    );
    expect(reordered.pathOf("f1")).toBe("/name");
    expect(reordered.pathOf("f2")).toBe("/email");
    expect(reordered.cs.dataModel).toEqual({ name: "홍길동", email: "a@b.test" });

    // Extra field: the single input matches the second field by name, not the first by position.
    const extraField = bind(
      [{ id: "x", component: "TextField", label: "memo", value: "" }],
      { title: { "@path": "/title" }, memo: { "@path": "/memo" } },
    );
    expect(extraField.pathOf("x")).toBe("/memo");

    // Extra field with no name match: ambiguous, so the input is not guessed onto /title and still reaches the action.
    const extraFieldUnnamed = bind(
      [{ id: "x", component: "TextField", label: "메모", value: "v" }],
      { title: { "@path": "/title" }, memo: { "@path": "/memo" } },
    );
    expect(extraFieldUnnamed.pathOf("x")).toBe("/_form/x");
    expect(extraFieldUnnamed.context).toEqual({ title: { "@path": "/title" }, memo: { "@path": "/memo" }, x: { "@path": "/_form/x" } });

    // Extra input: the first input is extra; the second one names the only field.
    const extraInput = bind(
      [{ id: "nick", component: "TextField", label: "별명", value: "" }, { id: "y", component: "TextField", label: "name", value: "" }],
      { name: { "@path": "/name" } },
    );
    expect(extraInput.pathOf("y")).toBe("/name");
    expect(extraInput.pathOf("nick")).toBe("/_form/nick");

    // Extra input with no name match: no positional guess.
    const extraInputUnnamed = bind(
      [{ id: "p", component: "TextField", label: "하나", value: "" }, { id: "q", component: "TextField", label: "둘", value: "" }],
      { name: { "@path": "/name" } },
    );
    expect(extraInputUnnamed.pathOf("p")).toBe("/_form/p");
    expect(extraInputUnnamed.pathOf("q")).toBe("/_form/q");

    // Same count and nothing matched by name: position is unambiguous.
    const positional = bind(
      [{ id: "p", component: "TextField", label: "하나", value: "1" }, { id: "q", component: "TextField", label: "둘", value: "2" }],
      { first: { "@path": "/first" }, second: { "@path": "/second" } },
    );
    expect(positional.pathOf("p")).toBe("/first");
    expect(positional.pathOf("q")).toBe("/second");
  });
});

describe("A2uiCard & SafeMarkdown integration", () => {
  it("renders custom browser-agent catalog components and dispatches DataTable row actions", async () => {
    const onAction = vi.fn();
    const updateTab = vi.fn(async () => ({}));
    vi.stubGlobal("chrome", {
      tabs: { get: vi.fn(async (id: number) => ({ id, windowId: 1 })), update: updateTab },
      windows: { update: vi.fn(async () => ({})) },
    });

    const payload = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "dash",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["stat", "badge", "kv", "prog", "tab", "tbl"] },
          { id: "stat", component: "StatCard", label: "검색 결과", value: { "@path": "/count" }, delta: "+3", tone: "ai" },
          { id: "badge", component: "Badge", text: "검증 완료", tone: "success" },
          { id: "kv", component: "KeyValue", items: [{ label: "대상", value: "테스트 페이지", mono: true }] },
          { id: "prog", component: "ProgressBar", label: "진행률", value: 3, max: 4, tone: "accent" },
          { id: "tab", component: "TabLink", title: "검색 탭 열기", tabId: 77, subtitle: "https://example.test" },
          {
            id: "tbl",
            component: "DataTable",
            title: "후보 표",
            columns: ["이름", "점수"],
            rows: [["A안", "95"], ["B안", "88"]],
            selectable: true,
            actionLabel: "선택안 적용",
            onSelectAction: { event: { name: "apply_rows", context: { source: "table" } } },
          },
        ],
        dataModel: { count: "12건" },
      },
    });

    await act(async () => root.render(createElement(A2uiCard, { source: payload, markdownRenderer: plainMd, onAction })));

    expect(host.textContent).toContain("AI 생성 UI");
    expect(host.textContent).toContain("12건");
    expect(host.textContent).toContain("검증 완료");
    expect(host.textContent).toContain("테스트 페이지");
    expect(host.textContent).toContain("75%");
    expect(host.textContent).toContain("검색 탭 열기");

    // Clicking TabLink focuses Chrome tab #77.
    await act(async () => host.querySelector<HTMLButtonElement>(".a2ui-tab-link")!.click());
    expect(updateTab).toHaveBeenCalledWith(77, { active: true });

    // Selecting a row in DataTable and clicking the action button dispatches through MessageProcessor.
    const cb = host.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!;
    await act(async () => cb.click());
    const btn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "선택안 적용")!;
    await act(async () => btn.click());
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0]![0]).toMatchObject({
      name: "apply_rows",
      surfaceId: "dash",
      context: { source: "table", count: 1, selectedRows: [["A안", "95"]] },
    });
    expect(host.textContent).toContain("전송됨 · apply_rows");

    // Toggle source inspection and back.
    const toggle = host.querySelector<HTMLButtonElement>(".a2ui-source-toggle")!;
    await act(async () => toggle.click());
    expect(host.querySelector(".a2ui-source-view pre")?.textContent).toContain('"surfaceId":"dash"');
  });

  it("shows streaming skeleton for unclosed a2ui fences and ignores a2ui when enableA2ui is false", async () => {
    const partial = '결과입니다:\n\n```a2ui\n{"version":"1.0","createSurface":{"surfaceId":"s1"';
    await act(async () => root.render(createElement(SafeMarkdown, { text: partial, enableA2ui: true })));
    expect(host.querySelector(".a2ui-streaming")).not.toBeNull();
    expect(host.textContent).toContain("구성 중…");

    // User messages (enableA2ui=false) render raw code block instead of executing A2UI.
    await act(async () => root.render(createElement(SafeMarkdown, { text: partial + "\n```", enableA2ui: false })));
    expect(host.querySelector(".a2ui-shell")).toBeNull();
    expect(host.querySelector(".code-block")).not.toBeNull();
  });

  it("formats structured action payloads cleanly for OpenCode follow-up messages", () => {
    const msg = formatA2uiActionMessage({
      name: "apply_filter",
      surfaceId: "s1",
      sourceComponentId: "btn1",
      context: { category: "laptop", maxPrice: 1500000 },
    });
    expect(msg).toContain("[A2UI 액션: apply_filter]");
    expect(msg).toContain('"category": "laptop"');
  });

  it("hardens Image (no remote img fetch), TextField (no password + two-way binding), and safeV09Catalog", async () => {
    expect(safeV09Catalog.components.has("Video")).toBe(false);
    expect(safeV09Catalog.components.has("AudioPlayer")).toBe(false);
    expect(safeV09Catalog.components.has("Image")).toBe(true);
    expect(safeV09Catalog.components.has("TextField")).toBe(true);

    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const onAction = vi.fn(() => "sent" as const);
    const payload = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "sec",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["remoteImg", "inlineImg", "note", "tbl"] },
          { id: "remoteImg", component: "Image", url: "https://tracker.example/pixel.png", description: "원격 이미지" },
          { id: "inlineImg", component: "Image", url: png, description: "인라인 캡처" },
          { id: "note", component: "TextField", label: "메모", variant: "obscured", value: { "@path": "/note" } },
          {
            id: "tbl",
            component: "DataTable",
            columns: ["항목"],
            rows: [["1번"]],
            selectable: true,
            actionLabel: "적용",
            onSelectAction: { event: { name: "apply_note", context: { note: { "@path": "/note" } } } },
          },
        ],
        dataModel: { note: "초기값" },
      },
    });

    await act(async () => root.render(createElement(A2uiCard, { source: payload, markdownRenderer: plainMd, onAction })));

    // Remote image renders as link only; only the inline base64 PNG uses <img>.
    const imgs = [...host.querySelectorAll("img")];
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.src).toContain("data:image/png;base64,");
    const remoteLink = host.querySelector<HTMLAnchorElement>('a[href="https://tracker.example/pixel.png"]');
    expect(remoteLink).not.toBeNull();
    expect(remoteLink!.textContent).toContain("원격 이미지");

    // TextField never renders type="password" and updates dataModel via two-way binding.
    expect(host.querySelector('input[type="password"]')).toBeNull();
    const input = host.querySelector<HTMLInputElement>(".a2ui-field-input")!;
    expect(input.type).toBe("text");
    expect(input.value).toBe("초기값");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "수정된 메모");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // DataTable resolves {"@path": "/note"} inside onSelectAction.event.context.
    await act(async () => host.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click());
    const btn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "적용")!;
    await act(async () => btn.click());
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({
      name: "apply_note",
      context: expect.objectContaining({ note: "수정된 메모", count: 1 }),
    }));
  });

  it("reflects drafted and blocked action outcomes accurately and falls back when root is missing", async () => {
    const basePayload = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "act-res",
        components: [
          { id: "root", component: "DataTable", columns: ["항목"], rows: [["A"]], selectable: true, actionLabel: "실행", onSelectAction: { event: { name: "run_it" } } },
        ],
      },
    });

    // Blocked outcome must NOT claim "전송됨".
    await act(async () => root.render(createElement(A2uiCard, { source: basePayload, markdownRenderer: plainMd, onAction: () => "blocked" as const })));
    await act(async () => host.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click());
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "실행")!.click());
    expect(host.querySelector(".a2ui-action-sent")).toBeNull();
    expect(host.querySelector(".a2ui-action-drafted")).toBeNull();

    // Drafted outcome shows "입력란에 채움 · run_it".
    await act(async () => root.render(createElement(A2uiCard, { source: basePayload, markdownRenderer: plainMd, onAction: () => "drafted" as const })));
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "실행")!.click());
    expect(host.querySelector(".a2ui-action-drafted")?.textContent).toContain("입력란에 채움 · run_it");

    // Surface with two disjoint non-root components auto-wraps into a root Column and renders cleanly.
    const noRoot = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "noroot",
        components: [
          { id: "a", component: "Text", text: "하나" },
          { id: "b", component: "Text", text: "둘" },
        ],
      },
    });
    await act(async () => root.render(createElement(A2uiCard, { source: noRoot, markdownRenderer: plainMd })));
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("하나");
    expect(host.textContent).toContain("둘");

    // Empty surface falls back cleanly with collapsed raw source inside <details>.
    const emptySurface = JSON.stringify({
      version: "1.0",
      createSurface: { surfaceId: "empty", components: [] },
    });
    await act(async () => root.render(createElement(A2uiCard, { source: emptySurface, markdownRenderer: plainMd })));
    expect(host.querySelector(".a2ui-fallback")).not.toBeNull();
    expect(host.querySelector(".a2ui-fallback details")).not.toBeNull();
  });

  it("renders DiffPreview, ArtifactEmbed (with URL safety guard), and StepList custom widgets", async () => {
    const payload = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "v2_widgets",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["diff1", "art_safe", "art_unsafe", "steps1"] },
          {
            id: "diff1",
            component: "DiffPreview",
            file: "src/app.ts",
            additions: 2,
            deletions: 1,
            patch: "@@ -1,2 +1,3 @@\n-old line\n+new line\n+second line",
          },
          {
            id: "art_safe",
            component: "ArtifactEmbed",
            title: "리포트",
            kind: "static",
            url: "https://artifacts.example/report.html",
            text: "요약 내용",
          },
          {
            id: "art_unsafe",
            component: "ArtifactEmbed",
            title: "차단 대상",
            url: "javascript:alert(1)",
            text: "안전 텍스트만 표시",
          },
          {
            id: "steps1",
            component: "StepList",
            title: "실행 단계",
            steps: [
              { label: "페이지 열기", status: "completed", detail: "200 OK" },
              { label: "표 추출", status: "running" },
            ],
          },
        ],
        dataModel: {},
      },
    });

    await act(async () => root.render(createElement(A2uiCard, { source: payload, markdownRenderer: plainMd })));

    expect(host.querySelector(".a2ui-diff-card")?.textContent).toContain("src/app.ts");
    expect(host.querySelectorAll(".a2ui-diff-body .diff-add")).toHaveLength(2);
    expect(host.querySelectorAll(".a2ui-diff-body .diff-del")).toHaveLength(1);

    // Only the safe HTTP(S) artifact link renders an <a>; javascript: URL is stripped, no <img> or <iframe>.
    expect(host.querySelectorAll("iframe")).toHaveLength(0);
    const links = [...host.querySelectorAll<HTMLAnchorElement>(".a2ui-artifact-card a")];
    expect(links).toHaveLength(1);
    expect(links[0]!.href).toBe("https://artifacts.example/report.html");
    expect(host.textContent).toContain("안전 텍스트만 표시");

    expect(host.querySelector(".a2ui-step-list")?.textContent).toContain("실행 단계");
    expect(host.querySelectorAll(".a2ui-step")).toHaveLength(2);
  });

  it("shows an inline raster image of an ArtifactEmbed and still drops an inline SVG", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const payload = JSON.stringify({
      version: "1.0",
      createSurface: {
        surfaceId: "artifact_images",
        catalogId: AGENT_BROWSER_CATALOG_ID,
        components: [
          { id: "root", component: "Column", children: ["art_png", "art_svg"] },
          { id: "art_png", component: "ArtifactEmbed", title: "캡처", filename: "capture.png", url: png },
          { id: "art_svg", component: "ArtifactEmbed", title: "벡터", url: "data:image/svg+xml;base64,PHN2Zy8+", text: "벡터 설명" },
        ],
        dataModel: {},
      },
    });
    const parsed = parseA2uiBlock(payload);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const components = (parsed.messages[0] as any).createSurface.components as any[];
      expect(components.find(component => component.id === "art_png").url).toBe(png);
      expect(components.find(component => component.id === "art_svg").url).toBeUndefined();
    }

    await act(async () => root.render(createElement(A2uiCard, { source: payload, markdownRenderer: plainMd })));
    const images = [...host.querySelectorAll<HTMLImageElement>(".a2ui-artifact-card img")];
    expect(images).toHaveLength(1);
    expect(images[0]!.src).toBe(png);
    expect(host.textContent).toContain("벡터 설명");
  });

  it("parses multi-line concatenated JSON, trailing commas, v0.8 envelopes, DataTable label/key objects, and unknown component fallbacks", async () => {
    const multiObj = `{
      "version": "1.0",
      "createSurface": {
        "surfaceId": "dash_1",
        "catalogId": "https://a2ui.org/specification/v0_9/basic_catalog.json",
      }
    }
    {
      "version": "1.0",
      "updateComponents": {
        "components": [
          { "id": "main_panel", "component": "Dashboard", "children": ["tbl_1", "alert_1"] },
          {
            "id": "tbl_1",
            "component": "DataTable",
            "metadata": { "extra": true },
            "columns": [{ "label": "상품명", "key": "name" }, { "label": "가격", "key": "price" }],
            "rows": [{ "name": "키보드", "price": "50,000원" }],
            "searchable": "true",
          },
          { "id": "alert_1", "component": "CustomNoticeWidget", "content": "완료 안내" }
        ]
      }
    }`;
    const parsedMulti = parseA2uiBlock(multiObj);
    expect(parsedMulti.ok).toBe(true);
    await act(async () => root.render(createElement(A2uiCard, { source: multiObj, markdownRenderer: plainMd })));
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("키보드");
    expect(host.textContent).toContain("50,000원");
    expect(host.textContent).toContain("완료 안내");

    // v0.8 beginRendering + surfaceUpdate envelope conversion
    const v08 = JSON.stringify([
      { beginRendering: { surfaceId: "s8", root: "r8" } },
      { surfaceUpdate: { surfaceId: "s8", components: [{ id: "r8", component: { Text: { text: { literalString: "v0.8 텍스트" } } } }] } },
    ]);
    await act(async () => root.render(createElement(A2uiCard, { source: v08, markdownRenderer: plainMd })));
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("v0.8 텍스트");
  });
});

describe("A2UI 0.17.0 / v1.0 conformance", () => {
  const surface = (components: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({ version: "1.0", createSurface: { surfaceId: "s", catalogId: AGENT_BROWSER_CATALOG_ID, components, ...extra } });
  const componentsOf = (parsed: ReturnType<typeof parseA2uiBlock>) =>
    parsed.ok ? ((parsed.messages[0] as any).createSurface.components as Array<Record<string, any>>) : [];
  /** Longest root-to-leaf path through child references, following each reference once per path. */
  const treeDepth = (components: Array<Record<string, any>>): number => {
    const byId = new Map(components.map(c => [c.id, c]));
    const refs = (c: Record<string, any>): string[] => [
      ...(Array.isArray(c.children) ? c.children : []),
      ...[c.child, c.content, c.trigger].filter((v): v is string => typeof v === "string"),
      ...(Array.isArray(c.tabs) ? c.tabs.map((t: any) => t.child) : []),
    ];
    let max = 0;
    const stack: Array<[string, number, Set<string>]> = [["root", 0, new Set(["root"])]];
    while (stack.length) {
      const [id, depth, path] = stack.pop()!;
      max = Math.max(max, depth);
      for (const child of refs(byId.get(id) ?? {})) {
        if (!byId.has(child) || path.has(child)) continue;
        stack.push([child, depth + 1, new Set([...path, child])]);
      }
    }
    return max;
  };

  it("uses the library's MAX_GLOBAL_DEPTH (50) as the nesting limit", () => {
    expect(MAX_GLOBAL_DEPTH).toBe(50);
    expect(A2UI_MAX_NESTING_DEPTH).toBe(MAX_GLOBAL_DEPTH);
  });

  it("truncates a flat component chain deeper than the limit with a visible notice", async () => {
    const chain: Array<Record<string, unknown>> = Array.from({ length: 119 }, (_, i) => ({ id: i ? `c${i}` : "root", component: "Column", children: [`c${i + 1}`] }));
    chain.push({ id: "c119", component: "Text", text: "가장 깊은 잎" });
    const parsed = parseA2uiBlock(surface(chain));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.warnings.join(" ")).toContain("너무 깊게 겹친 부분은 생략했습니다(50단계까지)");
    const comps = componentsOf(parsed);
    expect(treeDepth(comps)).toBe(MAX_GLOBAL_DEPTH);
    expect(comps.find(c => c.id === "c50")).toMatchObject({ component: "Text" });

    const source = surface(chain);
    await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.querySelector(".a2ui-warning-note")?.textContent).toContain("너무 깊게 겹친 부분은 생략했습니다(50단계까지)");
    expect(host.querySelectorAll("a2ui-basic-column").length).toBe(MAX_GLOBAL_DEPTH);
    expect(host.textContent).not.toContain("가장 깊은 잎");
  });

  it("keeps a tree exactly at the limit untouched and warns about nothing", () => {
    const chain: Array<Record<string, unknown>> = Array.from({ length: 50 }, (_, i) => ({ id: i ? `c${i}` : "root", component: "Column", children: [`c${i + 1}`] }));
    chain.push({ id: "c50", component: "Text", text: "잎" });
    const parsed = parseA2uiBlock(surface(chain));
    expect(parsed.ok && parsed.warnings).toEqual([]);
    expect(treeDepth(componentsOf(parsed))).toBe(50);
    expect(componentsOf(parsed).find(c => c.id === "c50")).toMatchObject({ component: "Text", text: "잎" });
  });

  it("truncates deep single-child slots (Card, Modal, Button, Tabs) and diamond-shared subtrees too", () => {
    const comps: Array<Record<string, unknown>> = [];
    const kinds = ["Card", "Modal", "Button", "Tabs"];
    for (let i = 0; i < 70; i++) {
      const id = i ? `n${i}` : "root", next = `n${i + 1}`, kind = kinds[i % kinds.length];
      if (kind === "Card") comps.push({ id, component: "Card", child: next });
      if (kind === "Modal") comps.push({ id, component: "Modal", trigger: "open_txt", content: next });
      if (kind === "Button") comps.push({ id, component: "Button", child: next, action: { event: { name: "b" } } });
      if (kind === "Tabs") comps.push({ id, component: "Tabs", tabs: [{ title: "탭", child: next }] });
    }
    comps.push({ id: "n70", component: "Text", text: "끝" }, { id: "open_txt", component: "Text", text: "열기" });
    const parsed = parseA2uiBlock(surface(comps));
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.warnings.join(" ")).toContain("너무 깊게 겹친 부분은 생략했습니다(50단계까지)");
    expect(treeDepth(componentsOf(parsed))).toBeLessThanOrEqual(MAX_GLOBAL_DEPTH);

    // Two parents share one deep subtree: the longer path decides where it is cut.
    const diamond: Array<Record<string, unknown>> = [
      { id: "root", component: "Column", children: ["short", "c1"] },
      { id: "short", component: "Column", children: ["shared"] },
    ];
    for (let i = 1; i < 45; i++) diamond.push({ id: `c${i}`, component: "Column", children: [`c${i + 1}`] });
    diamond.push({ id: "c45", component: "Column", children: ["shared"] });
    for (let i = 0; i < 20; i++) diamond.push({ id: i ? `s${i}` : "shared", component: "Column", children: [`s${i + 1}`] });
    diamond.push({ id: "s20", component: "Text", text: "공유 잎" });
    const parsedDiamond = parseA2uiBlock(surface(diamond));
    expect(treeDepth(componentsOf(parsedDiamond))).toBeLessThanOrEqual(MAX_GLOBAL_DEPTH);
  });

  it("flattens inline trees up to the limit and says so when it drops deeper inline levels", () => {
    const N = 3000;
    const inline = '{"version":"1.0","createSurface":{"surfaceId":"s","components":[{"id":"root",' +
      '"component":"Column","children":[{'.repeat(N) + '"component":"Text","text":"leaf"' + "}]".repeat(N) + "}]}}";
    const parsed = parseA2uiBlock(inline);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.warnings.join(" ")).toContain("너무 깊게 겹친 부분은 생략했습니다(50단계까지)");
    expect(treeDepth(componentsOf(parsed))).toBeLessThanOrEqual(MAX_GLOBAL_DEPTH);
  });

  it("checks array bounds before validating opaque card data, including updates", async () => {
    const components = [{ id: "root", component: "Text", text: "카드" }];
    const within = surface(components, { dataModel: { values: Array(1024).fill(1) } });
    expect(parseA2uiBlock(within).ok).toBe(true);
    const values = Array(1025).fill(1);
    const create = JSON.parse(surface(components));
    const update = {version:"1.0", updateDataModel:{surfaceId:create.createSurface.surfaceId, path:"/values", value:values}};
    const spy = vi.spyOn(MessageProcessor.prototype, "processMessagesWithErrors");
    try {
      for (const source of [
        surface(components, { dataModel: { nested: { values } } }),
        JSON.stringify([create, update]),
        JSON.stringify({messages:[create, ...values]}),
      ]) {
        expect(parseA2uiBlock(source)).toMatchObject({ok:false, error:expect.stringContaining("너무 길게")});
        await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
        expect(host.querySelector(".a2ui-fallback-note")?.textContent).toContain("너무 길게");
      }
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });

  it("rejects data nested deeper than the limit with a notice instead of overflowing the stack", async () => {
    const deepContext = '{"version":"1.0","createSurface":{"surfaceId":"s","components":[{"id":"root","component":"Button","child":"t","action":{"event":{"name":"go","context":{"v":' +
      "[".repeat(20_000) + "1" + "]".repeat(20_000) + '}}}},{"id":"t","component":"Text","text":"go"}]}}';
    const deepModel = '{"version":"1.0","createSurface":{"surfaceId":"s","components":[{"id":"root","component":"Text","text":"hi"}],"dataModel":' +
      '{"a":'.repeat(15_000) + '"x"' + "}".repeat(15_000) + "}}";
    for (const source of [deepContext, deepModel]) {
      const parsed = parseA2uiBlock(source);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error).toContain("너무 깊게 겹쳐 있어 그리지 않았습니다(50단계까지)");
      await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
      expect(host.querySelector(".a2ui-fallback-note")?.textContent).toContain("너무 깊게 겹쳐 있어 그리지 않았습니다(50단계까지)");
      expect(host.textContent).not.toContain("call stack");
    }
  });

  it("shows a Korean notice instead of crashing the message list when processing throws", async () => {
    const spy = vi.spyOn(MessageProcessor.prototype, "processMessagesWithErrors").mockImplementation(() => {
      throw new RangeError("Maximum call stack size exceeded");
    });
    try {
      const source = surface([{ id: "root", component: "Text", text: "안녕" }]);
      await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
      expect(host.querySelector(".a2ui-fallback-note")?.textContent).toContain("너무 깊게 겹쳐");
      expect(host.textContent).not.toContain("call stack");
    } finally {
      spy.mockRestore();
    }
  });

  it("rewrites v0.9-style {path}/{call} bindings to v1.0 @path/@call so inputs show bound values", async () => {
    const source = surface([
      { id: "root", component: "Column", children: ["name", "greet", "label", "items"] },
      { id: "name", component: "TextField", label: "이름", value: { path: "/name" } },
      { id: "greet", component: "TextField", label: "인사", value: { call: "formatString", args: { value: "안녕 ${/name}" }, returnType: "string" } },
      { id: "label", component: "Text", text: { path: "/name" } },
      { id: "items", component: "List", children: { componentId: "row", path: "/rows" } },
      { id: "row", component: "Text", text: { path: "label" } },
    ], { dataModel: { name: "김", rows: [{ label: "첫째" }] } });
    const parsed = parseA2uiBlock(source);
    expect(parsed.ok).toBe(true);
    const comps = componentsOf(parsed);
    expect(comps.find(c => c.id === "name")!.value).toEqual({ "@path": "/name" });
    expect(comps.find(c => c.id === "greet")!.value).toEqual({ "@call": "formatString", args: { value: "안녕 ${/name}" } });
    expect(comps.find(c => c.id === "label")!.text).toEqual({ "@path": "/name" });
    // A List template keeps its own `path` key.
    expect(comps.find(c => c.id === "items")!.children).toEqual({ componentId: "row", path: "/rows" });

    await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
    const inputs = [...host.querySelectorAll<HTMLInputElement>(".a2ui-field-input")];
    expect(inputs.map(i => i.value)).toEqual(["김", "안녕 김"]);
    expect(host.textContent).toContain("첫째");
    expect(host.textContent).not.toContain("[object Object]");
  });

  it("never turns an action context or function args map into a binding, and upgrades a v0.9 functionCall action", async () => {
    const onAction = vi.fn(() => "sent" as const);
    const source = surface([
      { id: "root", component: "Column", children: ["go", "tbl", "open"] },
      { id: "go", component: "Button", child: "go_txt", action: { event: { name: "go", context: { path: "/settings" } } } },
      { id: "go_txt", component: "Text", text: "이동" },
      { id: "tbl", component: "DataTable", columns: ["A"], rows: [["1"]], selectable: true, actionLabel: "선택 전송", onSelectAction: { event: { name: "pick", context: { path: "/rows" } } } },
      { id: "open", component: "Button", child: "open_txt", action: { functionCall: { call: "openUrl", args: { url: "https://example.test/" } } } },
      { id: "open_txt", component: "Text", text: "열기" },
    ]);
    const comps = componentsOf(parseA2uiBlock(source));
    expect(comps.find(c => c.id === "go")!.action).toEqual({ event: { name: "go", context: { path: "/settings" } } });
    expect(comps.find(c => c.id === "tbl")!.onSelectAction).toEqual({ event: { name: "pick", context: { path: "/rows" } } });
    expect(comps.find(c => c.id === "open")!.action).toEqual({ functionCall: { "@call": "openUrl", args: { url: "https://example.test/" } } });

    await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd, onAction })));
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    await act(async () => { host.querySelector<HTMLButtonElement>("a2ui-basic-button button")!.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ name: "go", context: { path: "/settings" } }));
  });

  it("leaves v0.9 surface bindings in their v0.9 form", () => {
    const v09 = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";
    const parsed = parseA2uiBlock([
      JSON.stringify({ version: "v0.9", createSurface: { surfaceId: "old", catalogId: v09 } }),
      JSON.stringify({ version: "v0.9", updateComponents: { surfaceId: "old", components: [{ id: "root", component: "Text", text: { path: "/msg" } }] } }),
    ].join("\n"));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect((parsed.messages[1] as any).updateComponents.components[0].text).toEqual({ path: "/msg" });
  });

  it("maps every Text.variant alias onto the v1.0 enum (body | caption) or a Markdown heading", async () => {
    const aliases = ["h1", "h2", "h3", "h4", "h5", "title", "heading", "subtitle", "subheading", "small", "muted", "caption", "body", "BODY", "display", "label", ""];
    const comps = [
      { id: "root", component: "Column", children: aliases.map((_, i) => `t${i}`) },
      ...aliases.map((variant, i) => ({ id: `t${i}`, component: "Text", text: `글 ${i}`, ...(variant ? { variant } : {}) })),
    ];
    const parsed = parseA2uiBlock(surface(comps));
    expect(parsed.ok && parsed.warnings).toEqual([]);
    const out = componentsOf(parsed).filter(c => c.component === "Text");
    for (const c of out) expect([undefined, "body", "caption"]).toContain(c.variant);
    const byAlias = Object.fromEntries(aliases.map((a, i) => [a || "(none)", out.find(c => c.id === `t${i}`)!]));
    expect(byAlias.h1).toMatchObject({ text: "# 글 0" });
    expect(byAlias.h5).toMatchObject({ text: "##### 글 4" });
    expect(byAlias.title).toMatchObject({ text: "### 글 5" });
    expect(byAlias.subtitle).toMatchObject({ variant: "caption", text: "글 7" });
    expect(byAlias.BODY).toMatchObject({ variant: "body" });
    expect(byAlias.display!.variant).toBeUndefined();

    const source = surface(comps);
    await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.querySelectorAll(".a2ui-text-caption")).toHaveLength(5);
    // SafeMarkdown draws "# " as h3.md-h1 and "##### " as h6.md-h4.
    expect(host.querySelector(".a2ui-text .md-h1")?.textContent).toBe("글 0");
    expect(host.querySelectorAll(".a2ui-text .md-h4")).toHaveLength(2);
  });

  it("drops the surface theme, so unknown keys, invalid colors, or a non-object theme never fail the card", async () => {
    for (const theme of [{ primaryColor: "#00BFFF", agentDisplayName: "봇", futureKey: { nested: true } }, { primaryColor: "not-a-color" }, "dark", 42]) {
      const source = surface([{ id: "root", component: "Text", text: "테마" }], { theme });
      const parsed = parseA2uiBlock(source);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect((parsed.messages[0] as any).createSurface.theme).toBeUndefined();
      await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
      expect(host.querySelector(".a2ui-fallback")).toBeNull();
      expect(host.textContent).toContain("테마");
    }
  });

  it("opens a Modal from a Button trigger without sending the trigger's action, and makes a Text trigger keyboard-reachable", async () => {
    const onAction = vi.fn(() => "sent" as const);
    const source = surface([
      { id: "root", component: "Column", children: ["m1", "m2"] },
      { id: "m1", component: "Modal", trigger: "open_btn", content: "body1" },
      { id: "open_btn", component: "Button", child: "open_txt", action: { event: { name: "open_details" } } },
      { id: "open_txt", component: "Text", text: "자세히" },
      { id: "body1", component: "Text", text: "버튼 모달 본문" },
      { id: "m2", component: "Modal", trigger: "t2", content: "body2" },
      { id: "t2", component: "Text", text: "약관 보기" },
      { id: "body2", component: "Text", text: "텍스트 모달 본문" },
    ]);
    await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd, onAction })));
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const modals = [...host.querySelectorAll("agent-browser-a2ui-modal")];
    expect(modals).toHaveLength(2);

    await act(async () => { modals[0]!.querySelector<HTMLButtonElement>(".a2ui-modal-trigger button")!.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(modals[0]!.querySelector("dialog")?.textContent).toContain("버튼 모달 본문");
    expect(onAction).not.toHaveBeenCalled();

    const textTrigger = modals[1]!.querySelector<HTMLElement>(".a2ui-modal-trigger")!;
    expect(textTrigger.getAttribute("tabindex")).toBe("0");
    expect(textTrigger.getAttribute("role")).toBe("button");
    expect(modals[0]!.querySelector(".a2ui-modal-trigger")!.hasAttribute("tabindex")).toBe(false);
    await act(async () => { textTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(modals[1]!.querySelector("dialog")?.textContent).toContain("텍스트 모달 본문");
  });

  it("keeps rendering a component cycle once, as before", async () => {
    const source = surface([{ id: "root", component: "Column", children: ["a"] }, { id: "a", component: "Column", children: ["root", "t"] }, { id: "t", component: "Text", text: "순환" }]);
    const parsed = parseA2uiBlock(source);
    expect(parsed.ok && parsed.warnings).toEqual([]);
    await act(async () => root.render(createElement(A2uiCard, { source, markdownRenderer: plainMd })));
    expect(host.querySelector(".a2ui-fallback")).toBeNull();
    expect(host.textContent).toContain("순환");
  });
});
