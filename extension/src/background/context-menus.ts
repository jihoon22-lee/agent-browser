export type ContextMenuActionPayload = {
  id: string;
  kind: "ask-page" | "ask-selection" | "ask-link" | "add-compare";
  tabId: number;
  title: string;
  url: string;
  text?: string;
  linkUrl?: string;
  createdAt: number;
};

export const PENDING_CONTEXT_ACTION_KEY = "pendingContextAction";

export type MenuSpec = chrome.contextMenus.CreateProperties & { id: string; title: string };

const HTTP_PATTERNS = ["http://*/*", "https://*/*"];

export function buildContextMenuItems(): MenuSpec[] {
  return [
    { id: "ab-root", title: "AgentBrowser", contexts: ["page", "selection", "link", "image"], documentUrlPatterns: HTTP_PATTERNS },
    { id: "ab-ask-page", parentId: "ab-root", title: "이 페이지 요약·질문", contexts: ["page"], documentUrlPatterns: HTTP_PATTERNS },
    { id: "ab-ask-selection", parentId: "ab-root", title: "선택 영역 분석·질문", contexts: ["selection"], documentUrlPatterns: HTTP_PATTERNS },
    { id: "ab-ask-link", parentId: "ab-root", title: "이 링크 첨부하기", contexts: ["link"], documentUrlPatterns: HTTP_PATTERNS },
    { id: "ab-add-compare", parentId: "ab-root", title: "멀티탭 비교 목록에 추가", contexts: ["page", "selection"], documentUrlPatterns: HTTP_PATTERNS },
  ];
}

export function registerContextMenus(): void {
  if (typeof chrome === "undefined" || !chrome.contextMenus?.removeAll || !chrome.contextMenus?.create) return;
  chrome.contextMenus.removeAll(() => {
    for (const item of buildContextMenuItems()) {
      chrome.contextMenus.create(item, () => {
        void chrome.runtime.lastError;
      });
    }
  });
}

function isHttpUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export type ContextMenuDeps = {
  openPanel: (windowId?: number) => Promise<void>;
  executeScript: (tabId: number, reference: "page" | "selection") => Promise<Array<{ result?: { title: string; url: string; text: string; length: number } }>>;
  setSession: (payload: ContextMenuActionPayload) => Promise<void>;
  sendMessage: (msg: { kind: "context-menu-action"; payload: ContextMenuActionPayload }) => Promise<void>;
};

export async function handleContextMenuClick(
  info: { menuItemId: string | number; selectionText?: string; linkUrl?: string; pageUrl?: string },
  tab: { id?: number; windowId?: number; title?: string; url?: string } | undefined,
  deps: ContextMenuDeps,
): Promise<ContextMenuActionPayload | null> {
  const menuId = String(info.menuItemId);
  const url = tab?.url || info.pageUrl || "";
  if (!tab?.id || !isHttpUrl(url)) return null;

  const kindMap: Record<string, ContextMenuActionPayload["kind"]> = {
    "ab-ask-page": "ask-page",
    "ab-ask-selection": "ask-selection",
    "ab-ask-link": "ask-link",
    "ab-add-compare": "add-compare",
  };
  const kind = kindMap[menuId];
  if (!kind) return null;

  await deps.openPanel(tab.windowId).catch(() => {});

  let text: string | undefined;
  let title = tab.title || url;
  if (kind === "ask-selection") {
    text = (info.selectionText ?? "").slice(0, 16_000);
    if (!text) {
      const [res] = await deps.executeScript(tab.id, "selection").catch(() => []);
      if (res?.result?.text) text = res.result.text.slice(0, 16_000);
      if (res?.result?.title) title = res.result.title;
    }
  } else if (kind === "ask-page") {
    const [res] = await deps.executeScript(tab.id, "page").catch(() => []);
    if (res?.result?.text) text = res.result.text.slice(0, 16_000);
    if (res?.result?.title) title = res.result.title;
  }

  const payload: ContextMenuActionPayload = {
    id: crypto.randomUUID(),
    kind,
    tabId: tab.id,
    title,
    url,
    ...(text ? { text } : {}),
    ...(kind === "ask-link" && isHttpUrl(info.linkUrl) ? { linkUrl: info.linkUrl } : {}),
    createdAt: Date.now(),
  };

  await deps.setSession(payload);
  await deps.sendMessage({ kind: "context-menu-action", payload }).catch(() => {});
  return payload;
}
