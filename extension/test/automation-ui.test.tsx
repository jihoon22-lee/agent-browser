// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { DomainContextBar } from "../src/sidepanel/DomainContextBar";
import { RecorderReviewModal } from "../src/sidepanel/RecorderReviewModal";
import { buildBugReportHtml, buildBugReportMarkdown, formatErrorLogContext, formatFailedRequestsContext } from "../src/sidepanel/QaLoopPanel";
import { AuditReplayView } from "../src/canvas/AuditReplayView";

function setupChromeMock(handler: (msg: Record<string, unknown>) => unknown) {
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      sendMessage: vi.fn(async (msg: Record<string, unknown>) => handler(msg)),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      getURL: (p: string) => `chrome-extension://test/${p}`,
    },
    storage: {
      local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      session: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    tabs: {
      update: vi.fn(async () => ({})),
      create: vi.fn(async () => ({})),
    },
  };
}

describe("v0.12.0 automation UI components", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("DomainContextBar renders nothing when no playbooks or notes match, and approves site notes only on click", async () => {
    const savedCalls: unknown[] = [];
    setupChromeMock(msg => {
      if (msg.kind === "bridge" && msg.method === "playbook.match") {
        return { ok: true, result: { playbooks: [] } };
      }
      if (msg.kind === "bridge" && msg.method === "sitenote.match") {
        return { ok: true, result: { notes: [], context: "" } };
      }
      if (msg.kind === "bridge" && msg.method === "sitenote.save") {
        savedCalls.push(msg.params);
        return { ok: true, result: { note: (msg.params as { note: unknown }).note } };
      }
      return { ok: true, result: {} };
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <DomainContextBar connected={true} activeUrl="https://erp.example.com/home" />,
      );
    });
    expect(host.innerHTML).toBe("");

    await act(async () => {
      root.render(
        <DomainContextBar
          connected={true}
          activeUrl="https://erp.example.com/home"
          pendingSuggestion={{
            origin: "https://erp.example.com",
            title: "검색 버튼 필수",
            notes: "엔터 대신 검색 버튼을 눌러야 합니다.",
          }}
        />,
      );
    });
    expect(savedCalls).toHaveLength(0);
    const approveBtn = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("승인 후 저장"))!;
    await act(async () => { approveBtn.click(); });
    expect(savedCalls).toHaveLength(1);
    expect((savedCalls[0] as { note: { approvedByUser: boolean } }).note.approvedByUser).toBe(true);
    root.unmount();
  });

  it("RecorderReviewModal lets user edit steps, strips sensitive defaults, and saves to Bridge", async () => {
    let savedPayload: unknown = null;
    setupChromeMock(msg => {
      if (msg.kind === "bridge" && msg.method === "playbook.save") {
        savedPayload = msg.params;
        return { ok: true, result: { playbook: (msg.params as { playbook: unknown }).playbook } };
      }
      return { ok: true, result: {} };
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const onSaved = vi.fn();

    await act(async () => {
      root.render(
        <RecorderReviewModal
          initialDraft={{
            id: "demo-pb",
            name: "경비 입력",
            description: "테스트",
            startUrl: "https://erp.example.com/expense",
            urlPatterns: ["https://erp.example.com/expense*"],
            variables: [
              { name: "비밀번호", label: "비밀번호", defaultValue: "should-strip", required: true, sensitive: true },
              { name: "부서", label: "부서", defaultValue: "플랫폼", required: true, sensitive: false },
              { name: "미사용변수", label: "미사용변수", defaultValue: "stale", required: true, sensitive: false },
            ],
            steps: [
              { id: "s0", tool: "fill", find: "비밀번호", text: "{{비밀번호}}", highRisk: false },
              { id: "s1", tool: "fill", find: "부서", text: "{{부서}}", highRisk: false },
              { id: "s2", tool: "click", find: "제출", highRisk: true },
            ],
            markdown: "1. 입력",
            allowUnattendedWrite: false,
          }}
          onSaved={onSaved}
          onCancel={() => {}}
        />,
      );
    });

    const saveBtn = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("플레이북 저장"))!;
    await act(async () => { saveBtn.click(); });
    expect(onSaved).toHaveBeenCalledTimes(1);
    const saved = (savedPayload as { playbook: { variables: Array<{ name: string; defaultValue: string }> } }).playbook;
    expect(saved.variables.find(v => v.name === "비밀번호")?.defaultValue).toBe("");
    expect(saved.variables.find(v => v.name === "미사용변수")).toBeUndefined();
    root.unmount();
  });

  it("QaLoopPanel formats privacy-safe debug contexts and script-free HTML bug reports", () => {
    const summary = {
      tabId: 5,
      title: "테스트 앱",
      url: "https://app.local/orders",
      attached: true,
      recordingSince: "2026-12-24T00:00:00Z",
      errors: [{ level: "error", text: "TypeError: <script>alert(1)</script>", at: "2026-12-24T00:00:01Z" }],
      failedRequests: [{ method: "POST", url: "https://app.local/api/save", status: 500 as const, type: "Fetch" }],
      totalConsole: 3,
      totalNetwork: 4,
    };
    expect(formatErrorLogContext(summary)).toContain("[@에러로그]");
    expect(formatFailedRequestsContext(summary)).toContain("POST https://app.local/api/save -> 500");

    const md = buildBugReportMarkdown({
      title: "주문 화면",
      url: "https://app.local/orders",
      beforeImg: "",
      afterImg: "",
      attached: true,
      errors: summary.errors,
      failedRequests: summary.failedRequests,
      passed: false,
    });
    expect(md).toContain("FAIL");
    const html = buildBugReportHtml({
      title: "<script>bad()</script>",
      url: "https://app.local/orders",
      beforeImg: "data:image/png;base64,\" onerror=\"alert(1)",
      afterImg: "data:image/png;base64,AAAA",
      attached: true,
      errors: summary.errors,
      failedRequests: summary.failedRequests,
      passed: false,
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("onerror=");
    expect(html).toContain("data:image/png;base64,AAAA");

    // Unattached debugger must never claim PASS.
    const unverifiedMd = buildBugReportMarkdown({
      title: "주문 화면",
      url: "https://app.local/orders",
      beforeImg: "",
      afterImg: "",
      attached: false,
      errors: [],
      failedRequests: [],
      passed: false,
    });
    expect(unverifiedMd).toContain("미수집");
    expect(unverifiedMd).not.toContain("PASS");
  });

  it("AuditReplayView scrubs steps and only displays safe inline thumbnails", async () => {
    setupChromeMock(msg => {
      if (msg.kind === "bridge" && msg.method === "audit.list") {
        return {
          ok: true,
          result: {
            runs: [{ id: "aud-1", source: "playbook", title: "경비 입력", status: "ok", startedAt: 1000, finishedAt: 2000, summary: "완료", steps: [] }],
          },
        };
      }
      if (msg.kind === "bridge" && msg.method === "audit.get") {
        return {
          ok: true,
          result: {
            run: {
              id: "aud-1",
              source: "playbook",
              title: "경비 입력",
              status: "ok",
              startedAt: 1000,
              finishedAt: 2000,
              summary: "완료",
              steps: [
                { index: 1, atMs: 1200, kind: "write", tool: "fill", target: "부서", outcome: "ok", paramsRedacted: { text: "플랫폼" } },
                { index: 2, atMs: 1800, kind: "write", tool: "click", target: "저장", outcome: "ok", thumbnailDataUrl: "https://evil.example/x.png" },
              ],
            },
          },
        };
      }
      return { ok: true, result: {} };
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(<AuditReplayView auditId="aud-1" />); });
    expect(host.textContent).toContain("경비 입력");
    expect(host.textContent).toContain("1 / 2");
    expect(host.querySelectorAll("img")).toHaveLength(0);
    root.unmount();
  });
});
