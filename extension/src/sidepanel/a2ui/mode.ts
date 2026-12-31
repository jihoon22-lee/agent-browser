/** How much of an answer may be drawn as cards, tables and charts. */
export type A2uiMode = "auto" | "always" | "off";

export const A2UI_KEYS = ["a2uiMode", "a2uiEnabled"];

/** `a2uiEnabled` is what versions before the three choices stored. */
export function a2uiModeOf(stored: Record<string, unknown>): A2uiMode {
  const mode = stored.a2uiMode;
  if (mode === "auto" || mode === "always" || mode === "off") return mode;
  return stored.a2uiEnabled === false ? "off" : "auto";
}

export const a2uiStored = (mode: A2uiMode) => ({ a2uiMode: mode, a2uiEnabled: mode !== "off" });
