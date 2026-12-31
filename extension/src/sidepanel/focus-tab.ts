/** Shows a tab to the user; false when it is closed. A side panel belongs to one window, so a tab in another one needs its window brought forward too. */
export async function focusTab(tabId: number): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.tabs?.update) return false;
  try {
    const tab = await chrome.tabs.get?.(tabId);
    if (tab?.windowId !== undefined) void chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
    await chrome.tabs.update(tabId, { active: true });
    return true;
  } catch { return false; }
}
