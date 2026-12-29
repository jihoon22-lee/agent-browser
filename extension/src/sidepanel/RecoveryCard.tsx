import { useEffect, useState } from "react";
import type { Issue } from "./browser-activity";
import { resumePrompt, reviewPage, stepName, type PageReview } from "./recovery";
import { CalloutWidget } from "./a2ui/widgets/DocWidgets";
import { KeyValueView } from "./a2ui/widgets/PanelSurface";

const safeHost = (url: string) => { try { return new URL(url).host || url; } catch { return url; } };

type Props = { onRead: () => void; issue: Issue; chosen: number | null; disabled: boolean; onResume: (text: string, page: PageReview, refresh: (page: PageReview) => void) => Promise<void> };
export function RecoveryCard({ issue, chosen, disabled, onResume, onRead }: Props) {
  const [page, setPage] = useState<PageReview>(), [text, setText] = useState("");
  const [reading, setReading] = useState(false), [error, setError] = useState("");
  useEffect(() => { setPage(undefined); setError(""); }, [chosen]);
  const preview = async () => {
    onRead(); setReading(true); setError(""); setPage(undefined);
    try { setPage(await reviewPage(chosen)); }
    catch (e) { setError(e instanceof Error ? e.message : "화면을 확인하지 못했습니다."); }
    finally { setReading(false); }
  };
  return <aside className="resume-card" aria-label="중단된 작업 확인" data-surface-origin="panel">
    <h3>중단된 작업 확인</h3>
    <KeyValueView items={[
      { label: "마지막 검증", value: issue.last ? stepName(issue.last) : "확인된 조건 없음" },
      { label: "중단 단계", value: `${stepName(issue)} · ${issue.unknown ? "실행 불확실" : issue.code}` },
    ]} />
    {issue.manualReload && <CalloutWidget title="수동 새로고침 필요" text="입력 동작이 중단됐습니다. 먼저 Chrome에서 직접 내용을 확인하고 저장한 뒤 해당 탭을 새로고침하세요." tone="danger" />}
    <p className="muted">이미 실행됐을 수 있는 조작은 반복하지 마세요. 아래 작업 대상을 선택하고 확인한 뒤 남은 작업만 새로 요청할 수 있습니다.</p>
    <button type="button" disabled={disabled || reading} onClick={() => void preview()}>{reading ? "확인 중…" : "현재 화면 확인"}</button>
    {error && <p role="alert">{error}</p>}
    {page && <div className="resume-preview">
      <strong>탭 {page.tabId} · {safeHost(page.url)}</strong>
      <bdi>{page.title}</bdi>
      <p>{page.excerpt || "표시할 본문이 없습니다."}</p>
      <small>현재 페이지의 앞부분입니다. 미리 보기는 전송되지 않습니다.</small>
      <label>이어갈 작업<textarea aria-label="이어갈 작업" value={text} rows={3} maxLength={4000} disabled={disabled} onChange={e => setText(e.target.value)} /></label>
      <div className="toolbar">
        <button type="button" className="primary" disabled={disabled || !text.trim()} onClick={() => {
          setPage(undefined);
          void onResume(resumePrompt(issue, text), page, setPage);
        }}>새 요청으로 이어가기</button>
        <button type="button" onClick={() => { setPage(undefined); setText(""); }}>취소</button>
      </div>
    </div>}
  </aside>;
}
