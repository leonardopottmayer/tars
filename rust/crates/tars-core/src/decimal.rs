/// Whether `value` is a decimal string as spec/json.md says: `^-?(0|[1-9][0-9]*)(\.[0-9]+)?$`.
pub fn is_decimal(value: &str) -> bool {
    let unsigned = value.strip_prefix('-').unwrap_or(value);
    let (int, frac) = match unsigned.split_once('.') {
        Some((int, frac)) => (int, Some(frac)),
        None => (unsigned, None),
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    digits(int) && (int == "0" || !int.starts_with('0')) && frac.is_none_or(digits)
}

/// Whether two decimal strings are the same value (`"149.90"` and `"149.9"`, `"-0"` and `"0"`), exactly, at any size.
/// `false` when either is not a decimal string.
pub fn decimal_eq(a: &str, b: &str) -> bool {
    is_decimal(a) && is_decimal(b) && normalize(a) == normalize(b)
}

/// Sign, integer digits and fraction digits without insignificant zeros; zero has no sign.
fn normalize(value: &str) -> (bool, &str, &str) {
    let negative = value.starts_with('-');
    let unsigned = value.trim_start_matches('-');
    let (int, frac) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    let int = int.trim_start_matches('0');
    let frac = frac.trim_end_matches('0');
    (negative && !(int.is_empty() && frac.is_empty()), int, frac)
}
