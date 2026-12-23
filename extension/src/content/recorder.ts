import { accessibleName, roleOf } from "./dom";
import { classifyStepRisk } from "./hitl-detect";
import { recordText } from "./record-context";
import { clipText } from "./text";

export type ElementDescriptor = {
  role: string;
  name: string;
  context: string;
  tag: string;
};

export type RecordedEvent = {
  at: number;
  kind: "click" | "fill" | "select" | "press" | "navigate";
  url: string;
  role?: string;
  name?: string;
  context?: string;
  value?: string;
  option?: string;
  checked?: boolean;
  key?: string;
  sensitive?: boolean;
  fieldKey?: string;
};

export type PlaybookVariableDraft = {
  name: string;
  label: string;
  defaultValue: string;
  required: boolean;
  sensitive: boolean;
};

export type PlaybookStepDraft = {
  id: string;
  tool: string;
  find?: string;
  role?: string;
  text?: string;
  option?: string;
  checked?: boolean;
  key?: string;
  url?: string;
  context?: string;
  highRisk: boolean;
};

export type PlaybookDraft = {
  id: string;
  name: string;
  description: string;
  startUrl: string;
  urlPatterns: string[];
  variables: PlaybookVariableDraft[];
  steps: PlaybookStepDraft[];
  markdown: string;
  allowUnattendedWrite: boolean;
};

const SENSITIVE_RE =
  /(?:password|passwd|pwd|secret|token|otp|pin|cvv|cvc|passcode|비밀번호|패스워드|인증번호|인증코드|보안코드)/i;

function stripUrlQuery(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
  } catch { /* ignore */ }
  return raw.slice(0, 500);
}

function deriveUrlPattern(raw: string): string {
  const clean = stripUrlQuery(raw);
  if (!clean.startsWith("http://") && !clean.startsWith("https://")) return "";
  return clean.endsWith("*") ? clean : `${clean}*`;
}

function slugVariable(raw: string, fallbackIdx: number): string {
  const cleaned = raw
    .replace(/[^\p{L}\p{N}_]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 28);
  return cleaned || `입력값_${fallbackIdx}`;
}

export function isSensitiveField(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    const type = (el.type || "").toLowerCase();
    if (type === "password") return true;
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    if (
      ac.includes("one-time-code") ||
      ac.includes("password") ||
      ac.startsWith("cc-")
    ) {
      return true;
    }
  }
  const attrs = [
    el.getAttribute("name"),
    el.getAttribute("id"),
    el.getAttribute("aria-label"),
    el.getAttribute("placeholder"),
    accessibleName(el),
  ]
    .filter(Boolean)
    .join(" ");
  return SENSITIVE_RE.test(attrs);
}

export function captureElementDescriptor(el: Element): ElementDescriptor {
  const recordCache = new Map();
  const role = roleOf(el);
  const name = clipText(accessibleName(el).trim(), 120);
  const context = clipText(recordText(el, recordCache).trim(), 180);
  return {
    role,
    name,
    context,
    tag: el.tagName.toLowerCase(),
  };
}

function fieldIdentity(el: Element, desc: ElementDescriptor): string {
  const id = el.getAttribute("id") || "";
  const name = el.getAttribute("name") || "";
  return `${desc.tag}|${id}|${name}|${desc.name}`;
}

export function createRecorderSession(initialUrl: string) {
  const recorded: RecordedEvent[] = [];
  let currentUrl = initialUrl;

  const push = (ev: RecordedEvent) => {
    if (recorded.length >= 200) recorded.shift();
    recorded.push(ev);
  };

  return {
    recordClick(el: Element, url = currentUrl) {
      currentUrl = url;
      const desc = captureElementDescriptor(el);
      if (!desc.name && !desc.context) return;
      push({
        at: Date.now(),
        kind: "click",
        url,
        role: desc.role,
        name: desc.name,
        context: desc.context || undefined,
      });
    },
    recordInput(el: Element, url = currentUrl) {
      currentUrl = url;
      const desc = captureElementDescriptor(el);
      const sensitive = isSensitiveField(el);
      const rawValue =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ? el.value
          : (el as HTMLElement).isContentEditable
            ? (el.textContent ?? "")
            : "";
      const key = fieldIdentity(el, desc);
      const safeValue = sensitive ? "" : clipText(rawValue, 500);
      const last = recorded.at(-1);
      if (last && last.kind === "fill" && last.fieldKey === key && last.url === url) {
        last.at = Date.now();
        last.value = safeValue;
        last.sensitive = sensitive;
        return;
      }
      push({
        at: Date.now(),
        kind: "fill",
        url,
        role: desc.role,
        name: desc.name,
        context: desc.context || undefined,
        value: safeValue,
        sensitive,
        fieldKey: key,
      });
    },
    recordSelect(el: Element, url = currentUrl) {
      currentUrl = url;
      const desc = captureElementDescriptor(el);
      if (el instanceof HTMLSelectElement) {
        const opt = el.selectedOptions[0];
        const label = (opt?.textContent || opt?.value || "").trim();
        push({
          at: Date.now(),
          kind: "select",
          url,
          role: desc.role,
          name: desc.name,
          context: desc.context || undefined,
          option: clipText(label, 120),
        });
      } else if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
        push({
          at: Date.now(),
          kind: "select",
          url,
          role: desc.role,
          name: desc.name,
          context: desc.context || undefined,
          checked: el.checked,
        });
      }
    },
    recordKey(key: string, el?: Element, url = currentUrl) {
      if (!["Enter", "Tab", "Escape"].includes(key)) return;
      currentUrl = url;
      const desc = el ? captureElementDescriptor(el) : undefined;
      push({
        at: Date.now(),
        kind: "press",
        url,
        role: desc?.role,
        name: desc?.name || undefined,
        key,
      });
    },
    recordNavigate(url: string) {
      if (!url || url === currentUrl) return;
      currentUrl = url;
      push({ at: Date.now(), kind: "navigate", url });
    },
    events(): RecordedEvent[] {
      return recorded.map(e => ({ ...e }));
    },
    clear() {
      recorded.length = 0;
    },
  };
}

export function buildPlaybookDraftFromEvents(
  title: string,
  events: RecordedEvent[],
): PlaybookDraft {
  const firstUrl = events.find(e => e.url)?.url ?? "";
  const startUrl = stripUrlQuery(firstUrl);
  const pattern = deriveUrlPattern(firstUrl);
  const urlPatterns = pattern ? [pattern] : [];
  const variables: PlaybookVariableDraft[] = [];
  const usedVars = new Set<string>();
  const steps: PlaybookStepDraft[] = [];
  const mdLines: string[] = [];

  let varCounter = 0;
  for (const ev of events) {
    const stepId = `step-${steps.length + 1}`;
    if (ev.kind === "navigate") {
      const cleanUrl = stripUrlQuery(ev.url);
      steps.push({ id: stepId, tool: "navigate", url: cleanUrl, highRisk: false });
      mdLines.push(`${steps.length}. 페이지 이동: ${cleanUrl}`);
      continue;
    }
    if (ev.kind === "fill") {
      varCounter += 1;
      const baseName = ev.sensitive
        ? "비밀번호"
        : slugVariable(ev.name || `입력_${varCounter}`, varCounter);
      let varName = baseName;
      let suffix = 2;
      while (usedVars.has(varName)) {
        varName = `${baseName}_${suffix++}`;
      }
      usedVars.add(varName);
      variables.push({
        name: varName,
        label: ev.name || varName,
        defaultValue: ev.sensitive ? "" : (ev.value ?? ""),
        required: true,
        sensitive: ev.sensitive === true,
      });
      steps.push({
        id: stepId,
        tool: "fill",
        find: ev.name || undefined,
        role: ev.role,
        text: `{{${varName}}}`,
        context: ev.context,
        highRisk: false,
      });
      mdLines.push(
        `${steps.length}. '${ev.name || varName}' 입력: {{${varName}}}${ev.sensitive ? " (민감·실행 시 입력)" : ""}`,
      );
      continue;
    }
    if (ev.kind === "select") {
      steps.push({
        id: stepId,
        tool: "select",
        find: ev.name || undefined,
        role: ev.role,
        option: ev.option,
        checked: ev.checked,
        context: ev.context,
        highRisk: false,
      });
      mdLines.push(
        `${steps.length}. '${ev.name || "선택"}' ${ev.option ? `'${ev.option}' 선택` : ev.checked ? "체크" : "해제"}`,
      );
      continue;
    }
    if (ev.kind === "press") {
      const risk = classifyStepRisk({ tool: "press", find: ev.name });
      steps.push({
        id: stepId,
        tool: "press",
        find: ev.name || undefined,
        key: ev.key || "Enter",
        highRisk: risk !== null,
      });
      mdLines.push(`${steps.length}. ${ev.key || "Enter"} 키 입력`);
      continue;
    }
    if (ev.kind === "click") {
      const risk = classifyStepRisk({ tool: "click", find: ev.name });
      steps.push({
        id: stepId,
        tool: "click",
        find: ev.name || undefined,
        role: ev.role,
        context: ev.context,
        highRisk: risk !== null,
      });
      mdLines.push(`${steps.length}. '${ev.name || "요소"}' 클릭`);
    }
  }

  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const id = slug || `pb-${Date.now().toString(36)}`;

  return {
    id,
    name: title.trim() || "녹화된 플레이북",
    description: `${steps.length}단계 시연 녹화 플레이북`,
    startUrl,
    urlPatterns,
    variables,
    steps,
    markdown: mdLines.join("\n"),
    allowUnattendedWrite: false,
  };
}

/** Attaches capture-phase listeners to record live demonstrations in a tab until cleanup is called. */
export function attachDomRecorder(
  win: Window,
  emit: (event: RecordedEvent) => void,
): () => void {
  const session = createRecorderSession(win.location.href);
  const flushLatest = () => {
    const all = session.events();
    const last = all.at(-1);
    if (last) emit(last);
  };
  const onClick = (ev: Event) => {
    const target = ev.target instanceof Element ? ev.target.closest("button,a,[role=button],[role=link],[role=tab],[role=menuitem],input[type=submit],input[type=button]") ?? ev.target : null;
    if (!(target instanceof Element)) return;
    if (target instanceof HTMLInputElement && ["text", "search", "email", "url", "tel", "number", "password"].includes(target.type)) return;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
    if (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio")) return;
    const before = session.events().length;
    session.recordClick(target, win.location.href);
    if (session.events().length > before) flushLatest();
  };
  const onChange = (ev: Event) => {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    if (target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio"))) {
      session.recordSelect(target, win.location.href);
      flushLatest();
      return;
    }
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      session.recordInput(target, win.location.href);
      flushLatest();
    }
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key !== "Enter") return;
    const target = ev.target instanceof Element ? ev.target : undefined;
    session.recordKey(ev.key, target, win.location.href);
    flushLatest();
  };

  win.document.addEventListener("click", onClick, true);
  win.document.addEventListener("change", onChange, true);
  win.document.addEventListener("keydown", onKeyDown, true);
  return () => {
    win.document.removeEventListener("click", onClick, true);
    win.document.removeEventListener("change", onChange, true);
    win.document.removeEventListener("keydown", onKeyDown, true);
  };
}
