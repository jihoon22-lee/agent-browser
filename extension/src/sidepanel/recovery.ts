import { isWeb } from "../background/tabs";
import type { Issue } from "./browser-activity";
import { resolveRequestTarget, TARGET_UNAVAILABLE, type RequestTarget } from "./request-target";

export type PageReview = RequestTarget & { documentId:string; url:string; title:string; excerpt:string };
export type Resume = { key: string; review: PageReview };
const CHANGED = "확인한 탭 또는 화면이 바뀌었습니다. 현재 화면을 다시 확인하세요.";

/** Only a deliberate preview reads a tab. Keep its text in the mounted card, never in the new prompt. */
export async function reviewPage(chosen:number|null, previous?:PageReview):Promise<PageReview> {
  const target = await resolveRequestTarget(chosen);
  if (!target) throw new Error(TARGET_UNAVAILABLE);
  if (previous && (target.tabId !== previous.tabId || target.windowId !== previous.windowId)) throw new Error(CHANGED);
  const [frame] = await chrome.scripting.executeScript({
    target:{tabId:target.tabId,frameIds:[0]},
    func:() => ({
      url: location.href,
      title: document.title.slice(0,120),
      excerpt: (document.body?.innerText ?? "").trim().slice(0,320),
    }),
  }).catch(() => { throw new Error(TARGET_UNAVAILABLE); });
  if (frame?.frameId !== 0 || !frame.documentId || !frame.result || !isWeb(frame.result.url)) throw new Error(TARGET_UNAVAILABLE);
  const page = {...target,documentId:frame.documentId,...frame.result};
  if (previous && (page.documentId !== previous.documentId || page.url !== previous.url ||
      page.title !== previous.title || page.excerpt !== previous.excerpt)) throw new Error(CHANGED);
  return page;
}

export async function reviewedTarget(chosen:number|null, previous:PageReview):Promise<RequestTarget> {
  const {tabId,windowId} = await reviewPage(chosen,previous);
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
