//! spec/conformance/passkeys.json through the service, with this engine.

use async_trait::async_trait;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Duration, Utc};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tars_core::TarsError;
use tars_passkeys::*;
use tars_passkeys_rustcrypto::RustCryptoPasskeyEngine;

#[derive(Default)]
struct Credentials(Mutex<Vec<StoredPasskey>>);

#[async_trait]
impl PasskeyCredentialStore for Credentials {
    async fn find(&self, id: &[u8]) -> Result<Option<StoredPasskey>, TarsError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.registration.credential_id == id)
            .cloned())
    }
    async fn list(&self, user: &[u8]) -> Result<Vec<StoredPasskey>, TarsError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .iter()
            .filter(|p| p.user_handle == user)
            .cloned()
            .collect())
    }
    async fn add(&self, passkey: StoredPasskey) -> Result<(), TarsError> {
        self.0.lock().unwrap().push(passkey);
        Ok(())
    }
    async fn record_use(
        &self,
        id: &[u8],
        count: u32,
        backed_up: bool,
        at: DateTime<Utc>,
    ) -> Result<(), TarsError> {
        for p in self
            .0
            .lock()
            .unwrap()
            .iter_mut()
            .filter(|p| p.registration.credential_id == id)
        {
            (
                p.registration.sign_count,
                p.registration.backed_up,
                p.last_used_at,
            ) = (count, backed_up, Some(at));
        }
        Ok(())
    }
}

fn b64(v: &Value) -> Vec<u8> {
    URL_SAFE_NO_PAD.decode(v.as_str().unwrap()).unwrap()
}

fn setup(
    vectors: &Value,
) -> (
    PasskeyService,
    Arc<Credentials>,
    Arc<MemoryPasskeyCeremonyStore>,
) {
    let origins = vectors["origins"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o.as_str().unwrap().to_owned())
        .collect();
    let options = PasskeysOptions::new(vectors["rpId"].as_str().unwrap(), "Example", origins);
    let (credentials, ceremonies) = (
        Arc::new(Credentials::default()),
        Arc::new(MemoryPasskeyCeremonyStore::default()),
    );
    let engine = Arc::new(RustCryptoPasskeyEngine::new(options.clone()).unwrap());
    (
        PasskeyService::new(engine, credentials.clone(), ceremonies.clone(), options).unwrap(),
        credentials,
        ceremonies,
    )
}

#[tokio::test]
async fn conformance_vectors() {
    let vectors: Value = serde_json::from_str(
        &std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../spec/conformance/passkeys.json"
        ))
        .unwrap(),
    )
    .unwrap();
    let expires = Utc::now() + Duration::minutes(5);

    for case in vectors["registration"].as_array().unwrap() {
        let (service, _, ceremonies) = setup(&vectors);
        let challenge = PasskeyChallenge {
            kind: CeremonyKind::Registration,
            options_json: case["options"].to_string(),
            user_handle: Some(b64(&case["options"]["user"]["id"])),
        };
        ceremonies.store("c", challenge, expires).await;
        let result = service
            .finish_registration("c", &case["response"].to_string(), "key")
            .await;
        let name = case["name"].as_str().unwrap();
        match &case["expected"] {
            Value::Null => assert_eq!(
                result.unwrap_err().code.as_deref(),
                case["error"].as_str(),
                "{name}"
            ),
            e => {
                let p = result.unwrap_or_else(|err| panic!("{name}: {err:?}"));
                let r = &p.registration;
                assert_eq!(r.credential_id, b64(&e["credentialId"]), "{name}");
                assert_eq!(p.user_handle, b64(&e["userHandle"]), "{name}");
                assert_eq!(r.public_key, b64(&e["publicKey"]), "{name}");
                assert_eq!(
                    r.sign_count as u64,
                    e["signCount"].as_u64().unwrap(),
                    "{name}"
                );
                assert_eq!(r.aaguid.as_deref(), e["aaguid"].as_str(), "{name}");
                assert_eq!(
                    r.backup_eligible,
                    e["backupEligible"].as_bool().unwrap(),
                    "{name}"
                );
                assert_eq!(r.backed_up, e["backedUp"].as_bool().unwrap(), "{name}");
                assert_eq!(
                    serde_json::to_value(&r.transports).unwrap(),
                    e["transports"],
                    "{name}"
                );
            }
        }
    }

    for case in vectors["signIn"].as_array().unwrap() {
        let (service, credentials, ceremonies) = setup(&vectors);
        if let Some(c) = case.get("credential") {
            credentials.0.lock().unwrap().push(StoredPasskey {
                registration: PasskeyRegistration {
                    credential_id: b64(&c["id"]),
                    public_key: b64(&c["publicKey"]),
                    sign_count: c["signCount"].as_u64().unwrap() as u32,
                    transports: vec![],
                    aaguid: None,
                    backup_eligible: true,
                    backed_up: true,
                },
                user_handle: b64(&c["userHandle"]),
                name: "key".into(),
                created_at: Utc::now(),
                last_used_at: None,
            });
        }
        let challenge = PasskeyChallenge {
            kind: CeremonyKind::SignIn,
            options_json: case["options"].to_string(),
            user_handle: None,
        };
        ceremonies.store("c", challenge, expires).await;
        let result = service
            .finish_sign_in("c", &case["response"].to_string())
            .await;
        let name = case["name"].as_str().unwrap();
        match &case["expected"] {
            Value::Null => assert_eq!(
                result.unwrap_err().code.as_deref(),
                case["error"].as_str(),
                "{name}"
            ),
            e => {
                let signed = result.unwrap_or_else(|err| panic!("{name}: {err:?}"));
                assert_eq!(signed.user_handle, b64(&e["userHandle"]), "{name}");
                assert_eq!(signed.credential_id, b64(&e["credentialId"]), "{name}");
                let stored = credentials.0.lock().unwrap()[0].registration.sign_count;
                assert_eq!(stored as u64, e["signCount"].as_u64().unwrap(), "{name}");
            }
        }
        // Finishing consumed the ceremony.
        assert!(ceremonies.take("c").await.is_none());
    }
}

#[tokio::test]
async fn options_ask_for_what_the_spec_fixes() {
    let vectors = serde_json::json!({ "rpId": "example.com", "origins": ["https://example.com"] });
    let (service, _, _) = setup(&vectors);
    let user = PasskeyUser {
        handle: vec![1, 2],
        name: "ana".into(),
        display_name: "Ana".into(),
    };
    let registration: Value = serde_json::from_str(
        &service
            .begin_registration(&user)
            .await
            .unwrap()
            .options_json,
    )
    .unwrap();
    assert_eq!(
        registration["authenticatorSelection"]["residentKey"],
        "required"
    );
    assert_eq!(
        registration["authenticatorSelection"]["userVerification"],
        "required"
    );
    assert_eq!(registration["attestation"], "none");
    let sign_in = service.begin_sign_in().await;
    let options: Value = serde_json::from_str(&sign_in.options_json).unwrap();
    assert_eq!(options["allowCredentials"], serde_json::json!([]));
    // A sign-in ceremony can't be finished as a registration.
    let err = service
        .finish_registration(&sign_in.ceremony_id, "{}", "key")
        .await
        .unwrap_err();
    assert_eq!(err.code.as_deref(), Some(CEREMONY_NOT_FOUND));
}
