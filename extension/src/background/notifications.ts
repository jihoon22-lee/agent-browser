export type NotificationTarget = {
  tabId?: number;
  url?: string;
  canvasUrl?: string;
};

const TARGETS_KEY = "automationNotificationTargets";
let targetUpdates: Promise<void> = Promise.resolve();

// Bursts of schedule and handoff events share one bounded session entry.
// Serialize the read/modify/write so simultaneous notices keep distinct targets.
function saveTarget(id: string, target: NotificationTarget) {
  const persist = async () => {
    const existing = ((await chrome.storage.session.get(TARGETS_KEY))[TARGETS_KEY] ?? {}) as Record<string, NotificationTarget>;
    delete existing[id];
    const entries = Object.entries({ ...existing, [id]: target }).slice(-40);
    await chrome.storage.session.set({ [TARGETS_KEY]: Object.fromEntries(entries) });
  };
  targetUpdates = targetUpdates.then(persist).catch(() => {});
  return targetUpdates;
}

export async function hasNotificationsPermission(): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.permissions?.contains) return false;
  return chrome.permissions.contains({ permissions: ["notifications"] }).catch(() => false);
}

/**
 * Emits a native OS toast via optional `chrome.notifications` permission only when granted.
 * Stores the click target in session storage so clicking the toast focuses the paused tab or canvas.
 */
export async function notifyAutomationEvent(input: {
  id: string;
  title: string;
  message: string;
  target?: NotificationTarget;
}): Promise<boolean> {
  if (!(await hasNotificationsPermission())) return false;
  if (typeof chrome === "undefined" || !chrome.notifications?.create) return false;
  const id = `ab-auto:${input.id}`;
  if (input.target && chrome.storage?.session) await saveTarget(id, input.target);
  return new Promise<boolean>(resolve => {
    try {
      chrome.notifications.create(
        id,
        {
          type: "basic",
          iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          title: input.title.slice(0, 120),
          message: input.message.slice(0, 300),
          priority: 1,
        },
        created => resolve(!chrome.runtime?.lastError && !!created),
      );
    } catch {
      resolve(false);
    }
  });
}

let clickHandlerRegistered = false;

export function registerNotificationClickHandler(): void {
  if (clickHandlerRegistered) return;
  if (typeof chrome === "undefined" || !chrome.notifications?.onClicked) return;
  clickHandlerRegistered = true;
  chrome.notifications.onClicked.addListener(notificationId => {
    if (!notificationId.startsWith("ab-auto:")) return;
    void (async () => {
      const store = ((await chrome.storage?.session?.get(TARGETS_KEY))?.[TARGETS_KEY] ?? {}) as Record<string, NotificationTarget>;
      const target = store[notificationId];
      chrome.notifications.clear?.(notificationId);
      if (!target) return;
      if (target.canvasUrl && chrome.tabs?.create) {
        await chrome.tabs.create({ url: target.canvasUrl }).catch(() => {});
        return;
      }
      if (typeof target.tabId === "number" && target.tabId > 0) {
        const tab = await chrome.tabs.get(target.tabId).catch(() => undefined);
        if (tab?.id) {
          if (tab.windowId !== undefined) void chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
          await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
          return;
        }
      }
      if (target.url && /^https?:\/\//i.test(target.url)) {
        await chrome.tabs.create({ url: target.url }).catch(() => {});
      }
    })().catch(() => {});
  });
}
