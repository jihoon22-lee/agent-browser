import { useEffect, useState } from "react";

// Subset of ./catppuccin-palette.json (catppuccin/palette v1.8.0, MIT). Verified against the
// full JSON asset in extension/test/themes.test.ts so only the 14 hex values per flavor ship in dist.
export const CATPPUCCIN_HEX = {
  latte: {
    dark: false,
    colors: { base: "#eff1f5", mantle: "#e6e9ef", crust: "#dce0e8", surface0: "#ccd0da", surface1: "#bcc0cc", overlay2: "#7c7f93", subtext1: "#5c5f77", text: "#4c4f69", blue: "#1e66f5", mauve: "#8839ef", sapphire: "#209fb5", red: "#d20f39", peach: "#fe640b", green: "#40a02b" },
  },
  frappe: {
    dark: true,
    colors: { base: "#303446", mantle: "#292c3c", crust: "#232634", surface0: "#414559", surface1: "#51576d", overlay2: "#949cbb", subtext1: "#b5bfe2", text: "#c6d0f5", blue: "#8caaee", mauve: "#ca9ee6", sapphire: "#85c1dc", red: "#e78284", peach: "#ef9f76", green: "#a6d189" },
  },
  macchiato: {
    dark: true,
    colors: { base: "#24273a", mantle: "#1e2030", crust: "#181926", surface0: "#363a4f", surface1: "#494d64", overlay2: "#939ab7", subtext1: "#b8c0e0", text: "#cad3f5", blue: "#8aadf4", mauve: "#c6a0f6", sapphire: "#7dc4e4", red: "#ed8796", peach: "#f5a97f", green: "#a6da95" },
  },
  mocha: {
    dark: true,
    colors: { base: "#1e1e2e", mantle: "#181825", crust: "#11111b", surface0: "#313244", surface1: "#45475a", overlay2: "#9399b2", subtext1: "#bac2de", text: "#cdd6f4", blue: "#89b4fa", mauve: "#cba6f7", sapphire: "#74c7ec", red: "#f38ba8", peach: "#fab387", green: "#a6e3a1" },
  },
} as const;

export const THEMES = ["latte", "frappe", "macchiato", "mocha"] as const;
export type Theme = typeof THEMES[number];
export type ThemePreference = "system" | Theme;
export const themeNames: Record<ThemePreference, string> = { system: "시스템 설정", latte: "Latte · 밝은 테마", frappe: "Frappé · 부드러운 다크", macchiato: "Macchiato · 깊은 다크", mocha: "Mocha · 짙은 다크" };
const rgb = (hex: string) => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
function luminance(hex: string) { return rgb(hex).map(value => { const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4; }).reduce((total, value, index) => total + value * [.2126, .7152, .0722][index]!, 0); }
function contrast(a: string, b: string) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
function mix(a: string, b: string, amount: number) { const end = rgb(b); return "#" + rgb(a).map((value, index) => Math.round(value + (end[index]! - value) * amount).toString(16).padStart(2, "0")).join(""); }
// Palette accents are not automatically suitable for small text on every surface.
// Derive semantic colors toward the palette's text color until every used pair passes.
function readable(color: string, text: string, backgrounds: string[], minimum: number) {
  for (let step = 0; step <= 100; step++) { const next = mix(color, text, step / 100); if (backgrounds.every(background => contrast(next, background) >= minimum)) return next; }
  return text;
}
type ThemeTokenMap = {
  "--base": string; "--canvas": string; "--surface": string; "--raised": string; "--hover": string; "--bubble": string;
  "--ai-surface": string; "--accent-soft": string;
  "--text": string; "--muted": string; "--line": string; "--control-border": string;
  "--accent": string; "--accent-on": string; "--ai": string; "--ai-on": string;
  "--danger": string; "--danger-on": string; "--warning": string;
  "--success": string; "--focus": string;
  "--shadow-sm": string; "--shadow-md": string;
};
const tokenCache = new Map<Theme, ThemeTokenMap>();
export function themeTokens(theme: Theme): ThemeTokenMap {
  const cached = tokenCache.get(theme);
  if (cached) return cached;
  const flavor = CATPPUCCIN_HEX[theme], colors = flavor.colors;
  const base = colors.base, canvas = colors.mantle;
  // Give elevated cards distinct surface contrast on light themes and distinct hover feedback on dark themes.
  const raised = flavor.dark ? colors.surface0 : mix(colors.base, "#ffffff", 0.65);
  const hover = flavor.dark ? colors.surface1 : colors.crust;
  // User bubbles and AI surfaces are opaque mixes so text contrast stays deterministic across themes.
  const bubble = mix(base, colors.blue, flavor.dark ? .16 : .12);
  const aiSurface = mix(base, colors.mauve, flavor.dark ? .13 : .09);
  const accentSoft = mix(base, colors.sapphire, flavor.dark ? .14 : .1);
  const backgrounds = [base, canvas, raised, hover, bubble, aiSurface, accentSoft], text = colors.text;
  const accent = readable(colors.blue, text, backgrounds, 4.5);
  const ai = readable(colors.mauve, text, backgrounds, 4.5);
  const danger = readable(colors.red, text, backgrounds, 4.5);
  const warning = readable(colors.peach, text, backgrounds, 4.5);
  const tokens: ThemeTokenMap = {
    "--base": base, "--canvas": canvas, "--surface": base, "--raised": raised, "--hover": hover, "--bubble": bubble,
    "--ai-surface": aiSurface, "--accent-soft": accentSoft,
    "--text": text, "--muted": readable(colors.subtext1, text, backgrounds, 4.5),
    "--line": colors.surface1, "--control-border": readable(colors.overlay2, text, backgrounds, 3),
    "--accent": accent, "--accent-on": flavor.dark ? colors.crust : base,
    "--ai": ai, "--ai-on": flavor.dark ? colors.crust : base,
    "--danger": danger, "--danger-on": flavor.dark ? colors.crust : base,
    "--warning": warning,
    "--success": readable(colors.green, text, backgrounds, 4.5),
    "--focus": readable(colors.mauve, text, backgrounds, 3),
    "--shadow-sm": flavor.dark ? "0 2px 6px rgba(0, 0, 0, 0.25)" : "0 1px 3px rgba(17, 17, 27, 0.08), 0 1px 2px rgba(17, 17, 27, 0.05)",
    "--shadow-md": flavor.dark ? "0 8px 26px rgba(0, 0, 0, 0.42)" : "0 6px 20px rgba(17, 17, 27, 0.14)",
  };
  tokenCache.set(theme, tokens);
  return tokens;
}
export function normalizeTheme(value: unknown): ThemePreference {
  if (value === "light") return "latte";
  if (value === "dark") return "mocha";
  return value === "system" || THEMES.includes(value as Theme) ? value as ThemePreference : "system";
}
export function applyTheme(preference: ThemePreference, dark: boolean) {
  const resolved = preference === "system" ? dark ? "mocha" : "latte" : preference;
  const root = document.documentElement;
  root.dataset.theme = preference; root.dataset.resolvedTheme = resolved;
  root.style.colorScheme = CATPPUCCIN_HEX[resolved].dark ? "dark" : "light";
  for (const [name, value] of Object.entries(themeTokens(resolved))) root.style.setProperty(name, value);
}
export function useTheme() {
  const [theme, setTheme] = useState<ThemePreference>("system");
  useEffect(() => {
    let active = true;
    void chrome.storage.local.get("theme").then(saved => { if (active) setTheme(normalizeTheme(saved.theme)); }).catch(() => {});
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === "local" && changes.theme) setTheme(normalizeTheme(changes.theme.newValue)); };
    chrome.storage.onChanged?.addListener(changed);
    return () => { active = false; chrome.storage.onChanged?.removeListener(changed); };
  }, []);
  useEffect(() => {
    const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
    const update = () => applyTheme(theme, media?.matches ?? false);
    update(); media?.addEventListener("change", update);
    return () => media?.removeEventListener("change", update);
  }, [theme]);
  const chooseTheme = (value: string) => { const next = normalizeTheme(value); setTheme(next); void chrome.storage.local.set({ theme: next }); };
  return { theme, chooseTheme };
}
