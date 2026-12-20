//! The conformance vectors of `spec/conformance/`, read by every crate's tests.

use serde_json::Value;
use std::path::PathBuf;

/// The repository's `spec/` folder.
pub fn spec_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../spec")
}

/// Reads `spec/conformance/{name}.json`.
pub fn vectors(name: &str) -> Value {
    let path = spec_dir().join("conformance").join(format!("{name}.json"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// The array `key` of a vector file.
pub fn cases<'a>(file: &'a Value, key: &str) -> &'a Vec<Value> {
    file[key]
        .as_array()
        .unwrap_or_else(|| panic!("no array '{key}'"))
}
