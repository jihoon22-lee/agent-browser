import { useEffect, useId, useState, type ReactNode } from "react";

/** A setting in chrome.storage.local. Another window can change it, so it is read again then.
 * `keys` and `read` belong outside the component: a new one on every render would read every time. */
export function useStored<T>(keys: string[], read: (stored: Record<string, unknown>) => T) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => void chrome.storage.local.get(keys).then(
      stored => { if (live) setValue(() => read(stored)); },
      () => { if (live) setError("설정을 불러오지 못했습니다."); },
    );
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && keys.some(key => changes[key])) load();
    };
    load();
    chrome.storage.onChanged?.addListener(changed);
    return () => { live = false; chrome.storage.onChanged?.removeListener(changed); };
  }, [keys, read]);
  async function save(next: T, stored: Record<string, unknown>) {
    const before = value;
    setError("");
    setValue(() => next);
    try { await chrome.storage.local.set(stored); }
    catch { setValue(() => before); setError("설정을 저장하지 못했습니다. 다시 시도하세요."); }
  }
  return { value, error, save };
}

type Permission = "bookmarks" | "downloads" | "notifications" | "tabGroups";

/** An optional Chrome permission. Only this click asks for it, never an agent's tool. */
export function usePermission(name: Permission) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!chrome.permissions) return;
    let live = true;
    const load = () => void chrome.permissions.contains({ permissions: [name] })
      .then(granted => { if (live) setOn(granted); }).catch(() => {});
    load();
    chrome.permissions.onAdded.addListener(load);
    chrome.permissions.onRemoved.addListener(load);
    return () => {
      live = false;
      chrome.permissions.onAdded.removeListener(load);
      chrome.permissions.onRemoved.removeListener(load);
    };
  }, [name]);
  function change(next: boolean) {
    if (busy || !chrome.permissions) return;
    setBusy(true);
    setError("");
    const asked = next ? chrome.permissions.request({ permissions: [name] }) : chrome.permissions.remove({ permissions: [name] });
    void asked.then(() => chrome.permissions.contains({ permissions: [name] })).then(granted => {
      setOn(granted);
      if (next && !granted) setError("Chrome에서 허용하지 않아 켜지 않았습니다.");
    }).catch(problem => setError(problem instanceof Error ? problem.message : String(problem))).finally(() => setBusy(false));
  }
  return { on, change, disabled: busy, error };
}

type Row = { title: string; detail: string; on: boolean; change: (on: boolean) => void; disabled?: boolean; error?: string; children?: ReactNode };

export function SwitchRow({ title, detail, on, change, disabled, error, children }: Row) {
  const id = useId();
  return <div className="setting">
    <label>
      <span><strong id={id}>{title}</strong><small id={id + "d"}>{detail}</small></span>
      <input type="checkbox" role="switch" aria-labelledby={id} aria-describedby={id + "d"} checked={on} disabled={disabled} onChange={() => change(!on)} />
    </label>
    {children}
    {error && <p role="alert" className="error">{error}</p>}
  </div>;
}

export const PermissionRow = ({ name, ...text }: { name: Permission; title: string; detail: string }) =>
  <SwitchRow {...text} {...usePermission(name)} />;
