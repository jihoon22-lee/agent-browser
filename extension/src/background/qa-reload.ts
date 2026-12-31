/** Only a new loading → complete pair on the intended tab can end a QA reload.
 * Immediately after reload() the old document can still report complete. */
export async function waitForQaReload(tabId: number, timeoutMs = 12_000): Promise<void> {
  let loading = false;
  let done!: () => void;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loaded = new Promise<void>((resolve, reject) => {
    done = resolve;
    timer = setTimeout(() => reject(new Error("새로 고치는 데 시간이 너무 오래 걸려 점검하지 못했습니다.")), timeoutMs);
  });
  const onUpdated = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
    if (id !== tabId) return;
    if (info.status === "loading") loading = true;
    if (loading && info.status === "complete") done();
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
  try {
    await Promise.all([chrome.tabs.reload(tabId), loaded]);
  } finally {
    clearTimeout(timer);
    chrome.tabs.onUpdated.removeListener(onUpdated);
  }
}
