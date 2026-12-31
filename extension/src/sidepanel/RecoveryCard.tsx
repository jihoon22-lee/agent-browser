import { useEffect, useState } from "react";
import type { Issue } from "./browser-activity";
import { resumePrompt, reviewPage, stepName, type PageReview } from "./recovery";
import { letInputGoOn } from "./BrowserExtras";
import { errorName, pageError } from "./error-text";

const safeHost = (url: string) => { try { return new URL(url).host || url; } catch { return url; } };

type Props = { onRead: () => void; issue: Issue; chosen: number | null; disabled: boolean; onResume: (text: string, page: PageReview, refresh: (page: PageReview) => void) => Promise<void> };
export function RecoveryCard({ issue, chosen, disabled, onResume, onRead }: Props) {
  const [page, setPage] = useState<PageReview>(), [text, setText] = useState("");
  const [reading, setReading] = useState(false), [error, setError] = useState("");
  useEffect(() => { setPage(undefined); setError(""); }, [chosen]);
  const preview = async () => {
    onRead(); setReading(true); setError(""); setPage(undefined);
    try { setPage(await reviewPage(chosen)); }
    catch (e) { setError(e instanceof Error ? pageError(e.message) : "화면을 확인하지 못했습니다."); }
    finally { setReading(false); }
  };
  return <aside className="resume-card" aria-label="중단된 작업 확인" data-surface-origin="panel">
    <h3>중단된 작업 확인</h3>
    <dl>
      <dt>멈춘 곳</dt><dd>{stepName(issue)} · {issue.unknown ? "실행 불확실" : errorName(issue.code)}</dd>
      {issue.last && <><dt>마지막으로 확인된 것</dt><dd>{stepName(issue.last)}</dd></>}
    </dl>
    <p>{issue.manualReload ? "입력이 중간에 멈췄습니다. 어디까지 입력됐는지 페이지에서 확인한 뒤 이어가세요."
      : issue.unknown ? "이미 실행됐을 수 있습니다. 지금 화면을 확인하고 남은 작업만 이어서 요청하세요."
      : "지금 화면을 확인하고 남은 작업만 이어서 요청할 수 있습니다."}</p>
    <button type="button" disabled={disabled || reading} onClick={() => void preview()}>{reading ? "확인 중…" : "현재 화면 확인"}</button>
    {error && <p role="alert">{error}</p>}
    {page && <div className="resume-preview">
      <strong><bdi>{page.title || safeHost(page.url)}</bdi></strong>
      <small>{safeHost(page.url)}</small>
      <p>{page.excerpt || "표시할 본문이 없습니다."}</p>
      <label>이어갈 작업<textarea aria-label="이어갈 작업" value={text} rows={3} maxLength={4000} disabled={disabled} onChange={e => setText(e.target.value)} /></label>
      <div className="toolbar">
        <button type="button" className="primary" disabled={disabled || !text.trim()} onClick={() => {
          setPage(undefined);
          const seen = issue.manualReload ? letInputGoOn(page.tabId) : Promise.resolve(true);
          void seen.then(() => onResume(resumePrompt(issue, text), page, setPage));
        }}>새 요청으로 이어가기</button>
        <button type="button" onClick={() => { setPage(undefined); setText(""); }}>취소</button>
      </div>
    </div>}
  </aside>;
}
