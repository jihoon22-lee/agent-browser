export type NotificationTarget = {
  tabId?: number;
  url?: string;
  canvasUrl?: string;
};

export type Notice = { id: string; title: string; message: string; target?: NotificationTarget };

const RESULT_TITLE: Record<string, string> = { ok: "예약 실행 완료", dispatched: "예약 지시 전달" };

/** What the browser reports is written for agents and may be in English; the records tell the rest. */
function told(summary: string): string {
  const [, step] = /^(\d+단계(?:에서 실패했습니다| 실행 결과를 직접 확인하세요)\.) (?!.*[가-힣]{2})/s.exec(summary.replace(/"[^"]*"/g, "")) ?? [];
  return step || !/[가-힣]/.test(summary) ? `${step ?? "실행하지 못했습니다."} 자동화의 기록에서 확인하세요.` : summary;
}

/** What an automation event says to the user; nothing when they already know or another notice says it. */
export function noticeOf(ev: Record<string, unknown>): Notice | undefined {
  if (ev.kind === "handoff.paused" && ev.handoff && typeof ev.handoff === "object") {
    const h = ev.handoff as { id?: string; title?: string; detail?: string; tabId?: number; url?: string };
    return {
      id: `handoff-${h.id ?? Date.now()}`,
      title: h.title || "AgentBrowser 자동 일시정지 — 확인 필요",
      message: h.detail || "Chrome 탭에서 직접 확인한 뒤 계속하세요.",
      target: { tabId: h.tabId, url: h.url },
    };
  }
  // A run that waits for the user has its own notice above, and giving one up is what the user just did.
  if (ev.kind !== "schedule.ran" || ev.status === "paused_handoff" || ev.status === "cancelled") return undefined;
  const auditId = typeof ev.auditId === "string" && ev.auditId ? ev.auditId : undefined;
  const tabId = typeof ev.tabId === "number" ? ev.tabId : undefined;
  return {
    id: `sched-${String(ev.jobId ?? Date.now())}`,
    title: `${RESULT_TITLE[String(ev.status)] ?? "예약 결과 확인"} · ${String(ev.name ?? "")}`,
    message: ev.summary ? told(String(ev.summary)) : "예약한 일을 실행했습니다.",
    target: auditId
      ? { canvasUrl: chrome.runtime.getURL(`src/canvas/index.html?mode=audit&auditId=${encodeURIComponent(auditId)}`) }
      : tabId ? { tabId } : undefined,
  };
}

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
export async function notifyAutomationEvent(input: Notice): Promise<boolean> {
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
