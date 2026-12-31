//! Which steps of a playbook log in. A login page stops a run only when the playbook has no steps of
//! its own for it, or lacks the values they type.
use super::playbook::{PlaybookStep, activates};

/// Steps that type a password and send it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PasswordForm {
    pub first: usize,
    /// The step that types the password.
    pub password: usize,
    pub last: usize,
    /// They log in, rather than give someone a password: they change no data, and a page that is
    /// logged in already needs none of them.
    pub login: bool,
}

impl PasswordForm {
    pub(super) fn contains(&self, step: usize) -> bool {
        (self.first..=self.last).contains(&step)
    }

    /// The step whose field tells that the page shows this form. A banner to close first may be missing.
    pub(super) fn shown(&self, steps: &[PlaybookStep]) -> usize {
        let field = |i: &usize| !steps[*i].optional && steps[*i].find.is_some();
        (self.first..self.password)
            .find(field)
            .unwrap_or(self.password)
    }
}

fn tool(step: &PlaybookStep) -> &str {
    step.tool.trim().trim_start_matches("browser_")
}

fn compact(name: &str) -> String {
    let kept = name.chars().filter(|c| c.is_alphanumeric());
    kept.flat_map(char::to_lowercase).collect()
}

fn is_password(name: &str) -> bool {
    let name = compact(name);
    ["password", "passwd", "passcode", "비밀번호", "패스워드"]
        .iter()
        .any(|word| name.contains(word))
        || ["pwd", "pw", "암호"]
            .iter()
            .any(|word| name.ends_with(word))
}

fn types_password(step: &PlaybookStep) -> bool {
    let variable = step.text.as_deref().filter(|t| t.trim().starts_with("{{"));
    tool(step) == "fill"
        && [step.find.as_deref(), variable]
            .into_iter()
            .flatten()
            .any(is_password)
}

fn names_login(step: &PlaybookStep) -> bool {
    let name = compact(step.find.as_deref().unwrap_or_default());
    let name = name.trim_end_matches("하기");
    activates(step)
        && (["로그인", "로그온"].iter().any(|word| name.ends_with(word))
            || ["login", "logon", "signin", "signon"]
                .iter()
                .any(|word| name.starts_with(word)))
}

/// Sends a login form whatever it is called: Enter, or a button like "확인" and "다음".
fn moves_on(step: &PlaybookStep) -> bool {
    const NAMES: [&str; 13] = [
        "확인",
        "다음",
        "계속",
        "접속",
        "입장",
        "들어가기",
        "시작",
        "next",
        "continue",
        "submit",
        "ok",
        "enter",
        "go",
    ];
    let name = compact(step.find.as_deref().unwrap_or_default());
    tool(step) == "press" || NAMES.contains(&name.trim_end_matches("하기")) || names_login(step)
}

pub(super) fn password_forms(steps: &[PlaybookStep]) -> Vec<PasswordForm> {
    // What may come between the first field and the button: the other fields and "다음" of a two-page login.
    let within = |step: &PlaybookStep| {
        step.optional
            || matches!(tool(step), "fill" | "select" | "wait")
            || (matches!(tool(step), "click" | "press") && (!activates(step) || moves_on(step)))
    };
    let mut forms: Vec<PasswordForm> = Vec::new();
    let mut from = 0;
    while let Some(at) = steps.iter().skip(from).position(types_password) {
        let password = from + at;
        let rest = &steps[password + 1..];
        let presses = |step: &PlaybookStep| activates(step) && !step.optional;
        let sent = rest
            .iter()
            .position(presses)
            .filter(|end| rest[..*end].iter().all(within));
        let last = sent.map_or(password, |end| password + 1 + end);
        let first = (from..password)
            .rev()
            .take_while(|i| within(&steps[*i]))
            .filter(|i| tool(&steps[*i]) != "wait")
            .last()
            .unwrap_or(password);
        let form = &steps[first..=last];
        let count = |test: fn(&PlaybookStep) -> bool| form.iter().filter(|s| test(s)).count();
        // Without the word itself: what a playbook does first of all, with one password and an ID or so.
        let opens = steps[..first]
            .iter()
            .all(|s| s.optional || matches!(tool(s), "navigate" | "wait" | "snapshot" | "extract"))
            && count(types_password) == 1
            && count(|s| tool(s) == "fill") <= 3;
        forms.push(PasswordForm {
            first,
            password,
            last,
            login: sent.is_some()
                && moves_on(&steps[last])
                && (form.iter().any(names_login) || opens),
        });
        from = last + 1;
    }
    forms
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(line: &str) -> PlaybookStep {
        let (tool, rest) = line.split_once(' ').unwrap();
        let (optional, tool) = (tool.ends_with('?'), tool.trim_end_matches('?'));
        let mut step = PlaybookStep {
            tool: tool.into(),
            optional,
            ..Default::default()
        };
        match tool {
            "navigate" => step.url = Some(rest.into()),
            "press" => step.key = Some(rest.into()),
            _ => step.find = Some(rest.into()),
        }
        if tool == "fill" {
            step.text = Some(format!("{{{{{rest}}}}}"));
        }
        step
    }

    fn forms(steps: &[&str]) -> Vec<(usize, usize, bool)> {
        let steps: Vec<_> = steps.iter().map(|s| step(s)).collect();
        let found = password_forms(&steps);
        found.iter().map(|f| (f.first, f.last, f.login)).collect()
    }

    #[test]
    fn finds_the_steps_that_log_in() {
        let login = |steps: &[&str], first, last| {
            assert_eq!(forms(steps), [(first, last, true)], "{steps:?}");
        };
        login(
            &["fill 아이디", "fill 비밀번호", "click 로그인", "click 공지"],
            0,
            2,
        );
        login(
            &[
                "navigate /login",
                "fill User ID",
                "fill Password",
                "press Enter",
                "click Home",
            ],
            1,
            3,
        );
        login(
            &[
                "click? 쿠키 닫기",
                "fill 회사코드",
                "fill 사번",
                "fill 비밀번호",
                "click 확인",
            ],
            0,
            4,
        );
        // The link that opens the form, and a login on two pages.
        login(
            &[
                "click 로그인",
                "fill 아이디",
                "fill 비밀번호",
                "press Enter",
                "click 공지",
            ],
            0,
            3,
        );
        login(
            &["fill Email", "click Next", "fill Password", "click Sign in"],
            0,
            3,
        );
        // Later on, the button has to say so.
        login(
            &[
                "click 주문 목록",
                "fill 아이디",
                "fill 비밀번호",
                "click 로그인하기",
            ],
            1,
            3,
        );
        login(
            &[
                "snapshot page",
                "wait page",
                "fill 아이디",
                "wait page",
                "fill 비밀번호",
                "click 로그인",
            ],
            2,
            5,
        );
        // An optional step in between does not end the form.
        login(
            &[
                "fill 아이디",
                "fill 비밀번호",
                "click? 팝업 닫기",
                "click 로그인",
            ],
            0,
            3,
        );
    }

    #[test]
    fn tells_other_passwords_from_a_login() {
        let other = |steps: &[&str], first, last| {
            assert_eq!(forms(steps), [(first, last, false)], "{steps:?}");
        };
        other(
            &["fill 이름", "fill 이메일", "fill 비밀번호", "click 저장"],
            0,
            3,
        );
        other(
            &[
                "fill 아이디",
                "fill 비밀번호",
                "fill 비밀번호 확인",
                "click 확인",
            ],
            0,
            3,
        );
        other(
            &[
                "click 사용자 추가",
                "fill 이름",
                "fill 비밀번호",
                "click 확인",
            ],
            1,
            3,
        );
        other(&["fill 카드 비밀번호", "click 결제하기"], 0, 1);
        // The button says what the password is for, whatever came before.
        other(&["click 로그인", "fill 비밀번호", "click 계정 삭제"], 0, 2);
        // Never sent.
        other(&["fill 아이디", "fill 비밀번호"], 0, 1);
        other(&["fill 비밀번호", "navigate /home", "click 로그인"], 0, 0);
        assert_eq!(
            forms(&["fill 검색어", "click 로그인 기록", "click 조회"]),
            []
        );
    }

    #[test]
    fn a_login_page_belongs_to_the_site_of_its_application() {
        use super::super::playbook::same_site;
        let erp = "https://erp.example.co.kr/home";
        assert!(same_site(erp, "https://sso.example.co.kr/login?next=/home"));
        assert!(same_site(
            "https://example.com/",
            "https://login.example.com:8443/"
        ));
        assert!(same_site("http://intranet/a", "http://intranet/b"));
        for other in [
            "https://other.co.kr/",
            "https://example.co.kr.evil.test/",
            "about:blank",
            "",
        ] {
            assert!(!same_site(erp, other), "{other}");
        }
        assert!(same_site("https://app.acme.io/", "https://auth.acme.io/"));
        assert!(same_site("https://app.abc.io/", "https://auth.abc.io/"));
        for (one, two) in [
            ("https://one.github.io/", "https://two.github.io/"),
            (
                "https://one.koreacentral-01.azurewebsites.net/",
                "https://two.koreacentral-01.azurewebsites.net/",
            ),
            (
                "https://one.execute-api.ap-northeast-2.amazonaws.com/",
                "https://two.execute-api.ap-northeast-2.amazonaws.com/",
            ),
            ("https://one.com.co/", "https://two.com.co/"),
            ("https://one.hs.kr/", "https://two.hs.kr/"),
            ("https://one.seoul.kr/", "https://two.seoul.kr/"),
            ("https://one.sch.uk/", "https://two.sch.uk/"),
        ] {
            assert!(same_site(one, one), "{one}");
            assert!(!same_site(one, two), "{one}");
        }
        assert!(!same_site("http://10.0.0.5/", "http://10.0.0.6/"));
        assert!(!same_site("http://127.0.0.1:81/", "http://127.0.0.1:82/"));
    }

    #[test]
    fn finds_every_login_of_a_playbook() {
        let steps = [
            "fill 아이디",
            "fill 비밀번호",
            "click 로그인",
            "click 내보내기",
            "navigate https://other.example/",
            "fill ID",
            "fill PW",
            "click Login",
            "click Import",
        ];
        assert_eq!(forms(&steps), [(0, 2, true), (5, 7, true)]);
    }
}
