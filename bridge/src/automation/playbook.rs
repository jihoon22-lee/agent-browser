//! Structured playbooks, URL pattern matching, variable substitution, and bidirectional SKILL.md.
use super::action_label::{label_risk, link_label_risk, marked_by_old_names};
use super::store::{invalid, truncate_utf8, validate_id};
use crate::rpc::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub const MAX_PLAYBOOK_STEPS: usize = 100;
pub const MAX_PLAYBOOK_VARS: usize = 50;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybookVariable {
    pub name: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub default_value: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub sensitive: bool,
}

fn default_repeat_max_pages() -> u8 {
    5
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepeatNext {
    pub next_find: String,
    #[serde(default = "default_repeat_max_pages")]
    pub max_pages: u8,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybookStep {
    #[serde(default)]
    pub id: String,
    pub tool: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub find: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub option: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_for: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
    #[serde(default)]
    pub optional: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save_as: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_next: Option<RepeatNext>,
    #[serde(default)]
    pub high_risk: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playbook {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub start_url: String,
    #[serde(default)]
    pub url_patterns: Vec<String>,
    #[serde(default)]
    pub variables: Vec<PlaybookVariable>,
    #[serde(default)]
    pub steps: Vec<PlaybookStep>,
    #[serde(default)]
    pub markdown: String,
    #[serde(default)]
    pub allow_unattended_write: bool,
    /// 1 since 0.15. Before, `highRisk` was also set for a name that merely contained a listed word.
    #[serde(default)]
    pub risk_rules: u8,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedUrl<'a> {
    scheme: String,
    host_port: String,
    path: &'a str,
}

fn parse_http_url(raw: &str) -> Option<ParsedUrl<'_>> {
    let trimmed = raw.trim();
    let (scheme, rest) = if let Some(r) = trimmed.strip_prefix("https://") {
        ("https", r)
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        ("http", r)
    } else if let Some(r) = trimmed.get(..8)
        && r.eq_ignore_ascii_case("https://")
    {
        ("https", &trimmed[8..])
    } else if let Some(r) = trimmed.get(..7)
        && r.eq_ignore_ascii_case("http://")
    {
        ("http", &trimmed[7..])
    } else {
        return None;
    };
    let no_frag = rest.split('#').next().unwrap_or(rest);
    let no_query = no_frag.split('?').next().unwrap_or(no_frag);
    let (authority, path) = match no_query.find('/') {
        Some(idx) => (&no_query[..idx], &no_query[idx..]),
        None => (no_query, "/"),
    };
    if authority.is_empty() || authority.contains('@') || authority.contains('*') {
        return None;
    }
    let host_port = authority.to_ascii_lowercase();
    Some(ParsedUrl {
        scheme: scheme.to_string(),
        host_port,
        path,
    })
}

pub fn url_origin(raw: &str) -> Option<String> {
    let parsed = parse_http_url(raw)?;
    Some(format!("{}://{}", parsed.scheme, parsed.host_port))
}

/// Second labels that name a kind of owner or a region, not an owner.
const KINDS: [&str; 34] = [
    "ac",
    "asso",
    "co",
    "com",
    "edu",
    "firm",
    "go",
    "gouv",
    "gov",
    "govt",
    "info",
    "name",
    "ne",
    "net",
    "or",
    "org",
    "pe",
    "re",
    "busan",
    "chungbuk",
    "chungnam",
    "daegu",
    "daejeon",
    "gangwon",
    "gwangju",
    "gyeongbuk",
    "gyeonggi",
    "gyeongnam",
    "incheon",
    "jeju",
    "jeonbuk",
    "jeonnam",
    "seoul",
    "ulsan",
];
/// Country endings everybody uses, where a short name is an owner's.
const OPEN: [&str; 10] = ["ai", "cc", "co", "gg", "io", "me", "sh", "so", "to", "tv"];
/// Services that give every customer a name of their own below theirs.
const HOSTING: [&str; 72] = [
    "amazonaws.com",
    "amplifyapp.com",
    "appspot.com",
    "asuscomm.com",
    "awsapprunner.com",
    "azure-api.net",
    "azurecontainerapps.io",
    "azureedge.net",
    "azurefd.net",
    "azurestaticapps.net",
    "azurewebsites.net",
    "bitbucket.io",
    "blogspot.com",
    "bubbleapps.io",
    "cafe24.com",
    "carrd.co",
    "cloudapp.azure.com",
    "cloudapp.net",
    "cloudflareaccess.com",
    "cloudfront.net",
    "cloudfunctions.net",
    "codesandbox.io",
    "csb.app",
    "duckdns.org",
    "elasticbeanstalk.com",
    "firebaseapp.com",
    "fly.dev",
    "framer.app",
    "github.dev",
    "github.io",
    "gitlab.io",
    "gitpod.io",
    "glitch.me",
    "godo.co.kr",
    "googleusercontent.com",
    "gradio.live",
    "herokuapp.com",
    "hf.space",
    "imweb.me",
    "iptime.org",
    "loca.lt",
    "lovable.app",
    "myqnapcloud.com",
    "myshopify.com",
    "netlify.app",
    "ngrok.app",
    "ngrok-free.app",
    "ngrok.io",
    "notion.site",
    "on.aws",
    "onrender.com",
    "oraclecloud.com",
    "pages.dev",
    "r2.dev",
    "railway.app",
    "replit.app",
    "replit.dev",
    "run.app",
    "streamlit.app",
    "supabase.co",
    "synology.me",
    "tistory.com",
    "trafficmanager.net",
    "trycloudflare.com",
    "ts.net",
    "vercel.app",
    "web.app",
    "webflow.io",
    "windows.net",
    "wixsite.com",
    "wordpress.com",
    "workers.dev",
];

/// Whether two addresses belong together, as an application and its login page do
/// (erp.example.co.kr and sso.example.co.kr). Names that may have different owners count as
/// different sites: the run then waits for the user to log in.
pub(super) fn same_site(a: &str, b: &str) -> bool {
    fn site(url: &str) -> Option<String> {
        let host_port = parse_http_url(url)?.host_port;
        let host = host_port.split(':').next().unwrap_or_default();
        let labels: Vec<&str> = host.split('.').collect();
        let n = labels.len();
        let hosted = HOSTING.iter().any(|service| {
            host.strip_suffix(service)
                .is_some_and(|name| name.ends_with('.'))
        });
        if n < 2 || hosted || host.starts_with('[') || labels[n - 1].parse::<u8>().is_ok() {
            return Some(host_port);
        }
        let (kind, ending) = (labels[n - 2], labels[n - 1]);
        let shared = ending.len() == 2
            && (KINDS.contains(&kind) || kind.len() <= 3 && !OPEN.contains(&ending));
        Some(labels[n.saturating_sub(2 + usize::from(shared))..].join("."))
    }
    site(a).is_some_and(|a| Some(a) == site(b))
}

fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None::<usize>, 0usize);
    while ti < t.len() {
        if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Strictly matches scheme + host[:port] first, then glob-matches the path (or whole origin when no path given).
pub fn matches_url_pattern(url: &str, pattern: &str) -> bool {
    let Some(u) = parse_http_url(url) else {
        return false;
    };
    let trimmed = pattern.trim();
    let Some(p) = parse_http_url(trimmed) else {
        return false;
    };
    if u.scheme != p.scheme || u.host_port != p.host_port {
        return false;
    }
    // Origin-only pattern (e.g. "https://erp.example.com" or "https://erp.example.com/") matches any path.
    let raw_after_scheme = trimmed.split("://").nth(1).unwrap_or("");
    if !raw_after_scheme.contains('/') || p.path == "/" || p.path == "/*" {
        return true;
    }
    glob_match(p.path, u.path)
}

#[derive(Deserialize)]
struct SensitiveNames {
    tokens: Vec<String>,
    phrases: Vec<String>,
    neutral: Vec<String>,
}

/// Same identifier boundaries as the recorder, including userPIN and OTPCode.
pub fn is_sensitive_name(name: &str) -> bool {
    static WORDS: std::sync::LazyLock<SensitiveNames> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("../../../protocol/sensitive-fields.json"))
            .expect("bundled field vocabulary")
    });
    let mut compact: String = name
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '-' | '_'))
        .map(|c| c.to_ascii_lowercase())
        .collect();
    for word in &WORDS.neutral {
        compact = compact.replace(word, "");
    }
    if WORDS.phrases.iter().any(|p| compact.contains(p)) {
        return true;
    }
    let bytes = name.as_bytes();
    let mut part = String::new();
    for (i, &c) in bytes.iter().enumerate() {
        if !c.is_ascii_alphabetic()
            || (i > 0
                && c.is_ascii_uppercase()
                && (bytes[i - 1].is_ascii_lowercase()
                    || bytes.get(i + 1).is_some_and(u8::is_ascii_lowercase)))
        {
            if WORDS.tokens.contains(&part) {
                return true;
            }
            part.clear();
        }
        if c.is_ascii_alphabetic() {
            part.push(char::from(c.to_ascii_lowercase()));
        }
    }
    WORDS.tokens.contains(&part)
}

/// Replaces `{{var}}` placeholders using `values`. Returns rendered text and any unresolved names.
pub fn substitute_text(template: &str, values: &BTreeMap<String, String>) -> (String, Vec<String>) {
    let mut out = String::with_capacity(template.len());
    let mut missing = Vec::new();
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return (out, missing);
        };
        let key = after[..end].trim();
        if !key.is_empty()
            && let Some(val) = values.get(key)
        {
            out.push_str(val);
        } else {
            if !key.is_empty() && !missing.iter().any(|m| m == key) {
                missing.push(key.to_string());
            }
            out.push_str(&rest[start..start + 2 + end + 2]);
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    (out, missing)
}

/// Whether this step presses something, rather than hovering, focusing a field or moving on with Tab.
pub(super) fn activates(step: &PlaybookStep) -> bool {
    let focuses_field = matches!(
        step.role.as_deref(),
        Some("textbox" | "searchbox" | "checkbox" | "radio" | "switch" | "combobox")
    );
    match step.tool.trim().trim_start_matches("browser_") {
        "click" => {
            !focuses_field && matches!(step.mode.as_deref(), None | Some("click" | "double"))
        }
        "press" => matches!(step.key.as_deref(), None | Some("Enter" | "Space" | " ")),
        _ => false,
    }
}

/// What the step's name and note say it does.
fn named_risk(step: &PlaybookStep) -> Option<&'static str> {
    if !activates(step) {
        return None;
    }
    let link = step.role.as_deref() == Some("link") && step.tool.ends_with("click");
    let name = if link { link_label_risk } else { label_risk };
    let risks = [
        step.find.as_deref().and_then(name),
        step.note.as_deref().and_then(label_risk),
    ];
    if risks.contains(&Some("payment")) {
        return Some("payment");
    }
    risks.into_iter().flatten().next()
}

/// What the recorder (a form's own button) or the step's author said about it. This stays, whatever
/// the page makes of its control. A name that says so itself is left to the page.
pub(super) fn declared_risk(step: &PlaybookStep) -> Option<&'static str> {
    let note = step.note.as_deref().filter(|_| activates(step));
    let marked = step.high_risk && named_risk(step).is_none();
    note.and_then(label_risk)
        .or(marked.then_some("unapproved_write"))
}

/// What is known without the page. During a run the live control decides (see `replay`).
pub fn is_high_risk_step(step: &PlaybookStep) -> Option<&'static str> {
    named_risk(step).or(step.high_risk.then_some("unapproved_write"))
}

/// A generic variable name can still be bound to a sensitive input. Apply
/// the same rule to legacy data at read time and to newly saved playbooks.
pub(super) fn sensitive_variables(pb: &Playbook) -> BTreeSet<String> {
    let mut names: BTreeSet<String> = pb
        .variables
        .iter()
        .filter(|v| v.sensitive || is_sensitive_name(&v.name) || is_sensitive_name(&v.label))
        .map(|v| v.name.trim().to_owned())
        .collect();
    for step in &pb.steps {
        if step.find.as_deref().is_some_and(is_sensitive_name) {
            for text in [step.text.as_deref(), step.option.as_deref()]
                .into_iter()
                .flatten()
            {
                names.extend(substitute_text(text, &BTreeMap::new()).1);
            }
        }
    }
    names
}

/// Applies today's rules to a playbook an earlier version saved: which defaults must not be kept,
/// and which steps are marked high-risk.
pub(super) fn apply_current_rules(pb: &mut Playbook) {
    for step in &mut pb.steps {
        let by_name = |label: &Option<String>| label.as_deref().is_some_and(marked_by_old_names);
        if pb.risk_rules == 0 && activates(step) && (by_name(&step.find) || by_name(&step.note)) {
            step.high_risk = false;
        }
        step.high_risk = is_high_risk_step(step).is_some();
    }
    pb.risk_rules = 1;
    let sensitive = sensitive_variables(pb);
    for var in &mut pb.variables {
        if sensitive.contains(var.name.trim()) {
            var.sensitive = true;
            var.default_value.clear();
        }
    }
}

pub fn sanitize_playbook(mut pb: Playbook, now_ms: u64) -> Result<Playbook, RpcError> {
    pb.id = validate_id(&pb.id)?.to_string();
    // What is being saved was read or written under today's rules: its marks are meant.
    pb.risk_rules = 1;
    pb.name = truncate_utf8(pb.name.trim(), 160).to_string();
    if pb.name.is_empty() {
        return Err(invalid("playbook name is required"));
    }
    pb.description = truncate_utf8(pb.description.trim(), 600).to_string();
    pb.start_url = super::store::checked_field(&pb.start_url, 2000, "시작 URL")?;
    if pb.url_patterns.len() > 20 || pb.url_patterns.iter().any(|s| s.len() > 500) {
        return Err(invalid("URL 패턴은 20개, 항목별 500바이트까지 지원합니다."));
    }
    pb.url_patterns = pb
        .url_patterns
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if pb.url_patterns.is_empty()
        && let Some(origin) = url_origin(&pb.start_url)
    {
        pb.url_patterns.push(origin);
    }
    if pb.steps.len() > MAX_PLAYBOOK_STEPS || pb.variables.len() > MAX_PLAYBOOK_VARS {
        return Err(invalid(
            "플레이북은 최대 100단계와 50개 변수, URL 패턴 20개까지 지원합니다.",
        ));
    }
    apply_current_rules(&mut pb);
    let mut names = std::collections::HashSet::new();
    for var in &mut pb.variables {
        var.name = var.name.trim().to_string();
        if var.name.is_empty() || var.name.len() > 64 || !names.insert(var.name.clone()) {
            return Err(invalid("변수 이름은 중복 없이 1~64바이트로 지정하세요."));
        }
        var.label = truncate_utf8(var.label.trim(), 120).to_string();
        if var.default_value.len() > 1000 {
            return Err(invalid("변수 기본값이 1,000바이트를 초과합니다."));
        }
    }

    for (idx, step) in pb.steps.iter_mut().enumerate() {
        if step.id.trim().is_empty() {
            step.id = format!("step-{}", idx + 1);
        }
        step.tool = step.tool.trim().trim_start_matches("browser_").to_string();
        if step.find.as_deref().is_some_and(is_sensitive_name)
            && step.text.as_deref().is_some_and(|t| {
                let trimmed = t.trim();
                !(trimmed.starts_with("{{")
                    && trimmed.ends_with("}}")
                    && trimmed.len() > 4
                    && !trimmed[2..trimmed.len() - 2].contains("{{")
                    && !trimmed[2..trimmed.len() - 2].contains("}}"))
            })
        {
            step.text = Some("{{비밀번호}}".into());
        }
        if let Some(mode) = step.mode.as_deref() {
            let clean_mode = mode.trim();
            if matches!(clean_mode, "click" | "double" | "right" | "hover") {
                step.mode = Some(clean_mode.to_string());
            } else {
                step.mode = None;
            }
        }
        if let Some(save_as) = step.save_as.as_deref() {
            let trimmed = save_as.trim();
            if trimmed.is_empty() {
                step.save_as = None;
            } else if trimmed.len() > 48
                || !trimmed
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
            {
                return Err(invalid(
                    "saveAs 키는 1~48자의 문자·숫자·밑줄·하이픈만 사용할 수 있습니다.",
                ));
            } else {
                step.save_as = Some(trimmed.to_string());
            }
        }
        if let Some(rn) = step.repeat_next.as_mut() {
            rn.next_find = truncate_utf8(rn.next_find.trim(), 200).to_string();
            if rn.next_find.is_empty() {
                step.repeat_next = None;
            } else {
                rn.max_pages = rn.max_pages.clamp(1, 30);
            }
        }
        step.high_risk = is_high_risk_step(step).is_some();
    }
    pb.markdown = truncate_utf8(&pb.markdown, 16_000).to_string();
    if pb.created_at == 0 {
        pb.created_at = now_ms;
    }
    pb.updated_at = now_ms;
    Ok(pb)
}

const PLAYBOOK_FENCE_START: &str = "```agent-browser-playbook";

/// Exports a playbook to portable `SKILL.md` (compatible with OpenCode, Pi, and OMP) with an
/// embedded structured metadata block for lossless re-import.
pub fn to_skill_markdown(pb: &Playbook) -> String {
    let mut lines = Vec::new();
    lines.push("---".to_string());
    lines.push(format!("name: {}", pb.id));
    lines.push(format!(
        "description: {}",
        pb.description.replace(['\r', '\n'], " ")
    ));
    if !pb.start_url.is_empty() {
        lines.push(format!("startUrl: {}", pb.start_url));
    }
    lines.push("---".to_string());
    lines.push(String::new());
    lines.push(format!("# {}", pb.name));
    if !pb.description.is_empty() {
        lines.push(String::new());
        lines.push(pb.description.clone());
    }
    if !pb.variables.is_empty() {
        lines.push(String::new());
        lines.push("## 변수".to_string());
        for var in &pb.variables {
            let tag = if var.sensitive {
                " (민감·실행 시 입력)"
            } else if var.required {
                " (필수)"
            } else {
                ""
            };
            lines.push(format!("- `{{{{{}}}}}`: {}{}", var.name, var.label, tag));
        }
    }
    lines.push(String::new());
    lines.push("## 단계".to_string());
    if !pb.steps.is_empty() {
        for (idx, step) in pb.steps.iter().enumerate() {
            let target = step.find.as_deref().unwrap_or("");
            let detail = match step.tool.as_str() {
                "navigate" => format!("페이지 이동: {}", step.url.as_deref().unwrap_or("")),
                "fill" => format!("'{}' 입력: {}", target, step.text.as_deref().unwrap_or("")),
                "click" => format!("'{}' 클릭", target),
                "select" => format!(
                    "'{}' 선택: {}",
                    target,
                    step.option
                        .as_deref()
                        .unwrap_or(if step.checked == Some(false) {
                            "해제"
                        } else {
                            "체크"
                        })
                ),
                "press" => format!("{} 키 입력", step.key.as_deref().unwrap_or("Enter")),
                "extract" => format!("{} 추출", step.kind.as_deref().unwrap_or("table")),
                other => format!("{other} {target}").trim().to_string(),
            };
            lines.push(format!("{}. {}", idx + 1, detail));
        }
    } else if !pb.markdown.trim().is_empty() {
        lines.push(pb.markdown.clone());
    }
    lines.push(String::new());
    lines.push(PLAYBOOK_FENCE_START.to_string());
    if let Ok(json) = serde_json::to_string_pretty(pb) {
        lines.push(json);
    }
    lines.push("```".to_string());
    lines.join("\n")
}

/// Imports a playbook from `SKILL.md`. Prefers the embedded `agent-browser-playbook` JSON block,
/// and falls back to parsing YAML frontmatter + Markdown prose when importing an external skill.
pub fn from_skill_markdown(md: &str) -> Result<Playbook, RpcError> {
    if let Some(start) = md.find(PLAYBOOK_FENCE_START) {
        let after = &md[start + PLAYBOOK_FENCE_START.len()..];
        let body = after.trim_start_matches(['\r', '\n']);
        if let Some(end) = body.find("\n```") {
            let raw_json = body[..end].trim();
            if let Ok(mut pb) = serde_json::from_str::<Playbook>(raw_json) {
                // Imported skills must never silently enable unattended writes/payments.
                pb.allow_unattended_write = false;
                apply_current_rules(&mut pb);
                return Ok(pb);
            }
        }
    }
    // Fallback: parse YAML frontmatter + markdown body.
    let mut id = String::new();
    let mut description = String::new();
    let mut start_url = String::new();
    let mut body = md.trim();
    if let Some(rest) = body.strip_prefix("---")
        && let Some(end) = rest.find("\n---")
    {
        let fm = &rest[..end];
        for line in fm.lines() {
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim();
                let val = v.trim().trim_matches('"').trim_matches('\'');
                match key {
                    "name" => id = val.to_string(),
                    "description" => description = val.to_string(),
                    "startUrl" | "start_url" => start_url = val.to_string(),
                    _ => {}
                }
            }
        }
        body = rest[end + 4..].trim();
    }
    let title = body
        .lines()
        .find_map(|line| line.trim().strip_prefix("# ").map(str::trim))
        .unwrap_or("");
    let slug: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let final_id = if slug.trim_matches('-').is_empty() {
        format!("skill-{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
    } else {
        slug.trim_matches('-').to_string()
    };
    let url_patterns = url_origin(&start_url).into_iter().collect();
    Ok(Playbook {
        id: final_id.clone(),
        name: if !title.is_empty() {
            title.to_string()
        } else {
            final_id
        },
        description,
        start_url,
        url_patterns,
        variables: Vec::new(),
        steps: Vec::new(),
        markdown: body.to_string(),
        allow_unattended_write: false,
        risk_rules: 1,
        created_at: 0,
        updated_at: 0,
    })
}
