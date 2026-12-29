import { isWeb } from "../background/tabs";
import type { Issue } from "./browser-activity";
import { resolveRequestTarget, TARGET_UNAVAILABLE, type RequestTarget } from "./request-target";

export type PageReview = RequestTarget & { documentId:string; url:string; title:string; excerpt:string; fingerprint:string };
export type Resume = { key: string; review: PageReview; refresh: (page: PageReview) => void };
const CHANGED = "확인한 탭 또는 화면이 바뀌었습니다. 현재 화면을 다시 확인하세요.";

// Ignore only badges and clearly identified clocks. A delivery time, amount,
// record number or status in ordinary prose remains part of the comparison.
const titleWithoutBadge = (title:string) => title.replace(/^\(\d{1,5}\+?\)\s*(?=\S)/, "");
function stableExcerpt(page:{excerpt:string;timers?:string[]}) {
  let text = page.excerpt;
  for (const timer of page.timers ?? []) {
    if (/^\d{1,3}:\d{2}(?::\d{2})?$/.test(timer) && text.split(timer).length === 2)
      text = text.replace(timer, "<timer>");
  }
  return text.replace(/((?:현재\s*(?:시간|시각)|타이머|current time|timer)\s*[:：]?\s*)\d{1,3}:\d{2}(?::\d{2})?(?![\d:])/gi, "$1<clock>");
}

/** Only a deliberate preview reads a tab. Keep its text in the mounted card, never in the new prompt. */
export async function reviewPage(chosen:number|null, previous?:PageReview, refresh?:(page:PageReview)=>void):Promise<PageReview> {
  const target = await resolveRequestTarget(chosen);
  if (!target) throw new Error(TARGET_UNAVAILABLE);
  if (previous && (target.tabId !== previous.tabId || target.windowId !== previous.windowId)) throw new Error(CHANGED);
  const [frame] = await chrome.scripting.executeScript({
    target:{tabId:target.tabId,frameIds:[0]},
    func:() => ({
      url: location.href,
      title: document.title,
      timers: Array.from(document.querySelectorAll<HTMLElement>('[role="timer"],time')).filter(el => {
        if (!el.getClientRects().length) return false;
        if (el.getAttribute("role") === "timer" || /^(?:현재\s*(?:시각|시간)|current time|clock)$/i.test(el.getAttribute("aria-label") ?? "")) return true;
        // An unlabelled clock at the beginning of the page is distinct from
        // a dated event, a scheduled time in a table or a delivery estimate.
        const value = el.innerText.trim();
        return el.matches(":is(body,header,main) > time:first-child:not([datetime],[aria-label])")
          && /^([01]?\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)
          && document.body.innerText.trimStart().startsWith(value);
      }).slice(0,8).map(el=>el.innerText.trim().slice(0,12)),
      excerpt: (document.body?.innerText ?? "").trim(),
    }),
  }).catch(() => { throw new Error(TARGET_UNAVAILABLE); });
  if (frame?.frameId !== 0 || !frame.documentId || !frame.result || !isWeb(frame.result.url)) throw new Error(TARGET_UNAVAILABLE);
  const {url, title, excerpt} = frame.result;
  // Compare the entire rendered status even if it falls beyond the preview.
  // Keep only the short preview and an in-memory fingerprint in the panel.
  const plainTitle = titleWithoutBadge(title);
  const stable = JSON.stringify([plainTitle,stableExcerpt(frame.result)]);
  let fingerprint = stable;
  if (stable.length > 320 || plainTitle.length > 120) {
    const hash = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(stable));
    fingerprint = Array.from(new Uint8Array(hash)).join(".");
  }
  const page = {...target,documentId:frame.documentId,url,title:title.slice(0,120),excerpt:excerpt.slice(0,320),fingerprint};
  if (previous && (page.documentId !== previous.documentId || page.url !== previous.url || fingerprint !== previous.fingerprint)) {
    refresh?.(page);
    if (page.documentId === previous.documentId && page.url === previous.url && page.excerpt === previous.excerpt && page.title === previous.title)
      throw new Error("미리 보기 밖의 화면 내용이 바뀌었습니다. 탭에서 변경된 내용을 확인한 뒤 이어가세요.");
    throw new Error(CHANGED);
  }
  return page;
}

export async function reviewedTarget(chosen:number|null, previous:PageReview, refresh?:(page:PageReview)=>void):Promise<RequestTarget> {
  const {tabId,windowId} = await reviewPage(chosen,previous,refresh);
  return {tabId,windowId};
}

export const stepName = (step:{label:string;step?:number}) => (step.step ? step.step + "단계 · " : "") + step.label;
export function resumePrompt(issue:Issue, text:string) {
  const last = issue.last ? "마지막으로 확인한 조건은 " + stepName(issue.last) + "입니다. " : "";
  return [
    "중단된 작업을 새 요청으로 이어갑니다. " + last + stepName(issue) + "의 결과는 다시 확인해야 합니다.",
    "먼저 browser_snapshot으로 현재 화면을 읽고 이전 참조를 버리세요. 이미 실행했거나 실행 여부가 불확실한 입력·클릭·제출은 반복하지 마세요. 판단이 어려우면 멈추고 질문하세요.",
    "지금 요청한 범위만 진행하세요.",
    text.trim(),
  ].join("\n");
}
