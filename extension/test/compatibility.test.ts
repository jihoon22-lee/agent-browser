import { describe, expect, it } from "vitest";
import {
  CATEGORY_LABELS,
  FEATURE_STATUS_META,
  VERDICT_META,
  compatibilityManifest,
  countFeatureStatuses,
  evaluateLocalCompatibility,
  featureHistory,
  harnessTimeline,
  manifestFeatures,
  manifestHarnesses,
  parseSemver,
  resolveCompatibility,
} from "../src/agents/compatibility";

describe("compatibility manifest and local evaluation", () => {
  it("loads the single-source-of-truth manifest with all 3 harnesses and 19 features", () => {
    expect(compatibilityManifest.schemaVersion).toBe(1);
    expect(manifestHarnesses().map(h => h.harness)).toEqual(["opencode", "pi", "omp"]);
    expect(manifestFeatures().length).toBeGreaterThanOrEqual(19);
    for (const key of ["verified", "compatible", "legacy", "incompatible"] as const) {
      expect(VERDICT_META[key].shortLabel).toMatch(/[가-힣]/);
      expect(VERDICT_META[key].label).toMatch(/[가-힣]/);
    }
    for (const status of ["supported", "partial", "unsupported"] as const) {
      expect(FEATURE_STATUS_META[status].label).toMatch(/[가-힣]/);
    }
    expect(CATEGORY_LABELS.browser).toMatch(/[가-힣]/);
  });

  it("parses semver strings with prefixes and prereleases", () => {
    expect(parseSemver("opencode v2.6.7")?.raw).toBe("2.6.7");
    expect(parseSemver("1.12.0")?.minorLine).toBe("1.12");
    expect(parseSemver("omp/19.8.14")?.raw).toBe("19.8.14");
    expect(parseSemver("v3.0.0-rc.1")?.prerelease).toBe("rc.1");
    expect(parseSemver("invalid")).toBeNull();
  });

  it("classifies versions into the 4-state verdict matching Bridge compat.rs", () => {
    expect(evaluateLocalCompatibility("opencode", "1.19.6").verdict).toBe("incompatible");
    expect(evaluateLocalCompatibility("opencode", "2.1.0").verdict).toBe("legacy");
    expect(evaluateLocalCompatibility("opencode", "2.2.7").verdict).toBe("verified");
    expect(evaluateLocalCompatibility("opencode", "2.6.99").verdict).toBe("verified");
    expect(evaluateLocalCompatibility("opencode", "2.7.0").verdict).toBe("compatible");
    expect(evaluateLocalCompatibility("opencode", "3.0.0").verdict).toBe("compatible");
    expect(evaluateLocalCompatibility("opencode", "2.6.7", undefined, ["/api/session"]).verdict).toBe("incompatible");

    expect(evaluateLocalCompatibility("pi", "1.7.0").verdict).toBe("legacy");
    expect(evaluateLocalCompatibility("pi", "1.8.0").verdict).toBe("verified");
    expect(evaluateLocalCompatibility("pi", "1.12.0").verdict).toBe("verified");
    expect(evaluateLocalCompatibility("pi", "2.0.0").verdict).toBe("compatible");

    expect(evaluateLocalCompatibility("omp", "19.7.1").verdict).toBe("legacy");
    expect(evaluateLocalCompatibility("omp", "19.8.14").verdict).toBe("verified");
    expect(evaluateLocalCompatibility("omp", "20.0.0").verdict).toBe("compatible");
  });

  it("applies live capability overrides and version breakpoints accurately", () => {
    const oc227 = evaluateLocalCompatibility("opencode", "2.2.7", { automation: false, fsWrite: false, instructions: true });
    expect(oc227.verdict).toBe("verified");
    const automation = oc227.features.find(f => f.id === "serverAutomation");
    expect(automation?.status).toBe("unsupported");
    expect(automation?.reason).toContain("2.3.1");
    const fsWrite = oc227.features.find(f => f.id === "fsWrite");
    expect(fsWrite?.status).toBe("partial");

    const omp = evaluateLocalCompatibility("omp", "19.8.14", { pointerEvidence: false, models: true, modes: true });
    const pointer = omp.features.find(f => f.id === "pointerEvidence");
    expect(pointer?.status).toBe("unsupported");
    expect(pointer?.reason).toContain("ACP");

    const counts = countFeatureStatuses(omp.features);
    expect(counts.total).toBe(omp.features.length);
    expect(counts.supported + counts.partial + counts.unsupported).toBe(counts.total);
  });

  it("prefers authoritative Bridge report in resolveCompatibility and falls back to local evaluation", () => {
    const bridgeReport = evaluateLocalCompatibility("opencode", "2.6.7");
    bridgeReport.verdict = "compatible";
    bridgeReport.reason = "Bridge authoritative report";
    const resolved = resolveCompatibility("opencode", { version: "2.6.7", compatibility: bridgeReport });
    expect(resolved?.reason).toBe("Bridge authoritative report");
    expect(resolved?.verdict).toBe("compatible");

    const fallback = resolveCompatibility("pi", { version: "1.12.0" }, { pointerEvidence: true });
    expect(fallback?.verdict).toBe("verified");
    expect(fallback?.harness).toBe("pi");

    expect(resolveCompatibility("opencode", undefined)).toBeNull();
  });

  it("exposes harness timeline and per-feature version history", () => {
    const ocTimeline = harnessTimeline("opencode");
    expect(ocTimeline.some(entry => entry.version === "2.3.1" && entry.change === "added")).toBe(true);
    expect(ocTimeline.some(entry => entry.version === "1.x" && entry.change === "removed")).toBe(true);

    const autoHistory = featureHistory("serverAutomation", "opencode");
    expect(autoHistory.some(item => item.version === "2.3.1")).toBe(true);
    expect(autoHistory.some(item => item.version === "2.5.1")).toBe(true);
  });
});
