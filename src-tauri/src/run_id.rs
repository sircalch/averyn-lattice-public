//! Run identifiers are a storage concern, not an engine concern: the stored history (results, evidence) validates them
//! without any engine module, so the core never needs the scientific engines to list or load what was saved.

/// 1 to 64 ASCII alphanumerics or hyphens. Anything else (separators, dots, drive letters) is refused before it can
/// become part of a path.
pub(crate) fn valid_run_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

#[cfg(test)]
mod tests {
    use super::valid_run_id;

    #[test]
    fn accepts_plain_ids_and_refuses_anything_path_like() {
        assert!(valid_run_id("run-2026-11-18"));
        assert!(valid_run_id(&"a".repeat(64)));
        for bad in ["", "..", "a/b", "a\\b", "C:x", "a.b", "a b", "\u{f1}"] {
            assert!(!valid_run_id(bad), "{bad:?}");
        }
        assert!(!valid_run_id(&"a".repeat(65)));
    }
}
