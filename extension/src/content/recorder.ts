import sensitiveFields from "../../../protocol/sensitive-fields.json";
import { accessibleName, composedClosest, roleOf } from "./dom";
import { controlRisk } from "./action-risk";
import { classifyStepRisk, isOtpField } from "./hitl-detect";
import { recordText } from "./record-context";
import { clipText } from "./text";
import type { Playbook, PlaybookStep, PlaybookVariable } from "../sidepanel/automation-types";

export type ElementDescriptor = {
  role: string;
  name: string;
  context: string;
  tag: string;
};

export type RecordedEvent = {
  at: number;
  kind: "click" | "hover" | "fill" | "select" | "press" | "navigate";
  url: string;
  role?: string;
  name?: string;
  context?: string;
  value?: string;
  option?: string;
  checked?: boolean;
  key?: string;
  sensitive?: boolean;
  highRisk?: boolean;
  fieldKey?: string;
  inIframe?: boolean;
};

export type PlaybookVariableDraft = PlaybookVariable;
export type PlaybookStepDraft = PlaybookStep;
/** A playbook that has not been saved yet; without an id it becomes a new one. */
export type PlaybookDraft = Omit<Playbook, "riskRules" | "createdAt" | "updatedAt">;

const NEUTRAL = new RegExp(sensitiveFields.neutral.join("|"), "g");
/** Short names are identifier components, not letters inside shipping or grouping. */
export function sensitiveName(value: string | null) {
  if (!value) return false;
  const compact = value.toLowerCase().replace(/[\s_-]+/g, "").replace(NEUTRAL, "");
  if (sensitiveFields.phrases.some(phrase => compact.includes(phrase))) return true;
  return value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase().split(/[^a-z]+/).some(part => sensitiveFields.tokens.includes(part));
}

function stripUrlQuery(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
  } catch { /* ignore */ }
  return raw.slice(0, 500);
}

export function deriveUrlPattern(raw: string): string {
  const clean = stripUrlQuery(raw);
  if (!clean.startsWith("http://") && !clean.startsWith("https://")) return "";
  return clean.endsWith("*") ? clean : `${clean}*`;
}

const byteLength = (value: string) => new TextEncoder().encode(value).length;

export function slugVariable(raw: string, fallbackIdx: number): string {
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
    if (type === "password" || isOtpField(el)) return true;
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
  ];
  return attrs.some(sensitiveName);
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
    recordClick(el: Element, url = currentUrl, inIframe = false) {
      currentUrl = url;
      const desc = captureElementDescriptor(el);
      if (!desc.name) return;
      push({
        at: Date.now(),
        kind: "click",
        ...(controlRisk(el) ? { highRisk: true } : {}),
        url,
        role: desc.role,
        name: desc.name,
        context: desc.context || undefined,
        ...(inIframe ? { inIframe: true } : {}),
      });
    },
    recordHover(el: Element, url = currentUrl, inIframe = false) {
      currentUrl = url;
      const desc = captureElementDescriptor(el);
      if (!desc.name) return;
      const last = recorded.at(-1);
      if (last && last.kind === "hover" && last.name === desc.name && last.url === url) return;
      push({
        at: Date.now(),
        kind: "hover",
        url,
        role: desc.role,
        name: desc.name,
        context: desc.context || undefined,
        ...(inIframe ? { inIframe: true } : {}),
      });
    },
    recordInput(el: Element, url = currentUrl, protectedEdit = false) {
      currentUrl = url;
      const desc = captureElementDescriptor(el);
      if (!desc.name) return;
      const sensitive = protectedEdit || isSensitiveField(el);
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
      if (step.tool === "extract") return `${n}. ${step.kind === "table" ? "표" : step.kind === "selection" ? "선택한 부분" : "본문"} 읽기`;
      if (step.tool === "scroll") return `${n}. 화면 스크롤(${step.direction || "down"})`;
      if (step.tool === "wait") return `${n}. 화면이 준비될 때까지 기다리기`;
      if (step.tool === "snapshot") return `${n}. 화면 확인`;
      if (step.tool === "click" && step.mode === "hover") return `${n}. '${step.find || "메뉴"}' 마우스 올리기(hover)`;
      return `${n}. '${step.find || "요소"}' 클릭${step.optional ? " (선택)" : ""}`;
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
      const sensitive = ev.sensitive === true || sensitiveName(ev.name ?? "") || sensitiveName(varName);
      variables.push({
        name: varName,
        label: ev.name || varName,
        defaultValue: sensitive ? "" : (ev.value ?? ""),
        required: true,
        sensitive,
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
      const risk = classifyStepRisk({ tool: "press", find: ev.name, key: ev.key, role: ev.role });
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
    if (ev.kind === "hover") {
      if (!ev.name) continue;
      steps.push({
        id: stepId,
        tool: "click",
        mode: "hover",
        find: ev.name,
        role: ev.role,
        context: ev.context,
        highRisk: false,
      });
      continue;
    }
    if (ev.kind === "click") {
      if (!ev.name) continue;
      const risk = classifyStepRisk({ tool: "click", find: ev.name, role: ev.role, highRisk: ev.highRisk });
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

  // Auto-suggest waitFor on click/press steps that triggered a URL transition or delayed element appearance.
  for (let i = 0; i + 1 < events.length; i++) {
    const curEv = events[i]!;
    const nextEv = events[i + 1]!;
    const curStep = steps[i];
    if (!curStep || !["click", "press"].includes(curStep.tool) || curStep.mode === "hover") continue;
    if (nextEv.url && curEv.url && stripUrlQuery(nextEv.url) !== stripUrlQuery(curEv.url)) {
      try {
        const nextPath = new URL(nextEv.url).pathname;
        if (nextPath && nextPath !== "/") {
          curStep.waitFor = { urlIncludes: nextPath, timeoutMs: 8000 };
        }
      } catch { /* ignore */ }
    } else if (nextEv.name && nextEv.at - curEv.at >= 350 && nextEv.name !== curEv.name) {
      curStep.waitFor = { element: nextEv.name, timeoutMs: 5000 };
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

/** Attaches capture-phase listeners (Shadow-DOM + same-origin iframe + hover-menu aware) until cleanup. */
export function attachDomRecorder(
  win: Window,
  emit: (event: RecordedEvent) => void,
): () => RecordedEvent | undefined {
  const session = createRecorderSession(win.location.href, emit);
  // The final field can remain focused until Stop. Track only its identity
  // and sensitivity while typing. The value is read once at commit or stop.
  let dirty: { element: Element; sensitive: boolean } | undefined;
  const cleanups: Array<() => void> = [];
  const attachedDocs = new WeakSet<Document>();
  let lastHover: { el: Element; at: number; url: string; inIframe: boolean } | null = null;

  const attachToDocument = (doc: Document, inIframe: boolean) => {
    if (attachedDocs.has(doc)) return;
    attachedDocs.add(doc);
    const currentHref = () => {
      try { return win.location.href; } catch { return ""; }
    };
    const onInput = (event: Event) => {
      const element = realEventTarget(event);
      if (element && isEditableElement(element) && dirty?.element !== element)
        dirty = {element, sensitive:isSensitiveField(element)};
    };
    const recordFieldIfEditable = (target: Element | null) => {
      if (!target || !isEditableElement(target)) return;
      session.recordInput(target, currentHref(), dirty?.element === target && dirty.sensitive);
      if (dirty?.element === target) dirty = undefined;
    };
    const onPointerOver = (ev: Event) => {
      const raw = realEventTarget(ev);
      if (!raw) return;
      const trigger = composedClosest(
        raw,
        "[aria-haspopup],[aria-expanded],[role=menuitem],[role=menubar] > *,nav button,nav [role=button]",
      );
      if (trigger) {
        lastHover = { el: trigger, at: Date.now(), url: currentHref(), inIframe };
      }
    };
    const onClick = (ev: Event) => {
      const raw = realEventTarget(ev);
      if (!raw) return;
      if (isEditableElement(raw) || raw instanceof HTMLSelectElement) return;
      if (raw instanceof HTMLInputElement && (raw.type === "checkbox" || raw.type === "radio")) return;
      const target =
        composedClosest(
          raw,
          "button,a,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],input[type=submit],input[type=button]",
        ) ?? raw;
      if (isEditableElement(target) || target instanceof HTMLSelectElement) return;
      if (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio")) return;
      // If a hover trigger opened a submenu within 1.5s before clicking a revealed menuitem/link, capture the hover first.
      if (
        lastHover &&
        Date.now() - lastHover.at <= 1500 &&
        lastHover.el.isConnected &&
        lastHover.el !== target &&
        !lastHover.el.contains(target) &&
        target.matches("[role=menuitem],[role=option],a,button")
      ) {
        session.recordHover(lastHover.el, lastHover.url, lastHover.inIframe);
      }
      lastHover = null;
      session.recordClick(target, currentHref(), inIframe);
    };
    const onChange = (ev: Event) => {
      const target = realEventTarget(ev);
      if (!target) return;
      if (target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio"))) {
        session.recordSelect(target, currentHref());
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
      session.recordKey(ev.key, target ?? undefined, currentHref());
    };

    doc.addEventListener("pointerover", onPointerOver, true);
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("input", onInput, true);
    doc.addEventListener("change", onChange, true);
    doc.addEventListener("blur", onBlur, true);
    doc.addEventListener("keydown", onKeyDown, true);
    cleanups.push(() => {
      doc.removeEventListener("pointerover", onPointerOver, true);
      doc.removeEventListener("click", onClick, true);
      doc.removeEventListener("input", onInput, true);
      doc.removeEventListener("change", onChange, true);
      doc.removeEventListener("blur", onBlur, true);
      doc.removeEventListener("keydown", onKeyDown, true);
    });

    // Attach to accessible same-origin child iframes too.
    for (const frame of Array.from(doc.querySelectorAll("iframe"))) {
      try {
        if (frame.contentDocument) attachToDocument(frame.contentDocument, true);
      } catch {
        // Cross-origin iframes run their own content script when granted.
      }
    }
  };

  attachToDocument(win.document, false);
  return () => {
    for (const off of cleanups) off();
    const last = dirty;
    dirty = undefined;
    if (!last?.element.isConnected || !isEditableElement(last.element)) return;
    // Return this event directly to the serialized Stop command. An async
    // recorder-event posted during Stop would arrive after it closed.
    const final = createRecorderSession(win.location.href);
    final.recordInput(last.element, win.location.href, last.sensitive);
    return final.events()[0];
  };
}
