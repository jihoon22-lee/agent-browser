use super::windows_quote;
#[test]
fn structured_windows_arguments_preserve_unicode_quotes_and_trailing_backslashes() {
    assert_eq!(windows_quote("plain"), "plain");
    assert_eq!(windows_quote(""), "\"\"");
    assert_eq!(windows_quote("한글 space\\"), "\"한글 space\\\\\"");
    assert_eq!(windows_quote("a\"b"), "\"a\\\"b\"");
    assert_eq!(windows_quote("a\\\" b"), "\"a\\\\\\\" b\"");
}
