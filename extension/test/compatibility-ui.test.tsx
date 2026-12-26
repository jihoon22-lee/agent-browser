import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateLocalCompatibility } from "../src/agents/compatibility";
import { CompatibilityReportView, ManifestOverviewView, VerdictBadge } from "../src/sidepanel/CompatibilityView";
import { DoctorChecks, doctorRows } from "../src/options/DoctorChecks";

describe("Compatibility UI and DoctorChecks integration", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("renders a clickable VerdictBadge with accessible label and short Korean text", async () => {
    const onClick = vi.fn();
    await act(async () => {
      root.render(createElement(VerdictBadge, { verdict: "compatible", short: true, asButton: true, onClick }));
    });
    const btn = host.querySelector("button.compat-pill.compat-compatible") as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toBe("호환");
    await act(async () => btn?.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("renders full feature compatibility matrix, unavailable reasons, timeline, and collapsible contracts", async () => {
    const report = evaluateLocalCompatibility("opencode", "2.2.7", { automation: false });
    await act(async () => {
      root.render(createElement(CompatibilityReportView, { report, showTimeline: true }));
    });
    expect(host.textContent).toContain("OpenCode");
    expect(host.textContent).toContain("2.2.7");
    expect(host.textContent).toContain("검증됨");
    expect(host.textContent).toContain("OpenCode 서버 예약 자동화");
    expect(host.textContent).toContain("2.3.1");
    expect(host.textContent).toContain("미지원");

    const contractDetails = host.querySelector<HTMLDetailsElement>("details.compat-contracts");
    expect(contractDetails).not.toBeNull();
    expect(contractDetails?.open).toBe(false);
    expect(contractDetails?.textContent).toContain("/api/experimental/automation");

    const timelineDetails = host.querySelector<HTMLDetailsElement>("details.compat-timeline");
    expect(timelineDetails).not.toBeNull();
    expect(timelineDetails?.textContent).toContain("OpenCode v1 지원 종료");
  });

  it("renders ManifestOverviewView across OpenCode, Pi, and OMP", async () => {
    await act(async () => {
      root.render(createElement(ManifestOverviewView));
    });
    expect(host.textContent).toContain("OpenCode");
    expect(host.textContent).toContain("2.2.0+");
    expect(host.textContent).toContain("Pi");
    expect(host.textContent).toContain("1.8.0+");
    expect(host.textContent).toContain("OMP");
    expect(host.textContent).toContain("19.8.0+");
    expect(host.textContent).toContain("시각 좌표 조작");
  });

  it("renders compatibility check rows and collapsible feature details in DoctorChecks", async () => {
    const report = evaluateLocalCompatibility("omp", "19.8.14", { pointerEvidence: false, models: true, modes: true });
    const result = {
      ok: true,
      checks: [
        {
          id: "compatibility",
          profileId: "omp-work",
          harness: "omp",
          status: "ok",
          verdict: report.verdict,
          version: report.version,
          message: report.reason,
          compatibility: report,
        },
      ],
    };
    const rows = doctorRows(result, [{ id: "omp-work", name: "OMP 업무" }]);
    expect(rows[0]).toMatchObject({ label: "버전 호환성 · OMP 업무", status: "ok" });
    expect(rows[0]!.summary).toContain("검증됨");
    expect(rows[0]!.summary).toContain("OMP 19.8.14");

    await act(async () => {
      root.render(createElement(DoctorChecks, { result, profiles: [{ id: "omp-work", name: "OMP 업무" }] }));
    });
    const details = host.querySelector<HTMLDetailsElement>("details.doctor-compat-details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain("시각 좌표 조작");
    expect(details?.textContent).toContain("ACP");
  });
});
