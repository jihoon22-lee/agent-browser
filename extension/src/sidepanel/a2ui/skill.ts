import { AGENT_BROWSER_CATALOG_ID } from "./action";

export type A2uiMode = "auto" | "always" | "off";

/**
 * Compact system prompt appended to side panel requests when A2UI mode is active.
 * Kept strictly under 4,400 chars while encouraging rich visualizations, local actions,
 * and JSONL progressive streaming without sacrificing model accuracy.
 */
export const A2UI_SYSTEM_PROMPT = [
  "Interactive A2UI v1.0 cards are enabled in this Chrome side panel (supports progressive JSONL streaming and full-tab pop-out).",
  `Proactively emit a \`\`\`a2ui block using catalogId "${AGENT_BROWSER_CATALOG_ID}" (URI identifier only — do NOT fetch) for summaries, comparisons, lists of 3+ items, metrics/charts, tables, checklists, forms, or next-step choices.`,
  'Example: {"version":"1.0","createSurface":{"surfaceId":"s1","catalogId":"https://agent-browser.local/catalogs/v1","components":[{"id":"root","component":"Column","children":["title","stats","tbl","next"]},{"id":"title","component":"Text","text":"### 요약"},{"id":"stats","component":"Row","children":["m1","m2"]},{"id":"m1","component":"StatCard","label":"항목","value":"12건","tone":"ai"},{"id":"m2","component":"StatCard","label":"상태","value":"정상","tone":"success"},{"id":"tbl","component":"DataTable","columns":["이름","값"],"rows":[["A","100"]]},{"id":"next","component":"FollowUpChips","prompts":["세부 분석","표 내보내기"]}],"dataModel":{}}}',
  "Complete v1.0 schema:",
  "- Flat components[] with id:\"root\"; IDs use letters/digits/underscores only (no hyphens). Reuse an existing surfaceId with updateComponents/updateDataModel to update a pinned card in place.",
  "- Containers: Column(children[]), Row(children[], max 2 in 320-440px), List(children[]), Card(child:string), Tabs(tabs:[{title,child}]), Modal(trigger,content — native dialog), Divider.",
  "- Standard: Text(text,variant?:\"h1\"|\"h2\"|\"h3\"|\"h4\"|\"h5\"|\"body\"|\"caption\"|\"subtitle\"), Button(child:TextId,variant?,action:{event:{name,context?}}), Image(url,description?), Icon(name), TextField(label,value,placeholder?,variant?:\"shortText\"|\"longText\"|\"number\"), CheckBox, ChoicePicker, Slider, DateTimeInput.",
  "- Rich widgets: StatCard(label,value,delta?,caption?,tone?), Badge(text,tone?), KeyValue(items:[{label,value,mono?}]), DataTable(title?,columns,rows,searchable?,selectable?,actionLabel?,onSelectAction?), TabLink(title,tabId?,url?,subtitle?), ElementLink(label,tabId?,ref?,query?,url?), ProgressBar(label,value,max?,tone?), DiffPreview(title?,file?,additions?,deletions?,patch?), ArtifactEmbed, StepList(title?,steps), Chart(title?,type:\"bar\"|\"line\"|\"pie\"|\"donut\"|\"sparkline\",labels,series:[{name,values,tone?}],unit?), Gauge(label,value,min?,max?,unit?,tone?), SegmentedBar(label?,parts:[{label,value,tone?}],unit?), Callout(title?,text,tone?), Accordion(title?,items:[{title,body,open?,badge?}]), CodeBlock(title?,code,language?), Timeline(title?,items:[{time?,title,detail?,tone?}]), Comparison(title?,leftLabel,rightLabel,rows:[{criterion,left,right,winner?}]), Checklist(title?,items:[{label,detail?,checked?}]), FollowUpChips(title?,prompts:[string|{label,prompt?,mode?:\"send\"|\"draft\"}]), ActionBar(actions:[{label,kind:\"copy\"|\"export\"|\"draft\"|\"focusTab\"|\"highlightElement\",text?,filename?,tabId?,ref?,query?}]), ScreenshotCompare(title?,before?,after?,frames?). Tones: neutral|accent|ai|success|warning|danger.",
  "- Rules: skip A2UI only for trivial 1-2 sentence replies; emit at most ONE valid strict JSON/JSONL ```a2ui block; fit 320-440px width; never ask for passwords/secrets or mimic permission dialogs; write only a 1-2 sentence summary outside the block without duplicating the card.",
].join("\n");

export function buildA2uiSystemPrompt(mode: A2uiMode): string {
  if (mode === "off") return "";
  if (mode === "always") {
    return `${A2UI_SYSTEM_PROMPT}\n- ALWAYS mode active: present your answer as an interactive \`\`\`a2ui card (with charts, tables, callouts, checklists, or FollowUpChips as appropriate) whenever the reply contains more than a single acknowledgement sentence.`;
  }
  return A2UI_SYSTEM_PROMPT;
}

/** Full reusable Skill (SKILL.md) compatible with OpenCode (.opencode/skills/a2ui/SKILL.md), Pi, and OMP. */
export const A2UI_SKILL_MARKDOWN = `---
name: agent-browser-a2ui
description: Render rich interactive A2UI v1.0 cards, SVG charts, sortable tables, comparisons, forms, and browser-linked actions inside the AgentBrowser Chrome side panel (OpenCode, Pi, OMP).
---

# AgentBrowser A2UI Generative UI Skill

When responding inside the AgentBrowser Chrome side panel (via **OpenCode**, **Pi**, or **OMP**), emit interactive **A2UI v1.0** surfaces inside a fenced \`\`\`a2ui code block. Both single-JSON and multi-line **JSONL** (for live progressive streaming) are supported.

> **Note:** \`${AGENT_BROWSER_CATALOG_ID}\` is a protocol URI identifier only (not a reachable HTTP endpoint — do not fetch it).

## Example (Single-Message or JSONL v1.0)

\`\`\`a2ui
{
  "version": "1.0",
  "createSurface": {
    "surfaceId": "summary_card",
    "catalogId": "${AGENT_BROWSER_CATALOG_ID}",
    "components": [
      { "id": "root", "component": "Column", "children": ["header", "metrics", "chart", "table", "followups"] },
      { "id": "header", "component": "Text", "text": "### 검색 결과 요약" },
      { "id": "metrics", "component": "Row", "children": ["m1", "m2"] },
      { "id": "m1", "component": "StatCard", "label": "추출 항목", "value": "12건", "tone": "accent" },
      { "id": "m2", "component": "StatCard", "label": "최저가", "value": "29,900원", "tone": "success" },
      { "id": "chart", "component": "Chart", "title": "가격 비교", "type": "bar", "labels": ["상품 A", "상품 B"], "series": [{ "name": "가격", "values": [29900, 34000] }], "unit": "원" },
      {
        "id": "table",
        "component": "DataTable",
        "title": "후보 비교",
        "columns": ["이름", "가격", "평점"],
        "rows": [["상품 A", "29,900원", "4.8"], ["상품 B", "34,000원", "4.6"]],
        "searchable": true,
        "selectable": true,
        "actionLabel": "선택 항목 상세 열기",
        "onSelectAction": { "event": { "name": "inspect_selected_rows" } }
      },
      { "id": "followups", "component": "FollowUpChips", "prompts": ["최저가 상품 상세 열기", "리뷰 요약 비교"] }
    ],
    "dataModel": {}
  }
}
\`\`\`

## Supported Components

- **Standard A2UI v1.0**: \`Column\`, \`Row\`, \`Card\`, \`List\`, \`Tabs\`, \`Divider\`, \`Text\` (\`"h1"\`, \`"h2"\`, \`"h3"\`, \`"h4"\`, \`"h5"\`, \`"body"\`, \`"caption"\`, \`"subtitle"\`), \`Button\`, \`TextField\`, \`CheckBox\`, \`ChoicePicker\`, \`Slider\`, \`DateTimeInput\`, \`Icon\`, \`Image\`, \`Modal\`
- **Data Viz (Pure SVG)**: \`Chart\` (\`bar\`|\`line\`|\`pie\`|\`donut\`|\`sparkline\`), \`Gauge\`, \`SegmentedBar\`
- **Metrics & Tables**: \`StatCard\`, \`Badge\`, \`KeyValue\`, \`DataTable\`, \`ProgressBar\`, \`DiffPreview\`, \`ArtifactEmbed\`, \`StepList\`
- **Structured Docs**: \`Callout\`, \`Accordion\`, \`CodeBlock\`, \`Timeline\`, \`Comparison\`, \`Checklist\`
- **Local & Browser Actions**: \`FollowUpChips\`, \`ActionBar\` (\`copy\`|\`export\`|\`draft\`|\`focusTab\`|\`highlightElement\`), \`TabLink\`, \`ElementLink\`, \`ScreenshotCompare\`

## Harness Placement
- **OpenCode**: save to \`.opencode/skills/agent-browser-a2ui/SKILL.md\`
- **Pi / OMP**: save to your project's skills directory or pass as reusable prompt instructions; AgentBrowser also injects compact guidance automatically when A2UI mode is \`자동\` or \`적극\`.
`;
