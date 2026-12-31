import { expect, type Page } from "@playwright/test";

/** The panel keeps its less used controls behind one button each; these open them the way a user does. */
export async function pressIn(panel: Page, menu: "대화 메뉴" | "대화에 넣기", entry: string) {
  await panel.getByRole("button", { name: menu, exact: true }).click();
  await panel.getByRole("group", { name: menu, exact: true }).getByRole("button", { name: entry, exact: true }).click();
}

export const openTools = (panel: Page) => pressIn(panel, "대화 메뉴", "작업 도구");

/** Opens the choices behind the model button: model, reasoning and agent. */
export async function openModel(panel: Page) {
  const button = panel.getByRole("button", { name: /^모델과 추론/ });
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
}

/** A theme is chosen on the settings page; the panel follows the stored choice at once. */
export async function setTheme(panel: Page, theme: "latte" | "frappe" | "macchiato" | "mocha") {
  await panel.evaluate(value => (globalThis as any).chrome.storage.local.set({ theme: value }), theme);
  await expect(panel.locator("html")).toHaveAttribute("data-resolved-theme", theme);
}
