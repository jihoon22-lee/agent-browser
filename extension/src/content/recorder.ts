import { accessibleName, composedClosest, roleOf } from "./dom";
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

const byteLength = (value: string) => new TextEncoder().encode(value).length;

function slugVariable(raw: string, fallbackIdx: number): string {
  const cleaned = raw
    .replace(/[^\p{L}\p{N}_]+/gu, "_")
    .replace(/^_+|_+$/g, "");
  // Leave room for the uniqueness suffix within the Bridge's 64-byte cap.
  let result = "";
  for (const ch of cleaned) {
    if (result.length >= 28 || byteLength(result + ch) > 60) break;
    result += ch;
  }
  return result || `입력값_${fallbackIdx}`;
}

export function isSensitiveField(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    const type = (el.type || "").toLowerCase();
    if (type === "password") return true;
  }
  const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
  if (ac) {
    const tokens = ac.split(/\s+/).filter(Boolean);
    if (tokens.some(t => t === "one-time-code" || t.includes("password") || t.startsWith("cc-"))) {
      return true;
    }
  }
  // Detect CSS-masked text inputs (`-webkit-text-security: disc|circle|square`).
  try {
    const style = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
    const sec = style?.getPropertyValue?.("-webkit-text-security")?.trim().toLowerCase();
    if (sec && sec !== "none") return true;
  } catch { /* ignore */ }
  const attrs = [
    el.getAttribute("name"),
    el.getAttribute("id"),
    el.getAttribute("aria-label"),
    el.getAttribute("placeholder"),
    accessibleName(el, true),
  ]
    .filter(Boolean)
    .join(" ");
  return SENSITIVE_RE.test(attrs);
}

export function captureElementDescriptor(el: Element): ElementDescriptor {
  const recordCache = new Map();
  const role = roleOf(el);
  // excludeEditableValue = true guarantees user-entered secret text in textarea/contenteditable NEVER leaks into ev.name / step.find.
  const rawName =
    accessibleName(el, true).trim() ||
    (el.getAttribute("placeholder") ?? "").trim() ||
    (el.getAttribute("aria-label") ?? "").trim() ||
    (el.getAttribute("name") ?? "").trim();
  const name = clipText(rawName, 120);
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
  return JSON.stringify([desc.tag, id, name, desc.name, desc.context]);
}

function isEditableElement(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    return !["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden"].includes(
      (el.type || "text").toLowerCase(),
    );
  }
  return (el as HTMLElement).isContentEditable === true;
}

export function createRecorderSession(initialUrl: string, onEvent?: (event: RecordedEvent) => void) {
  const recorded: RecordedEvent[] = [];
  let currentUrl = initialUrl;
  let overflow = false;

  const push = (ev: RecordedEvent) => {
    if (overflow) return;
    if (recorded.length >= 200) overflow = true;
    else recorded.push(ev);
    onEvent?.({ ...ev });
  };

  return {
    recordClick(el: Element, url = currentUrl) {
      currentUrl = url;
      const desc = captureElementDescriptor(el);
      if (!desc.name) return;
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
      if (!desc.name) return;
      const sensitive = isSensitiveField(el);
      const rawValue =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ? el.value
          : (el as HTMLElement).isContentEditable
            ? (el.textContent ?? "")
            : "";
      const key = fieldIdentity(el, desc);
      // An oversized default must be supplied at execution time. A truncated
      // prefix would silently cause different data to be submitted.
      const safeValue = sensitive || rawValue.length > 1000 || byteLength(rawValue) > 1000 ? "" : rawValue;
      const last = recorded.at(-1);
      if (last && last.kind === "fill" && last.fieldKey === key && last.url === url) {
        last.at = Date.now();
        last.value = safeValue;
        last.sensitive = sensitive;
        onEvent?.({ ...last });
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
      if (!desc.name) return;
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
        context: desc?.context || undefined,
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
    overflowed: () => overflow,
    clear() {
      overflow = false;
      recorded.length = 0;
    },
  };
}

export function buildPlaybookMarkdown(
  steps: PlaybookStepDraft[],
  variables: PlaybookVariableDraft[] = [],
): string {
  const sensitiveNames = new Set(variables.filter(v => v.sensitive).map(v => v.name));
  return steps
    .map((step, idx) => {
      const n = idx + 1;
      if (step.tool === "navigate") return `${n}. 페이지 이동: ${step.url || ""}`;
      if (step.tool === "fill") {
        const varMatch = /^\{\{(.+)\}\}$/.exec((step.text ?? "").trim());
        const isSens = varMatch?.[1] ? sensitiveNames.has(varMatch[1].trim()) : false;
        return `${n}. '${step.find || "입력"}' 입력: ${step.text || ""}${isSens ? " (민감·실행 시 입력)" : ""}`;
      }
      if (step.tool === "select") {
        return `${n}. '${step.find || "선택"}' ${step.option ? `'${step.option}' 선택` : step.checked === false ? "해제" : "체크"}`;
      }
      if (step.tool === "press") return `${n}. ${step.key || "Enter"} 키 입력`;
      return `${n}. '${step.find || "요소"}' 클릭`;
    })
    .join("\n");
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

  let varCounter = 0;
  for (const ev of events) {
    const stepId = `step-${steps.length + 1}`;
    if (ev.kind === "navigate") {
      const cleanUrl = stripUrlQuery(ev.url);
      steps.push({ id: stepId, tool: "navigate", url: cleanUrl, highRisk: false });
      continue;
    }
    if (ev.kind === "fill") {
      if (!ev.name) continue;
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
        find: ev.name,
        role: ev.role,
        text: `{{${varName}}}`,
        context: ev.context,
        highRisk: false,
      });
      continue;
    }
    if (ev.kind === "select") {
      if (!ev.name) continue;
      steps.push({
        id: stepId,
        tool: "select",
        find: ev.name,
        role: ev.role,
        option: ev.option,
        checked: ev.checked,
        context: ev.context,
        highRisk: false,
      });
      continue;
    }
    if (ev.kind === "press") {
      const risk = classifyStepRisk({ tool: "press", find: ev.name });
      steps.push({
        id: stepId,
        tool: "press",
        find: ev.name || undefined,
        role: ev.role,
        context: ev.context,
        key: ev.key || "Enter",
        highRisk: risk !== null,
      });
      continue;
    }
    if (ev.kind === "click") {
      if (!ev.name) continue;
      const risk = classifyStepRisk({ tool: "click", find: ev.name });
      steps.push({
        id: stepId,
        tool: "click",
        find: ev.name,
        role: ev.role,
        context: ev.context,
        highRisk: risk !== null,
      });
    }
  }

  return {
    id: "",
    name: title.trim() || "녹화된 플레이북",
    description: `${steps.length}단계 시연 녹화 플레이북`,
    startUrl,
    urlPatterns,
    variables,
    steps,
    markdown: buildPlaybookMarkdown(steps, variables),
    allowUnattendedWrite: false,
  };
}

function realEventTarget(ev: Event): Element | null {
  if (typeof ev.composedPath === "function") {
    const first = ev.composedPath()[0];
    if (first instanceof Element) return first;
  }
  return ev.target instanceof Element ? ev.target : null;
}

/** Attaches capture-phase listeners (Shadow-DOM aware) to record live demonstrations until cleanup. */
export function attachDomRecorder(
  win: Window,
  emit: (event: RecordedEvent) => void,
): () => void {
  const session = createRecorderSession(win.location.href, emit);
  const recordFieldIfEditable = (target: Element | null) => {
    if (target && isEditableElement(target)) session.recordInput(target, win.location.href);
  };
  const onClick = (ev: Event) => {
    const raw = realEventTarget(ev);
    if (!raw) return;
    if (isEditableElement(raw) || raw instanceof HTMLSelectElement) return;
    if (raw instanceof HTMLInputElement && (raw.type === "checkbox" || raw.type === "radio")) return;
    const target =
      composedClosest(
        raw,
        "button,a,[role=button],[role=link],[role=tab],[role=menuitem],input[type=submit],input[type=button]",
      ) ?? raw;
    if (isEditableElement(target) || target instanceof HTMLSelectElement) return;
    if (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio")) return;
    session.recordClick(target, win.location.href);
  };
  const onChange = (ev: Event) => {
    const target = realEventTarget(ev);
    if (!target) return;
    if (target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio"))) {
      session.recordSelect(target, win.location.href);
      return;
    }
    recordFieldIfEditable(target);
  };
  const onBlur = (ev: Event) => {
    const target = realEventTarget(ev);
    if (target && (target as HTMLElement).isContentEditable) {
      recordFieldIfEditable(target);
    }
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key !== "Enter") return;
    const target = realEventTarget(ev);
    // Flush current editable input BEFORE recording Enter so Enter-submit never drops or reorders the fill.
    recordFieldIfEditable(target);
    session.recordKey(ev.key, target ?? undefined, win.location.href);
  };

  win.document.addEventListener("click", onClick, true);
  win.document.addEventListener("change", onChange, true);
  win.document.addEventListener("blur", onBlur, true);
  win.document.addEventListener("keydown", onKeyDown, true);
  return () => {
    win.document.removeEventListener("click", onClick, true);
    win.document.removeEventListener("change", onChange, true);
    win.document.removeEventListener("blur", onBlur, true);
    win.document.removeEventListener("keydown", onKeyDown, true);
  };
}
