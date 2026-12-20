use std::sync::Arc;
use tars_conformance::{cases, vectors};
use tars_totp::*;

#[test]
fn totp_vectors() {
    let file = vectors("totp");
    let secret = file["secret"].as_str().unwrap();
    for case in cases(&file, "codes") {
        let step = step_of(case["unix"].as_u64().unwrap());
        assert_eq!(step, case["step"].as_u64().unwrap());
        assert_eq!(
            code_at(secret, step).unwrap(),
            case["code"].as_str().unwrap()
        );
    }
    for case in cases(&file, "uris") {
        assert_eq!(
            enrollment_uri(
                case["issuer"].as_str().unwrap(),
                case["account"].as_str().unwrap(),
                secret
            ),
            case["uri"].as_str().unwrap()
        );
    }
    let now = file["now"].as_u64().unwrap();
    for case in cases(&file, "verify") {
        let got = verify(
            secret,
            case["code"].as_str().unwrap(),
            now,
            case["lastUsedStep"].as_u64(),
        );
        assert_eq!(got, case["step"].as_u64(), "{}", case["reason"]);
    }
    for case in cases(&file, "recoveryCodes") {
        let input = case["input"].as_str().unwrap();
        assert_eq!(
            normalize_recovery_code(input),
            case["normalized"].as_str().unwrap()
        );
        assert_eq!(hash_recovery_code(input), case["hash"].as_str().unwrap());
    }
}

#[tokio::test]
async fn enrollment_and_verification() {
    let protector = tars_data_protection::SecretProtector::new(
        [("v1", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=")],
        "v1",
    )
    .unwrap();
    let totp = Totp::new(Arc::new(MemoryTotpStore::default()), protector, "Tars");
    assert_eq!(
        totp.verify("u1", "123456").await.unwrap_err().code(),
        codes::NOT_ENABLED
    );
    let enrollment = totp.begin("u1", "ana@example.com").await.unwrap();
    assert_eq!(enrollment.secret.len(), 32);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let code = code_at(&enrollment.secret, step_of(now)).unwrap();
    let recovery = totp.confirm("u1", &code).await.unwrap();
    assert_eq!(recovery.len(), 10);
    assert_eq!(
        totp.verify("u1", &code).await.unwrap_err().code(),
        codes::INVALID_CODE,
        "replay"
    );
    let next = code_at(&enrollment.secret, step_of(now) + 1).unwrap();
    totp.verify("u1", &next).await.unwrap();
    totp.verify("u1", &recovery[0].to_lowercase())
        .await
        .unwrap();
    assert!(
        totp.verify("u1", &recovery[0]).await.is_err(),
        "a recovery code works once"
    );
    assert_eq!(
        totp.begin("u1", "ana@example.com")
            .await
            .unwrap_err()
            .code(),
        codes::ALREADY_ENABLED
    );
}
