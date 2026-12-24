import { describe, expect, it } from "vitest";
import { evaluateWatchCondition, type WatchCondition } from "../src/background/page-watch";
import type { PageBaseline } from "../src/background/page-diff";

const base = (overrides: Partial<PageBaseline>): PageBaseline => ({
  id: "b1",
  tabId: 1,
  url: "https://portal.example.com/notices",
  title: "사내 공지",
  capturedAt: 1_000,
  persistent: true,
  lines: ["사내 공지", "미결재 건수: 3건", "정상 운영 중"],
  tables: [{ columns: ["번호", "제목"], rows: [["101", "점검 안내"]] }],
  ...overrides,
});

describe("Zero-LLM page watch condition evaluator", () => {
  it("does not trigger when page content is unchanged", () => {
    const before = base({});
    const after = base({ capturedAt: 2_000 });
    const res = evaluateWatchCondition(before, after, { kind: "any_change" });
    expect(res.triggered).toBe(false);
  });

  it("triggers on keyword_added and table_row_added without calling any LLM", () => {
    const before = base({});
    const after = base({
      lines: ["사내 공지", "미결재 건수: 5건", "긴급 배포 공지 등록"],
      tables: [
        {
          columns: ["번호", "제목"],
          rows: [
            ["101", "점검 안내"],
            ["102", "긴급 배포 공지"],
          ],
        },
      ],
    });
    const kw = evaluateWatchCondition(before, after, { kind: "keyword_added", keyword: "긴급" });
    expect(kw.triggered).toBe(true);
    expect(kw.summary).toContain("긴급");

    const row = evaluateWatchCondition(before, after, { kind: "table_row_added" });
    expect(row.triggered).toBe(true);
    expect(row.diff.tableChanges.some(r => r[0] === "추가")).toBe(true);
  });

  it("evaluates numeric threshold changes on labeled metrics", () => {
    const before = base({ lines: ["대기 티켓: 4건"] });
    const after = base({ lines: ["대기 티켓: 12건"] });
    const cond: WatchCondition = {
      kind: "number_threshold",
      label: "대기 티켓",
      operator: ">=",
      threshold: 10,
    };
    const hit = evaluateWatchCondition(before, after, cond);
    expect(hit.triggered).toBe(true);
    expect(hit.matchedNumber).toBe(12);

    const miss = evaluateWatchCondition(before, base({ lines: ["대기 티켓: 7건"] }), cond);
    expect(miss.triggered).toBe(false);
  });
});
