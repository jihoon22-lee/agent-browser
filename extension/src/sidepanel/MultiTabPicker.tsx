import { useEffect, useState } from "react";
import { MAX_MULTI_TABS, type MultiTabItem, type MultiTabListEntry } from "../background/multi-tab";
import { TabIcon } from "./Icons";

const EMPTY_IDS: number[] = [];

export function MultiTabPicker({
  open,
  preselectedIds = EMPTY_IDS,
  onClose,
  onAttach,
  onCompare,
}: {
  open: boolean;
  preselectedIds?: number[];
  onClose: () => void;
  onAttach: (items: MultiTabItem[], skippedCount: number) => void;
  onCompare: (items: MultiTabItem[], skippedCount: number) => void;
}) {
  const [tabs, setTabs] = useState<MultiTabListEntry[]>([]);
  const [selected, setSelected] = useState<number[]>(preselectedIds);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setSelected(preselectedIds.slice(0, MAX_MULTI_TABS));
    setError("");
    setLoading(true);
    void chrome.runtime.sendMessage({ kind: "multi-tab-list" }).then(res => {
      if (res?.ok && Array.isArray(res.result?.tabs)) {
        setTabs(res.result.tabs as MultiTabListEntry[]);
      } else {
        setError(res?.error?.message ?? "열린 탭 목록을 불러오지 못했습니다.");
      }
    }).catch(() => {
      setError("열린 탭 목록을 불러오지 못했습니다.");
    }).finally(() => setLoading(false));
  }, [open, preselectedIds]);

  if (!open) return null;

  const toggle = (id: number) => {
    setSelected(prev =>
      prev.includes(id)
        ? prev.filter(x => x !== id)
        : prev.length >= MAX_MULTI_TABS
          ? prev
          : [...prev, id],
    );
  };

  const run = async (mode: "attach" | "compare") => {
    if (!selected.length || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await chrome.runtime.sendMessage({ kind: "multi-tab-extract", tabIds: selected });
      if (!res?.ok || !Array.isArray(res.result?.items) || res.result.items.length === 0) {
        throw new Error(res?.error?.message ?? "선택한 탭의 내용을 읽지 못했습니다.");
      }
      if (mode === "compare") onCompare(res.result.items as MultiTabItem[], Number(res.result.skippedCount ?? 0));
      else onAttach(res.result.items as MultiTabItem[], Number(res.result.skippedCount ?? 0));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "멀티탭 첨부에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="multitab-picker" aria-label="멀티탭 선택">
      <div className="multitab-head">
        <strong><TabIcon size={12} /> 열린 탭 일괄 첨부·비교 ({selected.length}/{MAX_MULTI_TABS})</strong>
        <button type="button" className="quiet" onClick={onClose}>닫기</button>
      </div>
      {loading && <p className="muted">열린 탭을 불러오는 중…</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!loading && tabs.length === 0 && !error && (
        <p className="muted">첨부할 수 있는 일반 HTTP(S) 탭이 없습니다.</p>
      )}
      {tabs.length > 0 && (
        <ul className="multitab-list">
          {tabs.map(tab => {
            const checked = selected.includes(tab.id);
            return (
              <li key={tab.id}>
                <label className="choice">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && selected.length >= MAX_MULTI_TABS}
                    onChange={() => toggle(tab.id)}
                  />
                  <span className="multitab-item-text">
                    <strong>{tab.title}</strong>
                    <small className="muted">
                      {tab.groupTitle ? `[${tab.groupTitle}] ` : ""}탭 #{tab.id} · {tab.url}
                    </small>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="toolbar">
        <button type="button" disabled={busy || selected.length === 0} onClick={() => void run("attach")}>
          {busy ? "읽는 중…" : `선택 ${selected.length}개 첨부`}
        </button>
        <button type="button" className="primary" disabled={busy || selected.length < 2} onClick={() => void run("compare")}>
          A2UI 비교표 요청
        </button>
      </div>
    </section>
  );
}
