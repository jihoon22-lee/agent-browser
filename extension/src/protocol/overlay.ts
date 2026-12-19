/** A hint for identifying a covering frame. Never copy credentials, search parameters or fragments. */
export function frameSource(url: string): string | undefined {
  try {
    const { protocol, origin, pathname } = new URL(url);
    const source = origin + pathname;
    if ((protocol === "http:" || protocol === "https:") && source.length <= 512) return source;
  } catch { /* A missing or opaque source cannot identify a child frame. */ }
  return undefined;
}
