//! What a control's name says it does. "결제하기" pays; "결제 수단" or "결제 내역" only names what a
//! menu, a list or a field is about. The page reads names the same way (`action-risk.ts`);
//! `tests/fixtures/approval-cases.json` holds the verdicts both must give.
use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Deserialize)]
struct Words {
    navigation: Vec<String>,
    phrases: Vec<String>,
    nouns: Vec<String>,
    between: Vec<String>,
    lookups: Vec<String>,
    endings: Vec<char>,
    acting: Vec<String>,
    payment: Vec<String>,
    delete: Vec<String>,
    submit: Vec<String>,
}

static WORDS: LazyLock<Words> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../protocol/action-risk.json"))
        .expect("bundled action vocabulary")
});

/// Words separated by one space. A name typed with gaps between its syllables ("결 제") is one word.
fn normalize(label: &str) -> Vec<char> {
    let lower = label.to_lowercase();
    let mut out = Vec::with_capacity(lower.len());
    let mut spaced = false;
    for word in lower.split(|c: char| !c.is_alphanumeric()) {
        let mut chars = word.chars();
        let Some(first) = chars.next() else { continue };
        let syllable = ('가'..='힣').contains(&first) && chars.next().is_none();
        if !out.is_empty() && !(syllable && spaced) {
            out.push(' ');
        }
        out.extend(word.chars());
        spaced = syllable;
    }
    out
}

fn is_letter(text: &[char], at: usize) -> bool {
    text.get(at).is_some_and(|c| c.is_alphanumeric())
}

/// Where `term` ends when it starts at `at`. English terms are whole words, also right next to
/// Korean ("카카오Pay"). Korean ones may be joined ("자동이체"), with or without their own space.
fn match_at(text: &[char], term: &str, at: usize) -> Option<usize> {
    let mut end = at;
    if term.is_ascii() {
        for c in term.chars() {
            (text.get(end) == Some(&c)).then_some(())?;
            end += 1;
        }
        let latin = |at: usize| is_letter(text, at) && !('가'..='힣').contains(&text[at]);
        let whole = !(at > 0 && latin(at - 1)) && !latin(end);
        return whole.then_some(end);
    }
    for c in term.chars() {
        if c == ' ' {
            end += usize::from(text.get(end) == Some(&' '));
        } else {
            (text.get(end) == Some(&c)).then_some(())?;
            end += 1;
        }
    }
    Some(end)
}

fn longest(text: &[char], terms: &[String], at: usize) -> Option<usize> {
    terms.iter().filter_map(|t| match_at(text, t, at)).max()
}

fn contains(text: &[char], terms: &[String]) -> bool {
    (0..text.len()).any(|at| longest(text, terms, at).is_some())
}

/// "결제 수단", "구매 승인 내역", "주문자": the end of an action's name used as the name of a menu.
fn menu_end(text: &[char], start: usize) -> Option<usize> {
    let sends = |end: usize| {
        let rest = &text[end..];
        let rest = rest.strip_prefix(&[' ']).unwrap_or(rest);
        matches!(rest, ['하', '기' | '시' | '세', ..] | ['합', '니', ..])
    };
    // "구매 요청" opens a list; "구매 요청하기" sends the request.
    let mut best = longest(text, &WORDS.phrases, start).filter(|end| !sends(*end));
    let mut at = best.max(longest(text, &WORDS.nouns, start));
    while let Some(mut end) = at {
        if text.get(end).is_some_and(|c| WORDS.endings.contains(c)) && !is_letter(text, end + 1) {
            end += 1;
            best = Some(end);
        }
        let next = end + usize::from(text.get(end) == Some(&' '));
        at = longest(text, &WORDS.lookups, next);
        if at.is_some() {
            best = at;
        } else {
            at = longest(text, &WORDS.nouns, next).max(longest(text, &WORDS.between, next));
        }
    }
    best
}

pub(super) fn label_risk(label: &str) -> Option<&'static str> {
    let text = normalize(label);
    let name: String = text.iter().filter(|c| **c != ' ').collect();
    if name.is_empty() || in_navigation(&name) {
        return None;
    }
    let mut rest = Vec::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        match menu_end(&text, at) {
            Some(end) => {
                rest.push('|');
                at = end;
            }
            None => {
                rest.push(text[at]);
                at += 1;
            }
        }
    }
    if contains(&rest, &WORDS.delete) {
        Some("unapproved_write")
    } else if contains(&rest, &WORDS.payment) {
        Some("payment")
    } else {
        contains(&rest, &WORDS.submit).then_some("unapproved_write")
    }
}

/// On a link, "결제" or "조회/이체" names the page it opens. "결제하기" and "삭제" still act.
pub(super) fn link_label_risk(label: &str) -> Option<&'static str> {
    let text = normalize(label);
    label_risk(label).filter(|_| contains(&text, &WORDS.acting) || contains(&text, &WORDS.delete))
}

fn in_navigation(name: &str) -> bool {
    let base = name
        .strip_suffix("조회")
        .or_else(|| name.strip_suffix("보기"));
    WORDS.navigation.iter().any(|known| {
        let known = known.replace(' ', "");
        known == name || base == Some(&known)
    })
}

/// Up to 0.14 a playbook step was marked high-risk when its name merely contained one of the words,
/// even across a space ("배송 금액" holds "송금"). Such a mark says nothing the name does not.
pub(super) fn marked_by_old_names(label: &str) -> bool {
    let lower = label.to_ascii_lowercase();
    let compact: String = lower.split_whitespace().collect();
    if compact.is_empty() || in_navigation(&compact) {
        return false;
    }
    let words: Vec<_> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let english = format!(" {} ", words.join(" "));
    [&WORDS.delete, &WORDS.payment, &WORDS.submit]
        .into_iter()
        .flatten()
        .any(|term| {
            if term.is_ascii() {
                english.contains(&format!(" {term} "))
            } else {
                compact.contains(&term.replace(' ', ""))
            }
        })
}
