import { useState } from "react";
import type { Activity, Issue } from "./browser-activity";
import { resumePrompt, reviewPage, stepName, type PageReview } from "./recovery";

const duration = (ms:number, n:number) => n === 0 ? "정보 없음" : ms < 1000 ? Math.round(ms)+"ms" : (ms/1000).toFixed(1)+"초";
const display = (n?:number) => n === undefined ? "정보 없음" : n.toLocaleString("ko-KR");

export function ActivityPanel({activity:a,tokens,wholeSession}:{activity:Activity;tokens?:number;wholeSession:boolean}) {
  const errors = Object.entries(a.errors).sort((a,b) => b[1]-a[1]);
  return <details className="workspace-section browser-activity">
    <summary>브라우저 작업 성과</summary>
    <p className="muted">이 세션에서 불러온 기록만 이 패널에서 집계합니다. 묶음은 한 호출이며 검증은 단계별로 셉니다.</p>
    <dl className="activity-grid">
      <div><dt>브라우저 호출</dt><dd>{display(a.calls)}회</dd></div>
      <div><dt>조건 검증</dt><dd>{display(a.verified)}건</dd></div>
      <div><dt>실패·중단</dt><dd>{display(a.failed)}회</dd></div>
      <div><dt>실행 불확실</dt><dd>{display(a.unknown)}회</dd></div>
      <div><dt>호출 시간 합계</dt><dd>{duration(a.totalMs,a.measured)}</dd></div>
      <div><dt>조건 대기 합계</dt><dd>{a.waits ? duration(a.waitMs,a.measuredWaits) : "대기 없음"}</dd></div>
      <div><dt>실패 후 재확인</dt><dd>{display(a.rechecked)}회</dd></div>
      <div><dt>{wholeSession ? "전체 세션" : "불러온 기록"} 토큰</dt><dd>{display(tokens)}</dd></div>
    </dl>
    <p className="muted">{a.calls ? "시간 기록이 있는 호출 " + a.measured + "/" + a.calls + "회" + (a.waits ? "와 개별 대기 " + a.measuredWaits + "/" + a.waits + "회" : "") + "를 합산했습니다." : "아직 집계할 브라우저 호출이 없습니다."} 코드 내부 호출은 보고된 상태만 집계합니다.</p>
    <p className="muted">재확인은 같은 요청의 같은 작업에서 실패 후 다시 읽거나 조건을 확인한 횟수입니다. 최종 완료 여부는 별도로 확인하세요.</p>
    {errors.length > 0 && <ul aria-label="실패 원인별 횟수">{errors.map(([name,n])=><li key={name}>{name} · {n}회</li>)}</ul>}
  </details>;
}

type Props = {onRead:()=>void; issue:Issue; chosen:number|null; disabled:boolean; onResume:(text:string,page:PageReview)=>Promise<void>};
export function RecoveryCard({issue,chosen,disabled,onResume,onRead}:Props) {
  const [page,setPage] = useState<PageReview>(), [text,setText] = useState("");
  const [reading,setReading] = useState(false), [error,setError] = useState("");
  const preview = async () => {
    onRead(); setReading(true); setError(""); setPage(undefined);
    try { setPage(await reviewPage(chosen)); }
    catch (e) { setError(e instanceof Error ? e.message : "화면을 확인하지 못했습니다."); }
    finally { setReading(false); }
  };
  return <aside className="resume-card" aria-label="중단된 작업 확인">
    <h3>중단된 작업 확인</h3>
    <p>마지막 검증 · {issue.last ? stepName(issue.last) : "확인된 조건 없음"}</p>
    <p>{stepName(issue)} · {issue.unknown ? "실행 불확실" : issue.code}</p>
    {issue.manualReload && <p role="alert">입력 동작이 중단됐습니다. 먼저 Chrome에서 직접 내용을 확인하고 저장한 뒤 해당 탭을 새로고침하세요.</p>}
    <p className="muted">이미 실행됐을 수 있는 조작은 반복하지 마세요. 아래 작업 대상을 선택하고 확인한 뒤 남은 작업만 새로 요청할 수 있습니다.</p>
    <button type="button" disabled={disabled || reading} onClick={() => void preview()}>{reading ? "확인 중…" : "현재 화면 확인"}</button>
    {error && <p role="alert">{error}</p>}
    {page && <div className="resume-preview">
      <strong>탭 {page.tabId} · {new URL(page.url).host}</strong>
      <bdi>{page.title}</bdi>
      <p>{page.excerpt || "표시할 본문이 없습니다."}</p>
      <small>현재 페이지의 앞부분입니다. 미리 보기는 전송되지 않습니다.</small>
      <label>이어갈 작업<textarea aria-label="이어갈 작업" value={text} rows={3} maxLength={4000} disabled={disabled} onChange={e=>setText(e.target.value)} /></label>
      <div className="toolbar">
        <button type="button" className="primary" disabled={disabled || !text.trim()} onClick={() => {
          setPage(undefined);
          void onResume(resumePrompt(issue,text),page);
        }}>새 요청으로 이어가기</button>
        <button type="button" onClick={()=>{setPage(undefined);setText("");}}>취소</button>
      </div>
    </div>}
  </aside>;
}
