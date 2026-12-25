export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const CONTROL_ESCAPES: Record<string, string> = { "\n": "n", "\r": "r", "\t": "t", "\b": "b", "\f": "f" };

/** Escape body (without the backslash) for a raw control character found inside a JSON string literal. */
function controlEscapeBody(ch: string): string {
  return CONTROL_ESCAPES[ch] ?? `u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
}

/**
 * Repairs model-written near-JSON without interpreting it: escapes raw control characters inside string
 * literals, removes `//` and `/* *\/` comments outside strings, then drops trailing commas.
 */
export function stripTrailingCommasAndComments(input: string): string {
  let uncommented = "";
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    const next = input[i + 1];
    if (inStr) {
      if (ch < " ") {
        // A raw control character is invalid inside a JSON string; keep it as its escape.
        uncommented += escaped ? controlEscapeBody(ch) : `\\${controlEscapeBody(ch)}`;
        escaped = false;
        continue;
      }
      uncommented += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      uncommented += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < input.length && input[i] !== "\n") i++;
      if (i < input.length) uncommented += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = input.indexOf("*/", i + 2);
      if (end < 0) break;
      uncommented += " ";
      i = end + 1;
      continue;
    }
    uncommented += ch;
  }

  let out = "";
  inStr = false;
  escaped = false;
  for (let i = 0; i < uncommented.length; i++) {
    const ch = uncommented[i]!;
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < uncommented.length && /\s/.test(uncommented[j]!)) j++;
      if (uncommented[j] === "}" || uncommented[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

/** Extracts one or more concatenated top-level JSON objects/arrays (including pretty-printed multi-object streams). */
export function extractJsonStream(text: string): unknown[] | null {
  const cleaned = stripTrailingCommasAndComments(text);
  const values: unknown[] = [];
  let i = 0;
  while (i < cleaned.length) {
    while (i < cleaned.length && /\s/.test(cleaned[i]!)) i++;
    if (i >= cleaned.length) break;
    const ch = cleaned[i]!;
    if (ch !== "{" && ch !== "[") return null;
    const start = i;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (; i < cleaned.length; i++) {
      const c = cleaned[i]!;
      if (inStr) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
      } else if (c === "{" || c === "[") {
        depth++;
      } else if (c === "}" || c === "]") {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
    }
    if (depth !== 0) return null;
    try {
      const val = JSON.parse(cleaned.slice(start, i));
      if (Array.isArray(val)) values.push(...val);
      else if (isRecord(val) && Array.isArray(val.messages)) values.push(...val.messages);
      else values.push(val);
    } catch {
      return null;
    }
  }
  return values.length > 0 ? values : null;
}

/**
 * Best-effort progressive extractor for a still-streaming A2UI code block.
 * Returns all complete top-level JSON objects/arrays parsed so far, stopping cleanly
 * at an incomplete trailing object instead of failing the entire prefix.
 */
export function extractPartialJsonStream(text: string): unknown[] {
  const cleaned = stripTrailingCommasAndComments(text);
  const values: unknown[] = [];
  let i = 0;
  while (i < cleaned.length) {
    while (i < cleaned.length && /\s/.test(cleaned[i]!)) i++;
    if (i >= cleaned.length) break;
    const ch = cleaned[i]!;
    if (ch !== "{" && ch !== "[") break;
    const start = i;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (; i < cleaned.length; i++) {
      const c = cleaned[i]!;
      if (inStr) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
      } else if (c === "{" || c === "[") {
        depth++;
      } else if (c === "}" || c === "]") {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
    }
    if (depth !== 0) break;
    try {
      const val = JSON.parse(cleaned.slice(start, i));
      if (Array.isArray(val)) values.push(...val);
      else if (isRecord(val) && Array.isArray(val.messages)) values.push(...val.messages);
      else values.push(val);
    } catch {
      break;
    }
  }
  return values;
}
