use tars_conformance::{cases, vectors};
use tars_data_protection::SecretProtector;

fn protector(active: &str) -> SecretProtector {
    let file = vectors("protected-data");
    let keys: Vec<(String, String)> = file["keys"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_owned()))
        .collect();
    SecretProtector::new(keys.iter().map(|(k, v)| (k.as_str(), v.as_str())), active).unwrap()
}

#[test]
fn unprotect() {
    let file = vectors("protected-data");
    let p = protector("v1");
    for case in cases(&file, "unprotect") {
        let result = p.unprotect(
            case["protected"].as_str().unwrap(),
            case["context"].as_str().unwrap(),
        );
        if case["fails"].as_bool() == Some(true) {
            assert!(result.is_err(), "{case}");
        } else {
            assert_eq!(
                result.unwrap(),
                case["plaintext"].as_str().unwrap(),
                "{case}"
            );
        }
    }
}

#[test]
fn round_trip_and_format() {
    let p = protector("v2");
    let protected = p.protect("olá ✓", "ctx");
    let (version, payload) = protected.split_once('.').unwrap();
    assert_eq!(version, "v2");
    use base64::Engine;
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(payload)
            .unwrap()
            .len(),
        12 + "olá ✓".len() + 16
    );
    assert_eq!(p.unprotect(&protected, "ctx").unwrap(), "olá ✓");
    assert!(p.unprotect(&protected, "other").is_err());
    assert_ne!(
        p.protect("x", ""),
        p.protect("x", ""),
        "a new nonce every time"
    );
}
