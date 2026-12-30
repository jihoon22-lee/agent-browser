/** Shows a tab to the user. A side panel belongs to one window, so a tab in another one needs its window brought forward too. */
export async function focusTab(tabId: number): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.tabs?.update) return;
  try {
    const tab = await chrome.tabs.get?.(tabId);
    if (tab?.windowId !== undefined) void chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
    await chrome.tabs.update(tabId, { active: true });
  } catch { /* The tab was closed. */ }
}
