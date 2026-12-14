import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { preloadA2uiCard, SafeMarkdown } from "../src/sidepanel/SafeMarkdown";
it("renders markdown without executing raw HTML or javascript links", () => {
  const html = renderToStaticMarkup(createElement(SafeMarkdown, { text: "# 제목\n\n## 부제목\n\n**굵게** [링크](https://example.test) [위험](javascript:alert(1))\n<script>alert(1)</script>\n\n```js\nconst x = '<img onerror=alert(1)>';\n```" }));
  expect(html).toContain("<h3"); expect(html).toContain("<h4"); expect(html).toContain("<strong>"); expect(html).toContain("<pre>");
  expect(html).not.toContain("<script>"); expect(html).not.toContain('href="javascript:'); expect(html).not.toContain("<img");
});
it("supports parentheses in URLs, nested inline formatting, separate lists, and merged blockquotes", () => {
  const html = renderToStaticMarkup(createElement(SafeMarkdown, {
    text: "[Wiki](https://en.wikipedia.org/wiki/A_(b))\n\n**bold with `code`**\n\n- bullet\n1. ordered\n\n> line 1\n> line 2",
  }));
  expect(html).toContain('href="https://en.wikipedia.org/wiki/A_(b)"');
  expect(html).toContain("<strong>bold with <code>code</code></strong>");
  expect(html).toContain("<ul><li>bullet</li></ul><ol><li>ordered</li></ol>");
  expect(html.match(/<blockquote>/g)).toHaveLength(1);
});
it("parses unclosed long markdown links in linear time without backtracking and supports escaped italics", () => {
  const start = performance.now();
  const unclosed = `[Docs](https://example.com/${"a".repeat(80)}`;
  const html = renderToStaticMarkup(createElement(SafeMarkdown, { text: unclosed }));
  expect(performance.now() - start).toBeLessThan(200);
  expect(html).toContain("[Docs](https://example.com/");
  const italic = renderToStaticMarkup(createElement(SafeMarkdown, { text: "*hello \\* world*" }));
  expect(italic).toContain("<em>hello \\* world</em>");
});
it("parses indented fenced code blocks cleanly", () => {
  const html = renderToStaticMarkup(createElement(SafeMarkdown, { text: "  ```json\n  {\"ok\":true}\n  ```" }));
  expect(html).toContain("code-block");
  expect(html).toContain("&quot;ok&quot;:true");
});
it("handles 4-backtick a2ui fences, a2ui info strings, unclosed non-streaming fences, hr, pipe-less tables, and strikethrough", async () => {
  await preloadA2uiCard();
  const fourTick = '````a2ui json\n{"version":"1.0","createSurface":{"surfaceId":"s1","components":[{"id":"root","component":"Text","text":"hello"}]}}\n````';
  const html4 = renderToStaticMarkup(createElement(SafeMarkdown, { text: fourTick, enableA2ui: true }));
  expect(html4).toContain("a2ui-shell");
  expect(html4).not.toContain("code-block");

  // Unclosed a2ui fence when isStreaming=false should NOT stay stuck on "구성 중…"
  const unclosed = '```a2ui\n{"version":"1.0","createSurface":{"surfaceId":"s2","components":[{"id":"root","component":"Text","text":"done"}]}}';
  const htmlUnclosedDone = renderToStaticMarkup(createElement(SafeMarkdown, { text: unclosed, enableA2ui: true, isStreaming: false }));
  expect(htmlUnclosedDone).not.toContain("구성 중…");
  const htmlUnclosedStreaming = renderToStaticMarkup(createElement(SafeMarkdown, { text: unclosed, enableA2ui: true, isStreaming: true }));
  expect(htmlUnclosedStreaming).toContain("구성 중…");

  // Horizontal rule, pipe-less table, strikethrough, and merged paragraph lines
  const rich = "첫 줄\n둘째 줄\n\n---\n\n이름 | 값\n--- | ---\nA | ~~옛값~~ __새값__";
  const richHtml = renderToStaticMarkup(createElement(SafeMarkdown, { text: rich }));
  expect(richHtml).toContain("<hr");
  expect(richHtml).toContain("<table>");
  expect(richHtml).toContain("<del>옛값</del>");
  expect(richHtml).toContain("<strong>새값</strong>");
  expect(richHtml).toContain("첫 줄<br/>둘째 줄");
});

it("keeps ordered list numbers across blank lines and blocks placed between the items", () => {
  const loose = renderToStaticMarkup(createElement(SafeMarkdown, { text: "1. 하나\n\n2. 둘\n\n3. 셋" }));
  expect(loose).toContain("<ol><li>하나</li><li>둘</li><li>셋</li></ol>");
  const split = renderToStaticMarkup(createElement(SafeMarkdown, { text: "1. 설치\n\n```sh\nrun\n```\n\n2. 실행\n3. 확인" }));
  expect(split).toContain("<ol><li>설치</li></ol>");
  expect(split).toContain('<ol start="2"><li>실행</li><li>확인</li></ol>');
  const bullets = renderToStaticMarkup(createElement(SafeMarkdown, { text: "- 가\n\n- 나\n\n문단" }));
  expect(bullets).toContain("<ul><li>가</li><li>나</li></ul><p>문단</p>");
  // A number too large to be a list position is not passed to the browser.
  expect(renderToStaticMarkup(createElement(SafeMarkdown, { text: "12345678901. 항목" }))).toContain("<ol><li>항목</li></ol>");
});

it("closes an a2ui fence by fence syntax alone, even after a line with an odd number of quotes", () => {
  const unbalanced = '```a2ui\n{"version":"1.0","createSurface":{"surfaceId":"s","components":[{"id":"root","component":"Text","text":"5" 화면"}]}}\n```\n\n뒤 문단';
  const html = renderToStaticMarkup(createElement(SafeMarkdown, { text: unbalanced, enableA2ui: true, isStreaming: true }));
  expect(html).not.toContain("구성 중…");
  expect(html).toContain("<p>뒤 문단</p>");
  // The closing fence at the end of a JSON line is found even when that line's quotes do not balance.
  const inlineClose = '```a2ui\n{"version":"1.0","createSurface":{"surfaceId":"s","components":[{"id":"root","component":"Text","text":"a \\"b"}]}}\n{"note": "\\"}```\n\n다음 문단';
  const inline = renderToStaticMarkup(createElement(SafeMarkdown, { text: inlineClose, enableA2ui: true, isStreaming: true }));
  expect(inline).not.toContain("구성 중…");
  expect(inline).toContain("<p>다음 문단</p>");
});
