import { MAX_GLOBAL_DEPTH } from "@a2ui/web_core/validation";
export { AGENT_BROWSER_CATALOG_ID } from "./action";

export const STANDARD_V1_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
export const V09_BASIC_CATALOG_ID = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";
export const V09_LEGACY_CATALOG_ID = "https://a2ui.org/specification/v0_9/basic_catalog.json";

export const MAX_PAYLOAD_BYTES = 120_000;
// Opaque values and message arrays also pass through library validation.
// Bound their width independently of the display limits on tables and lists.
export const MAX_ARRAY_ITEMS = 1024;
export const ARRAY_REJECTED_ERROR = `A2UI 배열의 항목 수가 상한(${MAX_ARRAY_ITEMS}개)을 넘어 카드를 표시하지 않습니다.`;
export const MAX_COMPONENTS_PER_SURFACE = 120;
export const MAX_TABLE_COLUMNS = 30;
export const MAX_TABLE_ROWS = 200;
export const MAX_KV_ITEMS = 50;
export const MAX_CHILDREN = 100;
/**
 * The library's own limit (`MAX_GLOBAL_DEPTH`, 50): the deepest component level below `root`, and the deepest
 * JSON nesting inside one message. `MessageProcessor` only enforces it under a `validationConfig`, which the card
 * does not use, so the parser enforces it here.
 */
export const A2UI_MAX_NESTING_DEPTH = MAX_GLOBAL_DEPTH;
export const MAX_INLINE_DEPTH = A2UI_MAX_NESTING_DEPTH;
export const DEPTH_TRUNCATED_WARNING = `컴포넌트 중첩 깊이가 상한(${A2UI_MAX_NESTING_DEPTH}단계)을 넘어 깊은 부분을 생략했습니다.`;
export const DEPTH_REJECTED_ERROR = `A2UI 데이터의 중첩 깊이가 상한(${A2UI_MAX_NESTING_DEPTH}단계)을 넘어 카드를 표시하지 않습니다.`;

export const UAX31_ID_RE = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u;
export const UAX31_START_RE = /^[\p{XID_Start}_]/u;

export const VALID_TONES = new Set(["neutral", "accent", "ai", "success", "warning", "danger"]);
export const TONE_ALIASES: Record<string, string> = {
  default: "neutral",
  gray: "neutral",
  grey: "neutral",
  muted: "neutral",
  secondary: "neutral",
  primary: "accent",
  info: "accent",
  blue: "accent",
  brand: "accent",
  purple: "ai",
  violet: "ai",
  mauve: "ai",
  green: "success",
  ok: "success",
  positive: "success",
  yellow: "warning",
  orange: "warning",
  amber: "warning",
  caution: "warning",
  red: "danger",
  error: "danger",
  destructive: "danger",
  negative: "danger",
};

export const VALID_JUSTIFY = new Set(["start", "center", "end", "spaceBetween", "spaceAround", "spaceEvenly", "stretch"]);
export const JUSTIFY_ALIASES: Record<string, string> = {
  "flex-start": "start",
  "flex-end": "end",
  left: "start",
  right: "end",
  "space-between": "spaceBetween",
  "space-around": "spaceAround",
  "space-evenly": "spaceEvenly",
  between: "spaceBetween",
  around: "spaceAround",
  evenly: "spaceEvenly",
};

export const VALID_ALIGN = new Set(["start", "center", "end", "stretch"]);
export const ALIGN_ALIASES: Record<string, string> = {
  "flex-start": "start",
  "flex-end": "end",
  top: "start",
  bottom: "end",
  left: "start",
  right: "end",
  middle: "center",
};

export const VALID_ICON_NAMES = new Set([
  "accountCircle", "add", "arrowBack", "arrowForward", "attachFile", "calendarToday", "call",
  "camera", "check", "close", "delete", "download", "edit", "event", "error", "fastForward",
  "favorite", "favoriteOff", "folder", "help", "home", "info", "locationOn", "lock", "lockOpen",
  "mail", "menu", "moreVert", "moreHoriz", "notificationsOff", "notifications", "pause", "payment",
  "person", "phone", "photo", "play", "print", "refresh", "rewind", "search", "send", "settings",
  "share", "shoppingCart", "skipNext", "skipPrevious", "star", "starHalf", "starOff", "stop",
  "upload", "visibility", "visibilityOff", "volumeDown", "volumeMute", "volumeOff", "volumeUp",
  "warning",
]);

export const ICON_ALIASES: Record<string, string> = {
  "check-circle": "check",
  checkcircle: "check",
  checkmark: "check",
  alert: "warning",
  "alert-triangle": "warning",
  "alert-circle": "error",
  link: "share",
  "external-link": "share",
  globe: "info",
  sparkles: "star",
  sparkle: "star",
  trash: "delete",
  plus: "add",
  x: "close",
  user: "person",
  chart: "info",
  table: "menu",
  clock: "event",
  calendar: "calendarToday",
  file: "folder",
};

export const COMPONENT_TYPE_ALIASES: Record<string, { target: string; preset?: Record<string, unknown> }> = {
  heading: { target: "Text", preset: { _headingPrefix: "### " } },
  header: { target: "Text", preset: { _headingPrefix: "### " } },
  title: { target: "Text", preset: { _headingPrefix: "### " } },
  h1: { target: "Text", preset: { _headingPrefix: "# " } },
  h2: { target: "Text", preset: { _headingPrefix: "## " } },
  h3: { target: "Text", preset: { _headingPrefix: "### " } },
  h4: { target: "Text", preset: { _headingPrefix: "#### " } },
  subtitle: { target: "Text", preset: { variant: "caption" } },
  description: { target: "Text", preset: { variant: "caption" } },
  caption: { target: "Text", preset: { variant: "caption" } },
  paragraph: { target: "Text" },
  markdown: { target: "Text" },
  label: { target: "Text" },
  alert: { target: "Callout" },
  callout: { target: "Callout" },
  banner: { target: "Callout" },
  codeblock: { target: "CodeBlock" },
  code: { target: "CodeBlock" },
  accordion: { target: "Accordion" },
  collapsible: { target: "Accordion" },
  timeline: { target: "Timeline" },
  comparison: { target: "Comparison" },
  compare: { target: "Comparison" },
  chart: { target: "Chart" },
  barchart: { target: "Chart", preset: { type: "bar" } },
  linechart: { target: "Chart", preset: { type: "line" } },
  piechart: { target: "Chart", preset: { type: "pie" } },
  sparkline: { target: "Chart", preset: { type: "sparkline" } },
  gauge: { target: "Gauge" },
  segmentedbar: { target: "SegmentedBar" },
  followupchips: { target: "FollowUpChips" },
  followups: { target: "FollowUpChips" },
  actionbar: { target: "ActionBar" },
  elementlink: { target: "ElementLink" },
  screenshotcompare: { target: "ScreenshotCompare" },
  vstack: { target: "Column" },
  stack: { target: "Column" },
  container: { target: "Column" },
  box: { target: "Column" },
  section: { target: "Column" },
  group: { target: "Column" },
  div: { target: "Column" },
  form: { target: "Column" },
  dashboard: { target: "Column" },
  panel: { target: "Column" },
  wrapper: { target: "Column" },
  layout: { target: "Column" },
  footer: { target: "Column" },
  summarycard: { target: "Card" },
  hstack: { target: "Row" },
  flex: { target: "Row" },
  grid: { target: "Row" },
  buttongroup: { target: "Row" },
  actions: { target: "Row" },
  actionbutton: { target: "Button" },
  separator: { target: "Divider" },
  spacer: { target: "Divider" },
  hr: { target: "Divider" },
  metric: { target: "StatCard" },
  metriccard: { target: "StatCard" },
  statscard: { target: "StatCard" },
  kpi: { target: "StatCard" },
  kpicard: { target: "StatCard" },
  stat: { target: "StatCard" },
  tag: { target: "Badge" },
  chip: { target: "Badge" },
  pill: { target: "Badge" },
  statusbadge: { target: "Badge" },
  table: { target: "DataTable" },
  keyvaluelist: { target: "KeyValue" },
  metadata: { target: "KeyValue" },
  link: { target: "TabLink" },
  progress: { target: "ProgressBar" },
  diff: { target: "DiffPreview" },
  artifact: { target: "ArtifactEmbed" },
  steps: { target: "StepList" },
  checklist: { target: "Checklist" },
  input: { target: "TextField" },
  textinput: { target: "TextField" },
  textarea: { target: "TextField", preset: { variant: "longText" } },
  checkbox: { target: "CheckBox" },
  select: { target: "ChoicePicker" },
  radiogroup: { target: "ChoicePicker", preset: { variant: "mutuallyExclusive" } },
  dropdown: { target: "ChoicePicker", preset: { variant: "mutuallyExclusive" } },
};

export const CUSTOM_COMPONENT_NAMES = new Set([
  "StatCard", "Badge", "KeyValue", "DataTable", "TabLink", "ProgressBar", "DiffPreview", "ArtifactEmbed", "StepList",
  "Chart", "Gauge", "SegmentedBar", "Callout", "Accordion", "CodeBlock", "Timeline", "Comparison", "Checklist",
  "FollowUpChips", "ActionBar", "ElementLink", "ScreenshotCompare",
]);
export const FORM_INPUT_COMPONENTS = new Set(["TextField", "CheckBox", "ChoicePicker", "Slider", "DateTimeInput"]);
export const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
export const CHECKABLE_COMPONENTS = new Set(["Button", "TextField", "CheckBox", "ChoicePicker", "Slider", "DateTimeInput"]);
export const STRICT_ALLOWED_KEYS: Record<string, Set<string>> = {
  Text: new Set(["text", "variant", "weight"]),
  Image: new Set(["url", "description", "fit", "variant", "weight"]),
  Icon: new Set(["name", "weight"]),
  Row: new Set(["children", "justify", "align", "weight"]),
  Column: new Set(["children", "justify", "align", "weight"]),
  List: new Set(["children", "direction", "align", "weight"]),
  Card: new Set(["child", "weight"]),
  Tabs: new Set(["tabs", "weight"]),
  Modal: new Set(["trigger", "content", "weight"]),
  Divider: new Set(["axis", "weight"]),
  Button: new Set(["child", "variant", "action", "weight", "@checks"]),
  TextField: new Set(["label", "value", "placeholder", "variant", "weight", "@checks"]),
  CheckBox: new Set(["label", "value", "weight", "@checks"]),
  ChoicePicker: new Set(["label", "variant", "options", "value", "displayStyle", "filterable", "weight", "@checks"]),
  Slider: new Set(["label", "min", "max", "value", "steps", "weight", "@checks"]),
  DateTimeInput: new Set(["value", "enableDate", "enableTime", "min", "max", "label", "weight", "@checks"]),
  StatCard: new Set(["label", "value", "delta", "caption", "tone", "weight"]),
  Badge: new Set(["text", "tone", "weight"]),
  KeyValue: new Set(["items", "weight"]),
  DataTable: new Set(["title", "columns", "rows", "searchable", "selectable", "actionLabel", "onSelectAction", "weight"]),
  TabLink: new Set(["title", "tabId", "url", "subtitle", "weight"]),
  ProgressBar: new Set(["label", "value", "max", "caption", "tone", "weight"]),
  DiffPreview: new Set(["title", "file", "additions", "deletions", "patch", "before", "after", "weight"]),
  ArtifactEmbed: new Set(["title", "kind", "mime", "url", "text", "filename", "caption", "weight"]),
  StepList: new Set(["title", "steps", "weight"]),
  Chart: new Set(["title", "type", "labels", "series", "unit", "caption", "weight"]),
  Gauge: new Set(["label", "value", "min", "max", "unit", "caption", "tone", "weight"]),
  SegmentedBar: new Set(["label", "parts", "unit", "weight"]),
  Callout: new Set(["title", "text", "tone", "weight"]),
  Accordion: new Set(["title", "items", "weight"]),
  CodeBlock: new Set(["title", "code", "language", "weight"]),
  Timeline: new Set(["title", "items", "weight"]),
  Comparison: new Set(["title", "leftLabel", "rightLabel", "rows", "weight"]),
  Checklist: new Set(["title", "items", "weight"]),
  FollowUpChips: new Set(["title", "prompts", "weight"]),
  ActionBar: new Set(["actions", "weight"]),
  ElementLink: new Set(["label", "subtitle", "tabId", "ref", "query", "url", "weight"]),
  ScreenshotCompare: new Set(["title", "before", "after", "frames", "weight"]),
};
export const KNOWN_COMPONENT_NAMES = new Set(Object.keys(STRICT_ALLOWED_KEYS));
export const ENVELOPE_KEYS = new Set(["id", "component"]);

