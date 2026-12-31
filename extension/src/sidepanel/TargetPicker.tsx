import { useEffect, useRef, useState } from "react";
import { CloseIcon, DownIcon, TabIcon } from "./Icons";
import { listRequestTargets, type TargetChoice } from "./request-target";

const AUTO = "자동";
const windowLabel = (win: TargetChoice, normalIndex: number) =>
  (win.type === "popup" ? "팝업 창" : `창 ${normalIndex}`) + (win.focused ? " · 현재 창" : "");

type Props = {
  chosen: number | null;
  onChange(tabId: number | null, closed?: boolean): void;
  /** What the automatic target shows now: the page in front. */
  current?: { title?: string; url?: string };
};

/** The page the next request works on, named above the message. Pressing it lists every tab, including those of
 * popup-type windows that have no toolbar. Nothing chosen means the page in front when the message is sent.
 * The choice lives only in this panel. */
export function TargetPicker({ chosen, onChange, current }: Props) {
  const [windows, setWindows] = useState<TargetChoice[]>([]);
  const chosenRef = useRef(chosen); chosenRef.current = chosen;
  const changeRef = useRef(onChange); changeRef.current = onChange;
  useEffect(() => {
    let active = true, latest = 0, timer: ReturnType<typeof setTimeout> | undefined, first: number | undefined;
    // Only the newest read may replace the list, so a slow older read cannot bring back a closed tab.
    const load = () => { const read = ++latest; first = undefined; void listRequestTargets().then(list => { if (active && read === latest) setWindows(list); }, () => {}); };
    // Page loads fire many tab updates; one read after they settle is enough, but at most a second late.
    const later = () => {
      clearTimeout(timer); first ??= Date.now();
      timer = setTimeout(load, Math.max(0, Math.min(300, first + 1000 - Date.now())));
    };
    const removed = (tabId: number) => { if (tabId === chosenRef.current) changeRef.current(null, true); later(); };
    type ListenerEvent = { addListener(fn: (...args: never[]) => void): void; removeListener(fn: (...args: never[]) => void): void };
    const events: Array<[ListenerEvent | undefined, (...args: never[]) => void]> = [
      [chrome.tabs?.onCreated, later], [chrome.tabs?.onUpdated, later], [chrome.tabs?.onRemoved, removed as (...args: never[]) => void],
      [chrome.tabs?.onAttached, later], [chrome.tabs?.onDetached, later],
      [chrome.windows?.onCreated, later], [chrome.windows?.onRemoved, later], [chrome.windows?.onFocusChanged, later],
    ];
    load();
    for (const [event, listener] of events) event?.addListener(listener);
    return () => { active = false; clearTimeout(timer); for (const [event, listener] of events) event?.removeListener(listener); };
  }, []);
  let normal = 0;
  const tab = chosen === null ? undefined : windows.flatMap(win => win.tabs).find(item => item.tabId === chosen);
  const readable = /^https?:/i.test(current?.url ?? "");
  const name = chosen === null
    ? readable && current?.title?.trim() || "지금 보는 탭"
    : tab ? tab.title || new URL(tab.url).host : "선택한 탭";
  const title = chosen === null ? "자동: 보낼 때 보고 있는 탭에서 작업합니다. 눌러서 다른 탭을 고를 수 있습니다." : `작업 대상: ${name}`;
  // The list is the browser's own select, laid over the chip that names its choice.
  return <span className={`target-picker${chosen === null ? "" : " chosen"}`} title={title}>
    <TabIcon size={13} /><span className="target-name" aria-hidden="true">{name}</span>
    {chosen === null && <DownIcon size={11} />}
    <select aria-label="작업 대상" value={chosen === null ? "" : String(chosen)}
      onChange={event => onChange(event.target.value === "" ? null : Number(event.target.value))}>
      <option value="">{AUTO}</option>
      {windows.map(win => <optgroup key={win.windowId} label={windowLabel(win, win.type === "popup" ? normal : ++normal)}>
        {win.tabs.map(item => <option key={item.tabId} value={String(item.tabId)}>{item.title || new URL(item.url).host}</option>)}
      </optgroup>)}
      {chosen !== null && !tab && <option value={String(chosen)}>선택한 탭(지금 쓸 수 없음)</option>}
    </select>
    {chosen !== null && <button type="button" className="chip-clear" aria-label="작업 대상을 자동으로" title="보낼 때 보고 있는 탭으로 되돌리기" onClick={() => onChange(null)}><CloseIcon size={11} /></button>}
  </span>;
}
