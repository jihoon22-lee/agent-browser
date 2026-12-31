import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenCodeV2Adapter } from "../src/agents/opencode-v2/client";
import type { AgentClient, AutomationInfo } from "../src/agents/types";
import { AutomationPanel } from "../src/sidepanel/AutomationPanel";
import { automationInput, clipOutput, everyDuration, outputText, triggerText, type AutomationForm } from "../src/sidepanel/automation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const json = (body: unknown, status = 200) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("v2 automation capability", () => {
  const spec = (paths: string[]) => json({ paths: Object.fromEntries(paths.map(path => [path, {}])) });

  it("reads `automation` from the spec once when the Bridge reported the other keys, and keeps the Bridge's values", async () => {
    const seen: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => { seen.push(new URL(String(input)).pathname); return spec(["/api/experimental/automation"]); });
    const api = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { instructions: true, vcs: true } }, fetcher);
    // The Bridge's keys resolve at once, without a request, so the reads that need them never wait for the spec.
    expect(await api.detectCapabilities()).toEqual({ instructions: true, vcs: true });
    expect(seen).toEqual([]);
    expect(await api.detectPanelCapabilities()).toEqual({ instructions: true, vcs: true, automation: true, fsWrite: false });
    await api.detectPanelCapabilities();
    expect(seen).toEqual(["/openapi.json"]);
    expect(api.capabilities.automation).toBe(true);
  });

  it("is false when the spec has no automation path, and unknown (retried) when the spec cannot be read", async () => {
    const without = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { vcs: true } }, async () => spec(["/api/vcs"]));
    expect((await without.detectPanelCapabilities()).automation).toBe(false);
    let calls = 0;
    const flaky = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { vcs: true } }, async () => {
      if (++calls === 1) throw new Error("network down");
      return spec(["/api/experimental/automation"]);
    });
    expect((await flaky.detectPanelCapabilities()).automation).toBeUndefined();
    expect((await flaky.detectPanelCapabilities()).automation).toBe(true);
    expect(flaky.capabilities.vcs).toBe(true);
  });

  it("is part of the full probe when the Bridge reported nothing, which both detections share", async () => {
    let reads = 0;
    const api = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2" }, async () => { reads++; return spec(["/api/experimental/automation", "/api/vcs", "/api/vcs/status"]); });
    const [full, panel] = await Promise.all([api.detectCapabilities(), api.detectPanelCapabilities()]);
    expect(full).toMatchObject({ automation: true, vcs: true, durableLog: false });
    expect(panel).toBe(full);
    expect(reads).toBe(1);
  });
});

describe("v2 automation endpoints", () => {
  it("refuses to list without a folder: with no directory the server lists every project's automations", async () => {
    const fetcher = vi.fn(async () => json({ data: [] }));
    const api = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "", apiVersion: "v2", capabilities: { automation: true } }, fetcher);
    await expect(api.listAutomations()).rejects.toThrow("작업 폴더가 정해지지 않아");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("lists the folder's automations, creates a prompt automation for a session and controls one, without location parameters", async () => {
    const calls: Array<{ method: string; url: URL; body?: unknown }> = [];
    const info = { id: "aut_1", name: "아침 요약", sessionID: "ses_1", directory: "/w", trigger: { type: "every", every: "5 minutes" }, tz: "UTC", action: { type: "prompt", prompt: "요약", to: { session: "ses_1" } }, status: "active", runCount: 0 };
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input)), method = init?.method ?? "GET";
      calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (method === "DELETE") return new Response(null, { status: 204 });
      if (method === "GET") return json({ data: [info, { name: "no id" }, null] });
      return json({ data: { ...info, status: url.pathname.endsWith("/pause") ? "paused" : "active" } });
    });
    const api = new OpenCodeV2Adapter({ baseUrl: "http://127.0.0.1:4096", directory: "/w", apiVersion: "v2", capabilities: { automation: true } }, fetcher);
    expect(await api.listAutomations()).toEqual([info]);
    expect(await api.createAutomation({ name: "아침 요약", sessionID: "ses_1", trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Asia/Seoul" }, prompt: "요약" })).toEqual(info);
    expect((await api.controlAutomation("aut_1", "pause")).status).toBe("paused");
    await api.controlAutomation("aut_1", "resume");
    await api.controlAutomation("aut_1", "run");
    await api.deleteAutomation("aut_1");
    expect(calls.map(call => `${call.method} ${call.url.pathname}${call.url.search}`)).toEqual([
      "GET /api/experimental/automation?directory=%2Fw",
      "POST /api/experimental/automation",
      "POST /api/experimental/automation/aut_1/pause",
      "POST /api/experimental/automation/aut_1/resume",
      "POST /api/experimental/automation/aut_1/run",
      "DELETE /api/experimental/automation/aut_1",
    ]);
    expect(calls[1]!.body).toEqual({ name: "아침 요약", sessionID: "ses_1", trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Asia/Seoul" }, action: { type: "prompt", prompt: "요약" } });
  });
});

describe("automation form rules", () => {
  const form = (patch: Partial<AutomationForm> = {}): AutomationForm => ({ name: "점검", kind: "every", amount: "5", unit: "minute", cron: "", at: "", tz: "Asia/Seoul", sessionID: "ses_1", prompt: "상태를 점검해 줘", ...patch });

  it("writes every as the measured duration text, never under 1 minute", () => {
    expect([everyDuration(1, "minute"), everyDuration(5, "minute"), everyDuration(1, "hour"), everyDuration(2, "hour")]).toEqual(["1 minute", "5 minutes", "1 hour", "2 hours"]);
    expect(automationInput(form())).toEqual({ input: { name: "점검", sessionID: "ses_1", trigger: { type: "every", every: "5 minutes" }, prompt: "상태를 점검해 줘" } });
    for (const amount of ["0", "-1", "1.5", "", "abc"]) expect(automationInput(form({ amount }))).toEqual({ error: "반복 간격은 1 이상의 정수로 입력하세요. 가장 짧은 간격은 1분입니다." });
  });

  it("sends cron and at with the time zone, and checks the required fields", () => {
    expect(automationInput(form({ kind: "cron", cron: " 0 9 * * 1-5 " }))).toMatchObject({ input: { trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Asia/Seoul" } } });
    expect(automationInput(form({ kind: "at", at: "2026-12-12T09:30", tz: "" }))).toMatchObject({ input: { trigger: { type: "at", at: "2026-12-12T09:30" } } });
    expect(automationInput(form({ kind: "cron", cron: "0 9 *" }))).toEqual({ error: "cron 식을 '분 시 일 월 요일' 다섯 칸으로 입력하세요." });
    expect(automationInput(form({ kind: "at", at: "" }))).toEqual({ error: "실행 시각을 입력하세요." });
    expect(automationInput(form({ name: "  " }))).toEqual({ error: "이름을 입력하세요." });
    expect(automationInput(form({ sessionID: "" }))).toEqual({ error: "지시를 받을 세션을 선택하세요." });
    expect(automationInput(form({ prompt: " \n" }))).toEqual({ error: "보낼 지시를 입력하세요." });
  });

  it("describes triggers in Korean and clips the last output as plain text", () => {
    expect(triggerText({ type: "every", every: "5 minutes" })).toBe("5분마다");
    expect(triggerText({ type: "every", every: "1 hour" })).toBe("1시간마다");
    expect(triggerText({ type: "every", every: "90 seconds" })).toBe("90초마다");
    expect(triggerText({ type: "cron", cron: "0 9 * * 1-5" }, "Asia/Seoul")).toBe("cron 0 9 * * 1-5 · Asia/Seoul");
    expect(triggerText({ type: "at", at: "2026-10-27T09:00", tz: "Asia/Seoul" })).toBe("한 번 · 2026-10-27 09:00 · Asia/Seoul");
    expect(triggerText({ type: "event", server: "mail", event: "received" })).toBe("이벤트 · mail received");
    expect(clipOutput("a".repeat(500), 10)).toBe("aaaaaaaaaa…");
    expect(clipOutput("<b>짧은 결과</b>")).toBe("<b>짧은 결과</b>");
  });

  it("says where a prompt automation's prompt went instead of showing the raw session id", () => {
    const known = [{ id: "ses_1", title: "현재 세션" }, { id: "ses_9", title: "" }];
    expect(outputText("Prompted ses_1", known)).toBe("\"현재 세션\" 대화에 프롬프트를 보냄");
    expect(outputText("Prompted ses_404", known)).toBe("대화에 프롬프트를 보냄");
    expect(outputText("Prompted ses_9", known)).toBe("대화에 프롬프트를 보냄");
    expect(outputText("Prompted ses_1 and more", known)).toBe("Prompted ses_1 and more");
    expect(outputText("Prompted nothing", known)).toBe("Prompted nothing");
    expect(outputText("<script>실행 결과</script>", known)).toBe("<script>실행 결과</script>");
  });
});

describe("automation panel", () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };
  const sessions = [{ id: "ses_1", title: "현재 세션" }, { id: "ses_2", title: "다른 세션" }];
  function fakeApi(list: AutomationInfo[]) {
    const api = {
      listAutomations: vi.fn(async () => list.map(item => ({ ...item }))),
      createAutomation: vi.fn(async (input: any) => { const made = { id: `aut_${list.length + 1}`, name: input.name, sessionID: input.sessionID, trigger: input.trigger, tz: "UTC", action: { type: "prompt", prompt: input.prompt }, status: "active", runCount: 0 }; list.push(made); return made; }),
      controlAutomation: vi.fn(async (id: string, action: string) => { const item = list.find(entry => entry.id === id)!; if (action === "pause") item.status = "paused"; if (action === "resume") item.status = "active"; if (action === "run") Object.assign(item, { runCount: (item.runCount ?? 0) + 1, lastOutcome: "fired", lastRunAt: Date.now(), lastOutput: "<script>실행 결과</script>" }); return { ...item }; }),
      deleteAutomation: vi.fn(async (id: string) => { list.splice(list.findIndex(entry => entry.id === id), 1); }),
    };
    return api as typeof api & Partial<AgentClient>;
  }
  const render = (api: Partial<AgentClient> | undefined, revision = 1) => act(() => root.render(createElement(AutomationPanel, { api: api as AgentClient, revision, sessions, currentSessionId: "ses_2", directory: "/w" })));
  const open = async () => { const details = host.querySelector("details")!; details.open = true; details.dispatchEvent(new Event("toggle")); await flush(); };
  const make = () => act(async () => { button("새로 만들기").click(); });
  const field = (label: string) => host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const type = (label: string, value: string) => act(() => {
    const element = field(label);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
    setter.call(element, value);
    element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  const button = (name: string) => [...host.querySelectorAll("button")].find(candidate => candidate.textContent === name || candidate.getAttribute("aria-label") === name)!;

  it("reads the list only when opened, says it runs only while the server is up, and never starts anything", async () => {
    const api = fakeApi([]);
    await render(api);
    expect(api.listAutomations).not.toHaveBeenCalled();
    expect(host.textContent).toContain("OpenCode 서버가 켜져 있는 동안만 실행");
    await open();
    expect(api.listAutomations).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("만든 자동화가 없습니다.");
    // A new connection reads again.
    await render(api, 2); await flush();
    expect(api.listAutomations).toHaveBeenCalledTimes(2);
  });

  it("reads an open list again by itself, since the server announces no change, and stops when the drawer is closed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const api = fakeApi([]);
      const show = (visible: boolean) => act(() => root.render(createElement(AutomationPanel, { api: api as unknown as AgentClient, revision: 1, sessions, currentSessionId: "ses_2", directory: "/w", visible })));
      await show(true); await open();
      expect(api.listAutomations).toHaveBeenCalledTimes(1);
      await act(async () => { vi.advanceTimersByTime(15_000); }); await flush();
      expect(api.listAutomations).toHaveBeenCalledTimes(2);
      await show(false);
      await act(async () => { vi.advanceTimersByTime(60_000); window.dispatchEvent(new Event("focus")); }); await flush();
      expect(api.listAutomations).toHaveBeenCalledTimes(2);
      await show(true); await flush();
      expect(api.listAutomations).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });

  it("lists nothing without a panel folder and says why, since the server would list every project's automations", async () => {
    const api = fakeApi([{ id: "aut_9", name: "다른 프로젝트", sessionID: "ses_9", trigger: { type: "every", every: "1 hour" }, tz: "UTC", action: { type: "prompt", prompt: "x" }, status: "active", runCount: 0 }]);
    await act(() => root.render(createElement(AutomationPanel, { api: api as unknown as AgentClient, revision: 1, sessions, currentSessionId: "ses_2", directory: "" })));
    await open();
    expect(api.listAutomations).not.toHaveBeenCalled();
    expect(host.querySelector(".automation-row")).toBeNull();
    expect(host.textContent).toContain("작업 폴더가 정해지지 않아 자동화 목록을 표시하지 않습니다");
  });

  it("creates a prompt automation for the chosen session after checking the interval", async () => {
    const api = fakeApi([]);
    await render(api); await open();
    expect(host.querySelector("form")).toBeNull();
    await make();
    expect(field("지시를 받을 세션").value).toBe("ses_2");
    type("자동화 이름", "점검");
    type("보낼 지시", "상태를 점검해 줘");
    type("반복 간격", "0");
    await act(async () => { button("자동화 만들기").click(); });
    expect(host.querySelector("[role=alert]")?.textContent).toContain("1분");
    expect(api.createAutomation).not.toHaveBeenCalled();
    type("반복 간격", "2"); type("반복 단위", "hour");
    await act(async () => { button("자동화 만들기").click(); }); await flush();
    expect(api.createAutomation).toHaveBeenCalledWith({ name: "점검", sessionID: "ses_2", trigger: { type: "every", every: "2 hours" }, prompt: "상태를 점검해 줘" });
    expect(host.querySelector("[role=status]")?.textContent).toContain("자동화를 만들었습니다");
    expect(api.listAutomations).toHaveBeenCalledTimes(2);
    expect(host.querySelector(".automation-row")?.textContent).toContain("2시간마다");
    expect(host.querySelector("form")).toBeNull();
    await make();
    expect(field("자동화 이름").value).toBe("");
  });

  it("shows where a prompt went instead of the raw session id in the last result", async () => {
    const base = { trigger: { type: "cron", cron: "0 9 * * *" }, tz: "UTC", action: { type: "prompt", prompt: "요약" }, status: "active", runCount: 1, lastOutcome: "fired", lastRunAt: 1 };
    await render(fakeApi([
      { ...base, id: "aut_1", name: "알려진", sessionID: "ses_1", lastOutput: "Prompted ses_1" },
      { ...base, id: "aut_2", name: "모르는", sessionID: "ses_x", lastOutput: "Prompted ses_x" },
      { ...base, id: "aut_3", name: "기타", sessionID: "ses_1", lastOutput: "다른 결과 텍스트" },
    ] as AutomationInfo[])); await open();
    const outputs = [...host.querySelectorAll(".automation-output")].map(node => node.textContent);
    expect(outputs).toEqual(["\"현재 세션\" 대화에 프롬프트를 보냄", "대화에 프롬프트를 보냄", "다른 결과 텍스트"]);
    expect(host.textContent).not.toContain("Prompted ses_");
  });

  it("shows status, next run and last result, and pauses, resumes, runs and deletes with a confirmation", async () => {
    const api = fakeApi([{ id: "aut_1", name: "아침 요약", sessionID: "ses_1", trigger: { type: "cron", cron: "0 9 * * *" }, tz: "Asia/Seoul", action: { type: "prompt", prompt: "요약" }, status: "active", nextDueAt: Date.UTC(2026, 11, 12, 0, 0), runCount: 0 }]);
    await render(api); await open();
    const row = () => host.querySelector(".automation-row")!;
    expect(row().textContent).toContain("활성");
    expect(row().textContent).toContain("cron 0 9 * * * · Asia/Seoul");
    expect(row().textContent).toContain("다음 실행");
    expect(row().textContent).toContain("현재 세션");
    expect(row().textContent).toContain("아직 실행하지 않음");
    await act(async () => { button("아침 요약 일시 정지").click(); }); await flush();
    expect(api.controlAutomation).toHaveBeenLastCalledWith("aut_1", "pause");
    expect(row().textContent).toContain("일시 정지됨");
    await act(async () => { button("아침 요약 재개").click(); }); await flush();
    expect(api.controlAutomation).toHaveBeenLastCalledWith("aut_1", "resume");
    await act(async () => { button("아침 요약 지금 실행").click(); }); await flush();
    expect(api.controlAutomation).toHaveBeenLastCalledWith("aut_1", "run");
    expect(row().textContent).toContain("실행됨");
    // Output is page-free plain text from the server: shown as text, never as markup.
    expect(row().querySelector(".automation-output")?.textContent).toBe("<script>실행 결과</script>");
    expect(row().querySelector("script")).toBeNull();
    await act(async () => { button("아침 요약 삭제").click(); });
    expect(api.deleteAutomation).not.toHaveBeenCalled();
    await act(async () => { button("삭제 확인").click(); }); await flush();
    expect(api.deleteAutomation).toHaveBeenCalledWith("aut_1");
    expect(host.querySelector(".automation-row")).toBeNull();
  });

  it("shows the server's refusal and keeps the form", async () => {
    const api = fakeApi([]);
    api.createAutomation.mockRejectedValueOnce(new Error("OpenCode HTTP 400: Invalid cron expression"));
    await render(api); await open(); await make();
    type("자동화 이름", "잘못된 일정"); type("보낼 지시", "점검"); type("실행 방식", "cron"); type("cron 식", "61 * * * *");
    await act(async () => { button("자동화 만들기").click(); }); await flush();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Invalid cron expression");
    expect(field("자동화 이름").value).toBe("잘못된 일정");
  });

  it("asks for a session first when the folder has none", async () => {
    const api = fakeApi([]);
    await act(() => root.render(createElement(AutomationPanel, { api: api as unknown as AgentClient, revision: 1, sessions: [], currentSessionId: "" })));
    await open(); await make();
    expect(host.textContent).toContain("먼저 세션을 만드세요");
    expect(button("자동화 만들기").disabled).toBe(true);
  });
});
