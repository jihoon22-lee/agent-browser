//! Continuous harness compatibility evaluation backed by the single source of truth
//! (`protocol/compatibility.json`).
use super::profile::Harness;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::sync::OnceLock;

const MANIFEST_JSON: &str = include_str!("../../../protocol/compatibility.json");

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Semver {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
    pub prerelease: Option<String>,
    pub raw: String,
}

impl Semver {
    pub fn minor_line(&self) -> String {
        format!("{}.{}", self.major, self.minor)
    }
}

impl Ord for Semver {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.prerelease, &other.prerelease) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => a.cmp(b),
            })
    }
}

impl PartialOrd for Semver {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Parses `opencode v2.6.7`, `1.18.29`, `1.12.0`, `omp/19.8.14`, `v3.0.0-rc.1`, etc.
pub fn parse_semver(input: &str) -> Option<Semver> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.len() >= 64 {
        return None;
    }
    let without_prefix = if let Some(rest) = trimmed
        .strip_prefix("opencode ")
        .or_else(|| trimmed.strip_prefix("OpenCode "))
    {
        rest.trim_start()
    } else if let Some(rest) = trimmed.strip_prefix("omp/") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("pi ") {
        rest.trim_start()
    } else {
        trimmed
    };
    let clean = without_prefix
        .strip_prefix('v')
        .or_else(|| without_prefix.strip_prefix('V'))
        .unwrap_or(without_prefix);
    let clean = clean.split('+').next().unwrap_or(clean);
    let (core, prerelease) = match clean.split_once('-') {
        Some((c, pre)) if !pre.is_empty() => (c, Some(pre.to_string())),
        Some(_) => return None,
        None => (clean, None),
    };
    if let Some(ref pre) = prerelease
        && !pre
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return None;
    }
    let mut parts = core.split('.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = parts.next()?.parse().ok()?;
    let patch: u32 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let raw = match &prerelease {
        Some(pre) => format!("{major}.{minor}.{patch}-{pre}"),
        None => format!("{major}.{minor}.{patch}"),
    };
    Some(Semver {
        major,
        minor,
        patch,
        prerelease,
        raw,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Verified,
    Compatible,
    Legacy,
    Incompatible,
}

impl Verdict {
    pub fn doctor_status(self) -> &'static str {
        match self {
            Verdict::Verified | Verdict::Compatible => "ok",
            Verdict::Legacy => "warning",
            Verdict::Incompatible => "error",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FeatureStatus {
    Supported,
    Partial,
    Unsupported,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema_version: u32,
    pub updated_at: String,
    pub harnesses: BTreeMap<String, HarnessManifest>,
    pub features: Vec<FeatureManifest>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessManifest {
    pub label: String,
    pub protocol: String,
    pub repo: String,
    pub baseline: String,
    #[serde(default)]
    pub hard_reject_majors: Vec<u32>,
    pub hard_reject_reason: Option<String>,
    pub verified_minor_lines: Vec<String>,
    pub tested_snapshots: Vec<TestedSnapshot>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestedSnapshot {
    pub version: String,
    pub minor_line: String,
    pub date: String,
    pub platforms: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureManifest {
    pub id: String,
    pub category: String,
    pub label: String,
    pub summary: String,
    pub harnesses: BTreeMap<String, FeatureRule>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureRule {
    pub status: FeatureStatus,
    pub since: Option<String>,
    pub until: Option<String>,
    pub capability_key: Option<String>,
    pub reason: Option<String>,
    pub contract: String,
    pub fallback: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatibilityFeature {
    pub id: String,
    pub category: String,
    pub label: String,
    pub summary: String,
    pub status: FeatureStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub contract: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatibilityReport {
    pub verdict: Verdict,
    pub harness: String,
    pub harness_label: String,
    pub protocol: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minor_line: Option<String>,
    pub baseline: String,
    pub verified_line: bool,
    pub verified_minor_lines: Vec<String>,
    pub missing_contracts: Vec<String>,
    pub reason: String,
    pub features: Vec<CompatibilityFeature>,
}

pub fn manifest() -> &'static Manifest {
    static PARSED: OnceLock<Manifest> = OnceLock::new();
    PARSED.get_or_init(|| {
        serde_json::from_str(MANIFEST_JSON).expect("embedded protocol/compatibility.json is valid")
    })
}

pub fn harness_key(harness: Harness) -> &'static str {
    match harness {
        Harness::OpenCode => "opencode",
        Harness::Pi => "pi",
        Harness::Omp => "omp",
    }
}

pub fn evaluate(
    harness: Harness,
    version_str: &str,
    live_capabilities: Option<&Value>,
    missing_contracts: &[String],
) -> CompatibilityReport {
    let key = harness_key(harness);
    let m = manifest();
    let spec = &m.harnesses[key];
    let parsed = parse_semver(version_str);
    let baseline = parse_semver(&spec.baseline).expect("manifest baseline is valid semver");
    let minor_line = parsed.as_ref().map(Semver::minor_line);
    let verified_line = minor_line
        .as_deref()
        .is_some_and(|line| spec.verified_minor_lines.iter().any(|v| v == line));

    let (verdict, reason) = match &parsed {
        None => (
            Verdict::Incompatible,
            format!(
                "{} 버전을 해석하지 못했습니다({}).",
                spec.label, version_str
            ),
        ),
        Some(sem) if spec.hard_reject_majors.contains(&sem.major) => (
            Verdict::Incompatible,
            spec.hard_reject_reason.clone().unwrap_or_else(|| {
                format!(
                    "{} {}은 더 이상 지원하지 않습니다. {} 이상으로 업그레이드하세요.",
                    spec.label, sem.raw, spec.baseline
                )
            }),
        ),
        Some(_) if !missing_contracts.is_empty() => (
            Verdict::Incompatible,
            format!(
                "필수 프로토콜 계약이 누락되었습니다: {}",
                missing_contracts.join(", ")
            ),
        ),
        Some(sem) if sem < &baseline => (
            Verdict::Legacy,
            format!(
                "공식 지원 기준선({} {}+) 미만 구버전입니다. 필수 계약이 확인되어 동작하지만 일부 기능이 제한될 수 있습니다.",
                spec.label, spec.baseline
            ),
        ),
        Some(_) if verified_line => (
            Verdict::Verified,
            format!(
                "{} {}.x 실측 검증 마이너 라인입니다.",
                spec.label,
                minor_line.as_deref().unwrap_or_default()
            ),
        ),
        Some(_) => (
            Verdict::Compatible,
            format!(
                "미검증 신규 버전({} {}.x)이지만 필수 프로토콜 계약을 충족합니다.",
                spec.label,
                minor_line.as_deref().unwrap_or_default()
            ),
        ),
    };

    let version = parsed
        .as_ref()
        .map(|s| s.raw.clone())
        .unwrap_or_else(|| version_str.trim().to_string());

    let features = m
        .features
        .iter()
        .filter_map(|feat| {
            let rule = feat.harnesses.get(key)?;
            let mut status = rule.status;
            let mut feat_reason = rule.reason.clone();

            if verdict == Verdict::Incompatible {
                status = FeatureStatus::Unsupported;
                feat_reason = Some(reason.clone());
            } else {
                let live_flag = rule
                    .capability_key
                    .as_deref()
                    .and_then(|cap_key| live_capabilities?.get(cap_key)?.as_bool());
                match live_flag {
                    Some(true) => {
                        if status == FeatureStatus::Supported {
                            feat_reason = None;
                        }
                    }
                    Some(false) => {
                        if status == FeatureStatus::Supported {
                            status = if rule.fallback.is_some() {
                                FeatureStatus::Partial
                            } else {
                                FeatureStatus::Unsupported
                            };
                            if feat_reason.is_none() {
                                feat_reason = Some(format!(
                                    "현재 {} {} 서버/환경에서 해당 계약({})이 확인되지 않았습니다.",
                                    spec.label, version, rule.contract
                                ));
                            }
                        }
                    }
                    None => {
                        if status == FeatureStatus::Supported
                            && let (Some(sem), Some(since_str)) = (&parsed, &rule.since)
                            && let Some(since_sem) = parse_semver(since_str)
                            && sem < &since_sem
                        {
                            status = if rule.fallback.is_some() {
                                FeatureStatus::Partial
                            } else {
                                FeatureStatus::Unsupported
                            };
                            if feat_reason.is_none() {
                                feat_reason = Some(format!(
                                    "{} {} 이상에서 지원되는 기능입니다(현재 {}).",
                                    spec.label, since_str, version
                                ));
                            }
                        } else if status == FeatureStatus::Supported {
                            feat_reason = None;
                        }
                    }
                }
            }

            Some(CompatibilityFeature {
                id: feat.id.clone(),
                category: feat.category.clone(),
                label: feat.label.clone(),
                summary: feat.summary.clone(),
                status,
                since: rule.since.clone(),
                reason: feat_reason,
                contract: rule.contract.clone(),
                fallback: rule.fallback.clone(),
            })
        })
        .collect();

    CompatibilityReport {
        verdict,
        harness: key.to_string(),
        harness_label: spec.label.clone(),
        protocol: spec.protocol.clone(),
        version,
        minor_line,
        baseline: spec.baseline.clone(),
        verified_line,
        verified_minor_lines: spec.verified_minor_lines.clone(),
        missing_contracts: missing_contracts.to_vec(),
        reason,
        features,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn embedded_manifest_is_internally_consistent() {
        let m = manifest();
        assert_eq!(m.schema_version, 1);
        assert!(m.features.len() >= 15);
        for key in ["opencode", "pi", "omp"] {
            let h = m.harnesses.get(key).expect("harness present");
            assert!(parse_semver(&h.baseline).is_some(), "baseline semver {key}");
            assert!(!h.verified_minor_lines.is_empty());
            assert!(!h.tested_snapshots.is_empty());
            for snap in &h.tested_snapshots {
                let parsed = parse_semver(&snap.version).expect("snapshot semver");
                assert_eq!(parsed.minor_line(), snap.minor_line);
                assert!(
                    h.verified_minor_lines.contains(&snap.minor_line),
                    "snapshot {} minorLine {} not in verifiedMinorLines",
                    snap.version,
                    snap.minor_line
                );
            }
        }
        for feat in &m.features {
            for key in ["opencode", "pi", "omp"] {
                assert!(
                    feat.harnesses.contains_key(key),
                    "feature {} missing harness {}",
                    feat.id,
                    key
                );
            }
        }
    }

    #[test]
    fn semver_parser_handles_prefixes_and_prereleases() {
        assert_eq!(parse_semver("opencode v2.6.7").unwrap().raw, "2.6.7");
        assert_eq!(parse_semver("1.12.0").unwrap().raw, "1.12.0");
        assert_eq!(parse_semver("omp/19.8.14").unwrap().raw, "19.8.14");
        let pre = parse_semver("v3.0.0-rc.1").unwrap();
        let stable = parse_semver("3.0.0").unwrap();
        assert!(pre < stable);
        assert!(parse_semver("not-a-version").is_none());
    }

    #[test]
    fn evaluate_implements_four_state_verdict_across_harnesses() {
        // OpenCode: 1.x incompatible, 2.1 legacy, 2.2..2.6 verified, 2.7/3.0 compatible
        assert_eq!(
            evaluate(Harness::OpenCode, "1.19.6", None, &[]).verdict,
            Verdict::Incompatible
        );
        assert_eq!(
            evaluate(Harness::OpenCode, "2.1.0", None, &[]).verdict,
            Verdict::Legacy
        );
        assert_eq!(
            evaluate(Harness::OpenCode, "2.6.99", None, &[]).verdict,
            Verdict::Verified
        );
        assert_eq!(
            evaluate(Harness::OpenCode, "2.7.0", None, &[]).verdict,
            Verdict::Compatible
        );
        assert_eq!(
            evaluate(Harness::OpenCode, "3.0.0", None, &[]).verdict,
            Verdict::Compatible
        );
        assert_eq!(
            evaluate(
                Harness::OpenCode,
                "2.6.7",
                None,
                &["/api/session".to_string()]
            )
            .verdict,
            Verdict::Incompatible
        );

        // Pi: 1.7 legacy, 1.8..1.12 verified, 1.13/2.0 compatible
        assert_eq!(
            evaluate(Harness::Pi, "1.7.0", None, &[]).verdict,
            Verdict::Legacy
        );
        assert_eq!(
            evaluate(Harness::Pi, "1.8.0", None, &[]).verdict,
            Verdict::Verified
        );
        assert_eq!(
            evaluate(Harness::Pi, "1.12.3", None, &[]).verdict,
            Verdict::Verified
        );
        assert_eq!(
            evaluate(Harness::Pi, "2.0.0", None, &[]).verdict,
            Verdict::Compatible
        );

        // OMP: 19.7 legacy, 19.8.x verified, 19.9/20.0 compatible
        assert_eq!(
            evaluate(Harness::Omp, "19.7.1", None, &[]).verdict,
            Verdict::Legacy
        );
        assert_eq!(
            evaluate(Harness::Omp, "19.8.14", None, &[]).verdict,
            Verdict::Verified
        );
        assert_eq!(
            evaluate(Harness::Omp, "20.0.0", None, &[]).verdict,
            Verdict::Compatible
        );
    }

    #[test]
    fn live_capabilities_override_static_feature_expectations() {
        let caps = json!({
            "automation": false,
            "fsWrite": false,
            "instructions": true,
        });
        let report = evaluate(Harness::OpenCode, "2.2.7", Some(&caps), &[]);
        assert_eq!(report.verdict, Verdict::Verified);
        let automation = report
            .features
            .iter()
            .find(|f| f.id == "serverAutomation")
            .unwrap();
        assert_eq!(automation.status, FeatureStatus::Unsupported);
        assert!(automation.reason.as_deref().unwrap().contains("2.3.1"));

        let fs_write = report.features.iter().find(|f| f.id == "fsWrite").unwrap();
        assert_eq!(fs_write.status, FeatureStatus::Partial);

        let omp = evaluate(
            Harness::Omp,
            "19.8.14",
            Some(&json!({"pointerEvidence": false, "models": true, "modes": true})),
            &[],
        );
        let pointer = omp
            .features
            .iter()
            .find(|f| f.id == "pointerEvidence")
            .unwrap();
        assert_eq!(pointer.status, FeatureStatus::Unsupported);
        assert!(pointer.reason.as_deref().unwrap().contains("ACP"));
    }
}
