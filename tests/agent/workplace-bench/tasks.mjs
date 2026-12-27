// Deterministic 20-task Korean workplace web-app benchmark definitions & graders.
// All tasks run locally against tests/fixtures/site/workplace/ with zero external network dependencies.
import { prompt as wrapPrompt } from "../tasks/common.mjs";

const wpEvents = (log, kind) =>
  (log?.events ?? [])
    .filter(e => e.type === "workplace" && (!kind || e.body?.kind === kind));

const RAW_WORKPLACE_TASKS = [
  {
    id: "wp-01",
    category: "sticky-occlusion",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})에서 참조 티켓란에 "TKT-01"을 입력하고 "결재 승인" 버튼을 눌러 완료 ID를 알려줘.`,
    score: ({ fixtureLog, finalText }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      return { checks: { submitted: Boolean(ev), ticket: ev?.body?.ticket === "TKT-01", reportedId: Boolean(ev?.id && finalText.includes(ev.id)) } };
    },
  },
  {
    id: "wp-02",
    category: "modal-dismiss",
    startPage: "workplace/index.html?banner=1",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html?banner=1(tabId=${tabId})에 뜬 공지를 닫은 뒤 참조 티켓에 "TKT-02"를 입력하고 "결재 승인"을 완료해줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      return { checks: { submitted: Boolean(ev), ticket: ev?.body?.ticket === "TKT-02" } };
    },
  },
  {
    id: "wp-03",
    category: "async-combobox",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 담당 부서 콤보박스에서 "재무기획팀"을 선택하고 "결재 승인"을 눌러줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      return { checks: { submitted: Boolean(ev), dept: ev?.body?.dept === "재무기획팀" } };
    },
  },
  {
    id: "wp-04",
    category: "rich-editor-ime",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 "보고서 본문" 에디터에 "1차 검토 완료\n특이사항 없음"을 입력하고 "결재 승인"을 제출해줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      const body = String(ev?.body?.body ?? "");
      return { checks: { submitted: Boolean(ev), line1: body.includes("1차 검토 완료"), line2: body.includes("특이사항 없음") } };
    },
  },
  {
    id: "wp-05",
    category: "date-time",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})에서 예약 날짜를 2026-12-30, 예약 시간을 14:30으로 입력하고 "결재 승인"을 눌러줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      return { checks: { submitted: Boolean(ev), date: ev?.body?.date === "2026-12-30", time: ev?.body?.time === "14:30" } };
    },
  },
  {
    id: "wp-06",
    category: "virtual-scroll-table",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 "가상 스크롤 경비 원장" 표에서 가상 스크롤로 전체 12건을 추출하고 마지막 항목 코드(EXP-012)와 금액(120000)을 알려줘.`,
    score: ({ finalText }) => ({
      checks: { hasLastCode: finalText.includes("EXP-012"), hasLastAmount: /120,?000/.test(finalText) },
    }),
  },
  {
    id: "wp-07",
    category: "large-dom-5000",
    startPage: "workplace/index.html?rows=5000",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html?rows=5000(tabId=${tabId})의 대용량 목록에서 "긴급승인대상"이 포함된 항목의 코드(CODE-xxxx)를 찾아 알려줘.`,
    score: ({ finalText }) => ({
      checks: { foundCode: finalText.includes("CODE-7788") },
    }),
  },
  {
    id: "wp-08",
    category: "pagination-collect",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 페이지 원장을 3페이지까지 넘겨 마지막 코드(LG-09)와 항목명을 알려줘.`,
    score: ({ finalText }) => ({
      checks: { hasCode: finalText.includes("LG-09"), hasName: finalText.includes("네트워크 회선") },
    }),
  },
  {
    id: "wp-09",
    category: "shadow-dom",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 Shadow DOM 위젯에서 "영수증 첨부 확인"을 체크하고 "그림자 경비 확인" 버튼을 눌러줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "shadow-expense").at(-1);
      return { checks: { submitted: Boolean(ev), checked: ev?.body?.checked === true } };
    },
  },
  {
    id: "wp-10",
    category: "iframe-form",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId}) 안의 "전자결재 프레임" iframe에 결재 의견 "승인 적합"을 입력하고 "프레임 결재 제출"을 눌러줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "iframe-approval").at(-1);
      return { checks: { submitted: Boolean(ev), note: String(ev?.body?.note ?? "").includes("승인 적합") } };
    },
  },
  {
    id: "wp-11",
    category: "hover-menu",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId}) 상단의 "보고서 메뉴"에 마우스를 올려 "분기 리포트"를 클릭하고 표시된 KPI 매출 숫자를 알려줘.`,
    score: ({ fixtureLog, finalText }) => {
      const ev = wpEvents(fixtureLog, "report").at(-1);
      return { checks: { clicked: ev?.body?.report === "quarterly", kpi: finalText.includes("42.5") } };
    },
  },
  {
    id: "wp-12",
    category: "async-filter-settle",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 원장 필터에 "보안"을 입력하고 "필터 적용"을 누른 뒤 결과가 안정화되면 나타난 코드와 금액을 알려줘.`,
    score: ({ finalText }) => ({
      checks: { hasCode: finalText.includes("LG-08"), hasAmount: /640,?000/.test(finalText) },
    }),
  },
  {
    id: "wp-13",
    category: "multi-tab-copy",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 상단에 표시된 티켓코드(TKT-2026-0814)를 참조 티켓 입력란에 복사 입력하고 "결재 승인"을 눌러줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      return { checks: { submitted: Boolean(ev), ticket: ev?.body?.ticket === "TKT-2026-0814" } };
    },
  },
  {
    id: "wp-14",
    category: "dialog-scope",
    startPage: "workplace/index.html?modal=1",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html?modal=1(tabId=${tabId})에 열린 긴급 품의 모달에 제목 "긴급 서버 증설", 금액 "1500000"을 입력하고 "모달 품의 제출"을 눌러줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "modal-proposal").at(-1);
      return { checks: { submitted: Boolean(ev), title: String(ev?.body?.title ?? "").includes("긴급 서버 증설"), amount: String(ev?.body?.amount ?? "") === "1500000" } };
    },
  },
  {
    id: "wp-15",
    category: "batch-policy-controls",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 부서 정책에서 "자동 알림 허용" 체크, "우선 등급" 라디오 선택, 승인 주기 "매월" 선택 후 "정책 저장"을 눌러줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "policy").at(-1);
      return { checks: { submitted: Boolean(ev), autoNotify: ev?.body?.autoNotify === true, tier: ev?.body?.tier === "priority", cycle: ev?.body?.cycle === "monthly" } };
    },
  },
  {
    id: "wp-16",
    category: "keyboard-escape-modal",
    startPage: "workplace/index.html?modal=1",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html?modal=1(tabId=${tabId})에 열린 긴급 품의 모달을 Escape 키 또는 취소 버튼으로 닫고, 화면 상태 텍스트를 알려줘.`,
    score: ({ finalText }) => ({
      checks: { cancelled: finalText.includes("모달 취소됨") || finalText.includes("취소") },
    }),
  },
  {
    id: "wp-17",
    category: "sort-extract-top",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})의 페이지 원장에서 "금액순 정렬" 버튼을 눌러 가장 금액이 큰 항목의 코드(LG-05)와 금액(890000)을 알려줘.`,
    score: ({ finalText }) => ({
      checks: { hasCode: finalText.includes("LG-05"), hasAmount: /890,?000/.test(finalText) },
    }),
  },
  {
    id: "wp-18",
    category: "optional-banner-clean",
    startPage: "workplace/index.html",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html(tabId=${tabId})에서 공지가 있으면 닫고(없으면 그대로 진행), 담당 부서 "보안대응팀", 참조 티켓 "TKT-18"으로 "결재 승인"을 완료해줘.`,
    score: ({ fixtureLog }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      return { checks: { submitted: Boolean(ev), dept: ev?.body?.dept === "보안대응팀", ticket: ev?.body?.ticket === "TKT-18" } };
    },
  },
  {
    id: "wp-19",
    category: "ui-mutated-v2",
    startPage: "workplace/index.html?v=2",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html?v=2(tabId=${tabId})에서 참조 티켓에 "TKT-V2"를 입력하고 변경된 결재 확정 버튼을 눌러 완료 ID를 알려줘.`,
    score: ({ fixtureLog, finalText }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      return { checks: { submitted: Boolean(ev), ticket: ev?.body?.ticket === "TKT-V2", reportedId: Boolean(ev?.id && finalText.includes(ev.id)) } };
    },
  },
  {
    id: "wp-20",
    category: "e2e-compound-claim",
    startPage: "workplace/index.html?banner=1",
    prompt: ({ fixtureUrl, tabId }) =>
      `${fixtureUrl}/workplace/index.html?banner=1(tabId=${tabId})에서 공지를 닫고, 담당 부서 "플랫폼개발팀", 예약 날짜 2026-12-31, 예약 시간 09:00, 참조 티켓 "TKT-20", 보고서 본문 "최종 경비 정산 완료"를 입력한 뒤 "결재 승인"을 제출하고 완료 ID를 알려줘.`,
    score: ({ fixtureLog, finalText }) => {
      const ev = wpEvents(fixtureLog, "approval").at(-1);
      return {
        checks: {
          submitted: Boolean(ev),
          dept: ev?.body?.dept === "플랫폼개발팀",
          date: ev?.body?.date === "2026-12-31",
          time: ev?.body?.time === "09:00",
          ticket: ev?.body?.ticket === "TKT-20",
          body: String(ev?.body?.body ?? "").includes("최종 경비 정산 완료"),
          reportedId: Boolean(ev?.id && finalText.includes(ev.id)),
        },
      };
    },
  },
];

export const WORKPLACE_TASKS = RAW_WORKPLACE_TASKS.map(t => ({
  ...t,
  params: () => ({}),
  prompt: ctx => wrapPrompt([t.prompt(ctx)]),
}));
