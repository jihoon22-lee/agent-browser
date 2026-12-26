import rawManifest from "../../../protocol/compatibility.json";
import type { Harness, RuntimeCapabilities } from "./types";

export type CompatibilityVerdict = "verified" | "compatible" | "legacy" | "incompatible";
export type CompatibilityFeatureStatus = "supported" | "partial" | "unsupported";
export type CompatibilityCategory = "browser" | "conversation" | "interaction" | "workspace" | "runtime";

export type ParsedSemver = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
  minorLine: string;
  raw: string;
};

export type RequiredContract = {
  id: string;
  kind: string;
  target: string;
  summary: string;
};

export type TestedSnapshot = {
  version: string;
  minorLine: string;
  date: string;
  platforms: string[];
  notes?: string;
};

export type HarnessSpec = {
  label: string;
  protocol: string;
  repo: string;
  baseline: string;
  hardRejectMajors?: number[];
  hardRejectReason?: string;
  verifiedMinorLines: string[];
  testedSnapshots: TestedSnapshot[];
  requiredContracts: RequiredContract[];
};

export type FeatureRule = {
  status: CompatibilityFeatureStatus;
  since?: string;
  until?: string;
  capabilityKey: string | null;
  reason?: string;
  contract: string;
  fallback?: string;
};

export type FeatureHistoryEntry = {
  harness: Harness;
  version: string;
  change: string;
  detail: string;
};

export type ManifestFeature = {
  id: string;
  category: CompatibilityCategory;
  label: string;
  summary: string;
  harnesses: Record<Harness, FeatureRule>;
  history?: FeatureHistoryEntry[];
};

export type TimelineEntry = {
  harness: Harness;
  version: string;
  change: "baseline" | "added" | "changed" | "deprecated" | "removed";
  title: string;
  detail: string;
  features?: string[];
};

export type CompatibilityManifest = {
  schemaVersion: number;
  updatedAt: string;
  harnesses: Record<Harness, HarnessSpec>;
  features: ManifestFeature[];
  timeline: TimelineEntry[];
};

export type CompatibilityFeature = {
  id: string;
  category: string;
  label: string;
  summary: string;
  status: CompatibilityFeatureStatus;
  since?: string;
  reason?: string;
  contract: string;
  fallback?: string;
};

export type CompatibilityReport = {
  verdict: CompatibilityVerdict;
  harness: Harness;
  harnessLabel: string;
  protocol: string;
  version: string;
  minorLine?: string;
  baseline: string;
  verifiedLine: boolean;
  verifiedMinorLines: string[];
  missingContracts: string[];
  reason: string;
  features: CompatibilityFeature[];
};

export const compatibilityManifest = rawManifest as unknown as CompatibilityManifest;

export const HARNESS_ORDER: readonly Harness[] = ["opencode", "pi", "omp"];

export const CATEGORY_ORDER: readonly CompatibilityCategory[] = [
  "browser",
  "conversation",
  "interaction",
  "workspace",
  "runtime",
];

export const CATEGORY_LABELS: Record<string, string> = {
  browser: "브라우저 제어",
  conversation: "대화 · 실행",
  interaction: "질문 · 권한",
  workspace: "작업 도구 · 자동화",
  runtime: "실행 환경",
};

export const VERDICT_META: Record<
  CompatibilityVerdict,
  { shortLabel: string; label: string; description: string }
> = {
  verified: {
    shortLabel: "검증됨",
    label: "검증됨",
    description: "공식 지원 기준선 이상이며 실측 검증을 통과한 마이너 라인입니다.",
  },
  compatible: {
    shortLabel: "호환",
    label: "호환 · 미검증",
    description: "신규 버전이지만 필수 프로토콜 계약을 충족해 정상 동작합니다.",
  },
  legacy: {
    shortLabel: "구버전",
    label: "지원 종료 구버전",
    description: "공식 기준선 미만이지만 필수 계약이 확인되어 동작합니다. 일부 기능이 제한될 수 있습니다.",
  },
  incompatible: {
    shortLabel: "미지원",
    label: "미지원",
    description: "필수 프로토콜 계약이 없거나 지원이 종료된 버전입니다.",
  },
};

export const FEATURE_STATUS_META: Record<
  CompatibilityFeatureStatus,
  { label: string; icon: string }
> = {
  supported: { label: "지원", icon: "✓" },
  partial: { label: "제한 지원", icon: "◐" },
  unsupported: { label: "미지원", icon: "—" },
};

export const CHANGE_LABELS: Record<string, string> = {
  baseline: "기준선",
  added: "추가",
  changed: "변경",
  deprecated: "지원 종료 예정",
  removed: "지원 종료",
};

export function normalizeHarness(value: unknown): Harness {
  if (value === "pi" || value === "omp") return value;
  return "opencode";
}

export function parseSemver(input: string): ParsedSemver | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length >= 64) return null;
  let withoutPrefix = trimmed;
  if (withoutPrefix.startsWith("opencode ") || withoutPrefix.startsWith("OpenCode ")) {
    withoutPrefix = withoutPrefix.slice(9).trimStart();
  } else if (withoutPrefix.startsWith("omp/")) {
    withoutPrefix = withoutPrefix.slice(4);
  } else if (withoutPrefix.startsWith("pi ")) {
    withoutPrefix = withoutPrefix.slice(3).trimStart();
  }
  const clean = (withoutPrefix.startsWith("v") || withoutPrefix.startsWith("V")
    ? withoutPrefix.slice(1)
    : withoutPrefix
  ).split("+")[0] ?? "";
  const dashIdx = clean.indexOf("-");
  const core = dashIdx >= 0 ? clean.slice(0, dashIdx) : clean;
  const prerelease = dashIdx >= 0 ? clean.slice(dashIdx + 1) : null;
  if (prerelease !== null && (!prerelease || !/^[A-Za-z0-9.-]+$/.test(prerelease))) {
    return null;
  }
  const parts = core.split(".");
  if (parts.length !== 3 || parts.some(p => !/^\d+$/.test(p))) return null;
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  const patch = Number(parts[2]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease,
    minorLine: `${major}.${minor}`,
    raw: prerelease ? `${major}.${minor}.${patch}-${prerelease}` : `${major}.${minor}.${patch}`,
  };
}

export function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

export function evaluateLocalCompatibility(
  harness: Harness,
  versionStr: string,
  liveCapabilities?: RuntimeCapabilities,
  missingContracts: string[] = [],
): CompatibilityReport {
  const spec = compatibilityManifest.harnesses[harness];
  const parsed = parseSemver(versionStr);
  const baseline = parseSemver(spec.baseline)!;
  const minorLine = parsed?.minorLine;
  const verifiedLine = minorLine !== undefined && spec.verifiedMinorLines.includes(minorLine);
  const hardRejects = spec.hardRejectMajors ?? [];

  let verdict: CompatibilityVerdict;
  let reason: string;

  if (!parsed) {
    verdict = "incompatible";
    reason = `${spec.label} 버전을 해석하지 못했습니다(${versionStr}).`;
  } else if (hardRejects.includes(parsed.major)) {
    verdict = "incompatible";
    reason =
      spec.hardRejectReason ??
      `${spec.label} ${parsed.raw}은 더 이상 지원하지 않습니다. ${spec.baseline} 이상으로 업그레이드하세요.`;
  } else if (missingContracts.length > 0) {
    verdict = "incompatible";
    reason = `필수 프로토콜 계약이 누락되었습니다: ${missingContracts.join(", ")}`;
  } else if (compareSemver(parsed, baseline) < 0) {
    verdict = "legacy";
    reason = `공식 지원 기준선(${spec.label} ${spec.baseline}+) 미만 구버전입니다. 필수 계약이 확인되어 동작하지만 일부 기능이 제한될 수 있습니다.`;
  } else if (verifiedLine) {
    verdict = "verified";
    reason = `${spec.label} ${minorLine}.x 실측 검증 마이너 라인입니다.`;
  } else {
    verdict = "compatible";
    reason = `미검증 신규 버전(${spec.label} ${minorLine}.x)이지만 필수 프로토콜 계약을 충족합니다.`;
  }

  const version = parsed?.raw ?? versionStr.trim();
  const caps = liveCapabilities as Record<string, unknown> | undefined;

  const features: CompatibilityFeature[] = compatibilityManifest.features.map(feat => {
    const rule = feat.harnesses[harness];
    let status: CompatibilityFeatureStatus = rule.status;
    let featReason = rule.reason;

    if (verdict === "incompatible") {
      status = "unsupported";
      featReason = reason;
    } else {
      const liveValue =
        rule.capabilityKey && caps && typeof caps[rule.capabilityKey] === "boolean"
          ? (caps[rule.capabilityKey] as boolean)
          : undefined;

      if (liveValue === true) {
        if (status === "supported") featReason = undefined;
      } else if (liveValue === false) {
        if (status === "supported") {
          status = rule.fallback ? "partial" : "unsupported";
          if (!featReason) {
            featReason = `현재 ${spec.label} ${version} 서버/환경에서 해당 계약(${rule.contract})이 확인되지 않았습니다.`;
          }
        }
      } else if (status === "supported") {
        const sinceSem = rule.since ? parseSemver(rule.since) : null;
        if (parsed && sinceSem && compareSemver(parsed, sinceSem) < 0) {
          status = rule.fallback ? "partial" : "unsupported";
          if (!featReason) {
            featReason = `${spec.label} ${rule.since} 이상에서 지원되는 기능입니다(현재 ${version}).`;
          }
        } else {
          featReason = undefined;
        }
      }
    }

    return {
      id: feat.id,
      category: feat.category,
      label: feat.label,
      summary: feat.summary,
      status,
      ...(rule.since ? { since: rule.since } : {}),
      ...(featReason ? { reason: featReason } : {}),
      contract: rule.contract,
      ...(rule.fallback ? { fallback: rule.fallback } : {}),
    };
  });

  return {
    verdict,
    harness,
    harnessLabel: spec.label,
    protocol: spec.protocol,
    version,
    ...(minorLine ? { minorLine } : {}),
    baseline: spec.baseline,
    verifiedLine,
    verifiedMinorLines: [...spec.verifiedMinorLines],
    missingContracts: [...missingContracts],
    reason,
    features,
  };
}

const VALID_VERDICTS = new Set<string>(["verified", "compatible", "legacy", "incompatible"]);

export function isCompatibilityReport(value: unknown): value is CompatibilityReport {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.verdict === "string" &&
    VALID_VERDICTS.has(candidate.verdict) &&
    typeof candidate.harness === "string" &&
    typeof candidate.version === "string" &&
    Array.isArray(candidate.features)
  );
}

export function resolveCompatibility(
  harness: unknown,
  runtime?: { version?: unknown; compatibility?: unknown },
  capabilities?: RuntimeCapabilities,
): CompatibilityReport | null {
  if (isCompatibilityReport(runtime?.compatibility)) {
    return runtime.compatibility;
  }
  if (typeof runtime?.version === "string" && runtime.version.trim()) {
    return evaluateLocalCompatibility(normalizeHarness(harness), runtime.version, capabilities);
  }
  return null;
}

export function harnessTimeline(harness: Harness): TimelineEntry[] {
  return compatibilityManifest.timeline.filter(entry => entry.harness === harness);
}

export function featureHistory(featureId: string, harness: Harness): FeatureHistoryEntry[] {
  const feat = compatibilityManifest.features.find(item => item.id === featureId);
  return (feat?.history ?? []).filter(entry => entry.harness === harness);
}

export function harnessRequiredContracts(harness: Harness): RequiredContract[] {
  return compatibilityManifest.harnesses[harness]?.requiredContracts ?? [];
}

export function manifestHarnesses(): Array<HarnessSpec & { harness: Harness }> {
  return HARNESS_ORDER.map(harness => ({
    harness,
    ...compatibilityManifest.harnesses[harness],
  }));
}

export function manifestFeatures(): ManifestFeature[] {
  return compatibilityManifest.features;
}

export function countFeatureStatuses(features: CompatibilityFeature[]): {
  supported: number;
  partial: number;
  unsupported: number;
  total: number;
} {
  let supported = 0;
  let partial = 0;
  let unsupported = 0;
  for (const item of features) {
    if (item.status === "supported") supported++;
    else if (item.status === "partial") partial++;
    else unsupported++;
  }
  return { supported, partial, unsupported, total: features.length };
}
