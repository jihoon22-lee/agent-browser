import { useMemo, useRef, useState } from "react";
import { ExternalIcon, SparkleIcon } from "../Icons";
import { safeLink } from "../SafeMarkdown";
import type { Data } from "../workbench-state";

export type FormWhenClause = {
  key: string;
  op: "eq" | "neq";
  value: string | number | boolean;
};

/** Evaluates OpenCode v2 Form `when` visibility conditions against current form values. */
export function evaluateFormWhen(when: unknown, values: Record<string, unknown>): boolean {
  if (!Array.isArray(when) || when.length === 0) return true;
  for (const clause of when) {
    if (!clause || typeof clause !== "object") continue;
    const { key, op, value } = clause as Partial<FormWhenClause>;
    if (typeof key !== "string") continue;
    const current = values[key];
    // Number inputs hold their text; compare a numeric clause against a non-empty numeric string by value.
    const numericText = typeof value === "number" && typeof current === "string" && current.trim() !== "";
    const equal = Array.isArray(current) ? current.includes(value) : numericText ? Number(current) === value : current === value;
    if (op === "eq" && !equal) return false;
    if (op === "neq" && equal) return false;
  }
  return true;
}

const MAX_REGEX_PATTERN_LENGTH = 256;
const MAX_REGEX_INPUT_LENGTH = 4096;

/** Rejects regex patterns prone to catastrophic backtracking (nested quantifiers, backreferences, overlapping alternations). */
export function isSafeRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > MAX_REGEX_PATTERN_LENGTH) return false;
  if (/\\[1-9]/.test(pattern) || /\(\?[<=!]/.test(pattern)) return false;
  let inClass = false;
  let escaped = false;
  const groupHasQuantifier: boolean[] = [false];
  const groupHasAlt: boolean[] = [false];
  let prevWasQuantifier = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (escaped) { escaped = false; prevWasQuantifier = false; continue; }
    if (ch === "\\") { escaped = true; continue; }
    if (inClass) {
      if (ch === "]") { inClass = false; prevWasQuantifier = false; }
      continue;
    }
    if (ch === "[") { inClass = true; prevWasQuantifier = false; continue; }
    if (ch === "(") {
      groupHasQuantifier.push(false);
      groupHasAlt.push(false);
      prevWasQuantifier = false;
      continue;
    }
    if (ch === "|") {
      groupHasAlt[groupHasAlt.length - 1] = true;
      prevWasQuantifier = false;
      continue;
    }
    if (ch === ")") {
      if (groupHasQuantifier.length <= 1) return false;
      const innerQuant = groupHasQuantifier.pop()!;
      const innerAlt = groupHasAlt.pop()!;
      const next = pattern[i + 1];
      const quantified = next === "+" || next === "*" || next === "{";
      if (quantified && (innerQuant || innerAlt)) return false;
      if (innerQuant) groupHasQuantifier[groupHasQuantifier.length - 1] = true;
      prevWasQuantifier = false;
      continue;
    }
    if (ch === "+" || ch === "*" || ch === "{") {
      if (prevWasQuantifier) return false;
      groupHasQuantifier[groupHasQuantifier.length - 1] = true;
      prevWasQuantifier = true;
      if (ch === "{") {
        const close = pattern.indexOf("}", i + 1);
        if (close < 0) return false;
        const body = pattern.slice(i + 1, close);
        const maxPart = body.includes(",") ? body.split(",")[1] : body;
        if (maxPart && Number(maxPart) > 100) return false;
        i = close;
      }
      continue;
    }
    if (ch === "?") {
      // Allow lazy modifier immediately after a quantifier (+?, *?, ??), reject chaining after that.
      continue;
    }
    prevWasQuantifier = false;
  }
  return !inClass && !escaped && groupHasQuantifier.length === 1;
}

function validateField(field: Data, value: unknown): string | null {
  if (field.type === "external") return null;

  if (field.type === "boolean") {
    if (field.required && typeof value !== "boolean") return "필수 항목입니다.";
    return null;
  }

  if (field.type === "multiselect") {
    const arr = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : [];
    if (field.required && arr.length === 0) return "하나 이상 선택하세요.";
    if (typeof field.minItems === "number" && arr.length < field.minItems) {
      return `최소 ${field.minItems}개 이상 선택하세요.`;
    }
    if (typeof field.maxItems === "number" && arr.length > field.maxItems) {
      return `최대 ${field.maxItems}개까지 선택할 수 있습니다.`;
    }
    return null;
  }

  if (field.type === "number" || field.type === "integer") {
    const raw = typeof value === "number" ? String(value) : String(value ?? "").trim();
    if (!raw) return field.required ? "숫자를 입력하세요." : null;
    const num = Number(raw);
    if (!Number.isFinite(num)) return "유효한 숫자를 입력하세요.";
    if (field.type === "integer" && !Number.isInteger(num)) return "정수를 입력하세요.";
    if (typeof field.minimum === "number" && num < field.minimum) return `${field.minimum} 이상이어야 합니다.`;
    if (typeof field.maximum === "number" && num > field.maximum) return `${field.maximum} 이하여야 합니다.`;
    return null;
  }

  // Default: string
  const text = String(value ?? "");
  if (field.required && !text.trim()) return "필수 입력 항목입니다.";
  if (!text) return null;
  if (typeof field.minLength === "number" && text.length < field.minLength) {
    return `최소 ${field.minLength}자 이상 입력하세요.`;
  }
  if (typeof field.maxLength === "number" && text.length > field.maxLength) {
    return `최대 ${field.maxLength}자까지 입력할 수 있습니다.`;
  }
  if (field.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
    return "올바른 이메일 주소를 입력하세요.";
  }
  if (field.format === "uri" && !safeLink(text)) {
    return "올바른 HTTP(S) URL을 입력하세요.";
  }
  if (typeof field.pattern === "string" && field.pattern && text.length <= MAX_REGEX_INPUT_LENGTH && isSafeRegexPattern(field.pattern)) {
    try {
      if (!new RegExp(field.pattern).test(text)) return "입력 형식이 올바르지 않습니다.";
    } catch { /* ignore invalid server regex */ }
  }
  return null;
}

function initialFormValues(fields: Data[]): Record<string, unknown> {
  const init: Record<string, unknown> = {};
  for (const field of fields) {
    if (!field?.key || field.type === "external") continue;
    if (field.default !== undefined) init[field.key] = field.default;
    else if (field.type === "boolean") init[field.key] = false;
    else if (field.type === "multiselect") init[field.key] = [];
    else init[field.key] = "";
  }
  return init;
}

/** Unified OpenCode v2 Form renderer styled with A2UI light-DOM Catppuccin tokens. */
export function FormCard({
  request,
  onReplyForm,
}: {
  request: Data;
  onReplyForm: (request: Data, answer: Record<string, unknown> | null) => Promise<void>;
}) {
  const fields = useMemo<Data[]>(() => (Array.isArray(request.fields) ? request.fields : []), [request.fields]);
  const [values, setValues] = useState<Record<string, unknown>>(() => initialFormValues(fields));
  const [customMulti, setCustomMulti] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const visibleFields = useMemo(
    () => fields.filter(f => !f.hidden && evaluateFormWhen(f.when, values)),
    [fields, values],
  );

  const fieldErrors = useMemo(() => {
    const map: Record<string, string> = {};
    for (const f of visibleFields) {
      const err = validateField(f, values[f.key]);
      if (err) map[f.key] = err;
    }
    return map;
  }, [visibleFields, values]);

  const hasMissingRequired = useMemo(
    () => visibleFields.some(f => {
      if (!f.required || f.type === "external") return false;
      const v = values[f.key];
      if (f.type === "multiselect") return !Array.isArray(v) || v.length === 0;
      if (f.type === "boolean") return typeof v !== "boolean";
      return v === undefined || v === null || String(v).trim() === "";
    }),
    [visibleFields, values],
  );

  const submit = async () => {
    if (busyRef.current) return;
    setTouched(true);
    if (Object.keys(fieldErrors).length > 0) return;
    const answer: Record<string, unknown> = {};
    for (const f of visibleFields) {
      if (f.type === "external") continue;
      const raw = values[f.key];
      if (f.type === "number" || f.type === "integer") {
        const str = typeof raw === "number" ? String(raw) : String(raw ?? "").trim();
        if (str !== "") answer[f.key] = Number(str);
      } else if (f.type === "boolean") {
        answer[f.key] = Boolean(raw);
      } else if (f.type === "multiselect") {
        answer[f.key] = Array.isArray(raw) ? raw : [];
      } else {
        const text = String(raw ?? "");
        if (text !== "" || f.required) answer[f.key] = text;
      }
    }
    busyRef.current = true;
    setBusy(true);
    try { await onReplyForm(request, answer); }
    finally { busyRef.current = false; setBusy(false); }
  };

  const cancel = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { await onReplyForm(request, null); }
    finally { busyRef.current = false; setBusy(false); }
  };

  const addCustomMultiItem = (key: string) => {
    const nextItem = (customMulti[key] ?? "").trim();
    if (!nextItem) return;
    setValues(prev => {
      const current = Array.isArray(prev[key]) ? (prev[key] as string[]) : [];
      if (current.includes(nextItem)) return prev;
      return { ...prev, [key]: [...current, nextItem] };
    });
    setCustomMulti(prev => ({ ...prev, [key]: "" }));
  };

  return (
    <article className="a2ui-shell a2ui-form-card" aria-label={request.title || "입력 폼"}>
      <div className="a2ui-shell-header">
        <span className="a2ui-shell-badge"><SparkleIcon size={12} /><span>{request.title || "답변이 필요합니다"}</span></span>
        <span className="a2ui-badge tone-ai">Form</span>
      </div>
      <div className="a2ui-surface-host">
        {request.description && <p className="muted a2ui-form-desc">{String(request.description)}</p>}
        {visibleFields.map(field => {
          const err = touched ? fieldErrors[field.key] : undefined;
          const label = field.title || field.key;
          if (field.type === "external") {
            const href = safeLink(String(field.url ?? ""));
            return (
              <div key={field.key} className="a2ui-form-external">
                {href ? (
                  <a className="a2ui-tab-link" href={href} target="_blank" rel="noopener noreferrer">
                    <ExternalIcon size={14} />
                    <span className="a2ui-tab-link-text">
                      <strong>{label}</strong>
                      {field.description && <small>{field.description}</small>}
                    </span>
                  </a>
                ) : (
                  <div className="a2ui-tab-link static">
                    <span className="a2ui-tab-link-text">
                      <strong>{label}</strong>
                      <small>허용되지 않은 링크 프로토콜입니다.</small>
                    </span>
                  </div>
                )}
              </div>
            );
          }

          if (field.type === "boolean") {
            return (
              <label key={field.key} className="choice a2ui-form-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={Boolean(values[field.key])}
                  onChange={e => setValues(prev => ({ ...prev, [field.key]: e.target.checked }))}
                />
                <span>
                  {label}
                  {field.description && <small className="muted"> · {field.description}</small>}
                </span>
              </label>
            );
          }

          if (field.type === "multiselect") {
            const selected = Array.isArray(values[field.key]) ? (values[field.key] as string[]) : [];
            const options: Data[] = Array.isArray(field.options) ? field.options : [];
            const optionValues = new Set(options.map(o => o.value));
            const extraCustom = selected.filter(v => !optionValues.has(v));
            return (
              <fieldset key={field.key} className="a2ui-form-fieldset" disabled={busy}>
                <legend>{label}{field.required ? " *" : ""}</legend>
                {field.description && <p className="muted">{field.description}</p>}
                {options.map(opt => (
                  <label key={opt.value} className="choice">
                    <input
                      type="checkbox"
                      checked={selected.includes(opt.value)}
                      onChange={e =>
                        setValues(prev => {
                          const cur = Array.isArray(prev[field.key]) ? (prev[field.key] as string[]) : [];
                          return {
                            ...prev,
                            [field.key]: e.target.checked ? [...cur, opt.value] : cur.filter(v => v !== opt.value),
                          };
                        })
                      }
                    />
                    <span>{opt.label}{opt.description && <small className="muted"> · {opt.description}</small>}</span>
                  </label>
                ))}
                {extraCustom.map(val => (
                  <label key={val} className="choice">
                    <input
                      type="checkbox"
                      checked
                      onChange={() => setValues(prev => {
                        const cur = Array.isArray(prev[field.key]) ? (prev[field.key] as string[]) : [];
                        return { ...prev, [field.key]: cur.filter(v => v !== val) };
                      })}
                    />
                    <span>{val}</span>
                  </label>
                ))}
                {field.custom && (
                  <div className="a2ui-form-custom-row">
                    <input
                      className="a2ui-field-input"
                      aria-label={`${label} 직접 추가`}
                      placeholder="직접 입력 후 추가"
                      value={customMulti[field.key] ?? ""}
                      onChange={e => setCustomMulti(prev => ({ ...prev, [field.key]: e.target.value }))}
                      onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); addCustomMultiItem(field.key); } }}
                    />
                    <button type="button" className="quiet" onClick={() => addCustomMultiItem(field.key)}>추가</button>
                  </div>
                )}
                {err && <small className="a2ui-field-error" role="alert">{err}</small>}
              </fieldset>
            );
          }

          if (field.type === "string" && Array.isArray(field.options) && field.options.length > 0) {
            return (
              <fieldset key={field.key} className="a2ui-form-fieldset" disabled={busy}>
                <legend>{label}{field.required ? " *" : ""}</legend>
                {field.description && <p className="muted">{field.description}</p>}
                {field.options.map((opt: Data) => (
                  <label key={opt.value} className="choice">
                    <input
                      type="radio"
                      name={`${request.id}-${field.key}`}
                      checked={values[field.key] === opt.value}
                      onChange={() => setValues(prev => ({ ...prev, [field.key]: opt.value }))}
                    />
                    <span>{opt.label}{opt.description && <small className="muted"> · {opt.description}</small>}</span>
                  </label>
                ))}
                {field.custom && (
                  <label className="a2ui-field">
                    <span className="a2ui-field-label">직접 입력</span>
                    <input
                      className="a2ui-field-input"
                      value={String(values[field.key] ?? "")}
                      placeholder={field.placeholder}
                      onChange={e => setValues(prev => ({ ...prev, [field.key]: e.target.value }))}
                    />
                  </label>
                )}
                {err && <small className="a2ui-field-error" role="alert">{err}</small>}
              </fieldset>
            );
          }

          const inputType =
            field.type === "number" || field.type === "integer"
              ? "number"
              : field.format === "email"
                ? "email"
                : field.format === "uri"
                  ? "url"
                  : field.format === "date"
                    ? "date"
                    : field.format === "date-time"
                      ? "datetime-local"
                      : "text";

          return (
            <label key={field.key} className="a2ui-field">
              <span className="a2ui-field-label">{label}{field.required ? " *" : ""}</span>
              {field.description && <small className="muted">{field.description}</small>}
              <input
                className="a2ui-field-input"
                type={inputType}
                step={field.type === "integer" ? 1 : field.type === "number" ? "any" : undefined}
                min={typeof field.minimum === "number" ? field.minimum : undefined}
                max={typeof field.maximum === "number" ? field.maximum : undefined}
                minLength={typeof field.minLength === "number" ? field.minLength : undefined}
                maxLength={typeof field.maxLength === "number" ? field.maxLength : undefined}
                disabled={busy}
                placeholder={field.placeholder ?? ""}
                value={String(values[field.key] ?? "")}
                onChange={e => setValues(prev => ({ ...prev, [field.key]: e.target.value }))}
              />
              {err && <small className="a2ui-field-error" role="alert">{err}</small>}
            </label>
          );
        })}

        <div className="toolbar">
          <button type="button" className="primary" disabled={busy || hasMissingRequired} onClick={() => void submit()}>
            {request.submitLabel || "답변 제출"}
          </button>
          <button type="button" disabled={busy} onClick={() => void cancel()}>
            {request.cancelLabel || "취소"}
          </button>
        </div>
      </div>
    </article>
  );
}
