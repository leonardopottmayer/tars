//! [`PasskeyEngine`] on the RustCrypto crates. It does the WebAuthn checks of spec/passkeys.md (client data type,
//! challenge and origin; RP ID hash; user presence and verification; the signature with the stored COSE key) and
//! leaves the other rules to `tars-passkeys`' service. Attestation is `none`: a registration's attestation statement
//! is not checked, so the authenticator's brand is never trusted. Algorithms: ES256, EdDSA (Ed25519) and RS256.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ciborium::Value;
use rand::RngCore;
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};
use tars_passkeys::{
    PasskeyAssertion, PasskeyEngine, PasskeyRegistration, PasskeyUser, PasskeyVerificationError,
    PasskeysOptions, StoredPasskey,
};

type Result<T> = std::result::Result<T, PasskeyVerificationError>;

fn fail(message: impl Into<String>) -> PasskeyVerificationError {
    PasskeyVerificationError(message.into())
}

fn b64(value: Option<&Json>, what: &str) -> Result<Vec<u8>> {
    let text = value
        .and_then(Json::as_str)
        .ok_or_else(|| fail(format!("The response has no {what}.")))?;
    URL_SAFE_NO_PAD
        .decode(text)
        .map_err(|_| fail(format!("The {what} is not base64url.")))
}

fn challenge() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

const UP: u8 = 0x01;
const UV: u8 = 0x04;
const BE: u8 = 0x08;
const BS: u8 = 0x10;
const AT: u8 = 0x40;

/// The parts of authenticator data the checks read.
struct AuthData<'a> {
    flags: u8,
    sign_count: u32,
    /// After the 37 fixed bytes: the attested credential data and extensions.
    rest: &'a [u8],
}

pub struct RustCryptoPasskeyEngine {
    options: PasskeysOptions,
}

impl RustCryptoPasskeyEngine {
    pub fn new(options: PasskeysOptions) -> std::result::Result<Self, String> {
        options.validate()?;
        Ok(Self { options })
    }

    /// Rule 3 on the client data, then rules 2 and 3 on the authenticator data.
    fn check<'a>(
        &self,
        options_json: &str,
        response: &Json,
        kind: &str,
        auth_data: &'a [u8],
    ) -> Result<AuthData<'a>> {
        let options: Json = serde_json::from_str(options_json)
            .map_err(|_| fail("The ceremony options are not JSON."))?;
        let client_data = b64(response.get("clientDataJSON"), "clientDataJSON")?;
        let client: Json = serde_json::from_slice(&client_data)
            .map_err(|_| fail("The client data is not JSON."))?;
        if client.get("type").and_then(Json::as_str) != Some(kind) {
            return Err(fail("The client data type does not match the ceremony."));
        }
        if client.get("challenge").is_none() || client.get("challenge") != options.get("challenge")
        {
            return Err(fail("The challenge is not the ceremony's."));
        }
        let origin = client
            .get("origin")
            .and_then(Json::as_str)
            .unwrap_or_default();
        if !self.options.origins.iter().any(|o| o == origin) {
            return Err(fail("The origin is not allowed."));
        }
        if auth_data.len() < 37 {
            return Err(fail("The authenticator data is too short."));
        }
        if auth_data[..32] != Sha256::digest(self.options.rp_id.as_bytes())[..] {
            return Err(fail("The RP ID hash does not match."));
        }
        let flags = auth_data[32];
        if flags & UP == 0 || flags & UV == 0 {
            return Err(fail("The user was not present and verified."));
        }
        let sign_count = u32::from_be_bytes(auth_data[33..37].try_into().unwrap());
        Ok(AuthData {
            flags,
            sign_count,
            rest: &auth_data[37..],
        })
    }
}

fn map_get(map: &[(Value, Value)], key: i64) -> Option<&Value> {
    map.iter()
        .find(|(k, _)| {
            k.as_integer()
                .is_some_and(|k| i128::from(k) == i128::from(key))
        })
        .map(|(_, v)| v)
}

fn int(map: &[(Value, Value)], key: i64) -> Option<i128> {
    map_get(map, key)?.as_integer().map(i128::from)
}

fn bytes(map: &[(Value, Value)], key: i64) -> Option<&[u8]> {
    map_get(map, key)?.as_bytes().map(Vec::as_slice)
}

enum PublicKey {
    Es256(p256::ecdsa::VerifyingKey),
    Ed25519(ed25519_dalek::VerifyingKey),
    Rs256(rsa::pkcs1v15::VerifyingKey<Sha256>),
}

/// Reads a COSE key of a supported algorithm.
fn read_key(cose: &[u8]) -> Result<PublicKey> {
    let key: Value =
        ciborium::from_reader(cose).map_err(|_| fail("The public key is not CBOR."))?;
    let map = key
        .as_map()
        .ok_or_else(|| fail("The public key is not a COSE map."))?;
    let bad = || fail("The public key is malformed.");
    match (int(map, 1), int(map, 3)) {
        // EC2, ES256 on P-256.
        (Some(2), Some(-7)) => {
            let (x, y) = (
                bytes(map, -2).ok_or_else(bad)?,
                bytes(map, -3).ok_or_else(bad)?,
            );
            if int(map, -1) != Some(1) || x.len() != 32 || y.len() != 32 {
                return Err(fail("The EC2 key is not P-256."));
            }
            let point = p256::EncodedPoint::from_affine_coordinates(x.into(), y.into(), false);
            p256::ecdsa::VerifyingKey::from_encoded_point(&point)
                .map(PublicKey::Es256)
                .map_err(|_| bad())
        }
        // OKP, EdDSA on Ed25519.
        (Some(1), Some(-8)) => {
            let x: [u8; 32] = bytes(map, -2)
                .and_then(|x| x.try_into().ok())
                .ok_or_else(bad)?;
            ed25519_dalek::VerifyingKey::from_bytes(&x)
                .map(PublicKey::Ed25519)
                .map_err(|_| bad())
        }
        // RSA, RS256 (PKCS#1 v1.5 with SHA-256).
        (Some(3), Some(-257)) => {
            let n = rsa::BigUint::from_bytes_be(bytes(map, -1).ok_or_else(bad)?);
            let e = rsa::BigUint::from_bytes_be(bytes(map, -2).ok_or_else(bad)?);
            let key = rsa::RsaPublicKey::new(n, e).map_err(|_| bad())?;
            Ok(PublicKey::Rs256(rsa::pkcs1v15::VerifyingKey::new(key)))
        }
        _ => Err(fail("The public key algorithm is not supported.")),
    }
}

/// Verifies `signature` over `message` (rule 4).
fn verify(key: &PublicKey, message: &[u8], signature: &[u8]) -> Result<()> {
    use p256::ecdsa::signature::Verifier;
    let bad = || fail("The signature does not verify.");
    match key {
        PublicKey::Es256(key) => {
            let sig = p256::ecdsa::Signature::from_der(signature).map_err(|_| bad())?;
            key.verify(message, &sig).map_err(|_| bad())
        }
        PublicKey::Ed25519(key) => {
            let sig = ed25519_dalek::Signature::from_slice(signature).map_err(|_| bad())?;
            key.verify_strict(message, &sig).map_err(|_| bad())
        }
        PublicKey::Rs256(key) => {
            let sig = rsa::pkcs1v15::Signature::try_from(signature).map_err(|_| bad())?;
            key.verify(message, &sig).map_err(|_| bad())
        }
    }
}

impl PasskeyEngine for RustCryptoPasskeyEngine {
    fn create_registration_options(&self, user: &PasskeyUser, exclude: &[Vec<u8>]) -> String {
        json!({
            "rp": { "name": self.options.rp_name, "id": self.options.rp_id },
            "user": { "id": URL_SAFE_NO_PAD.encode(&user.handle), "name": user.name, "displayName": user.display_name },
            "challenge": challenge(),
            "pubKeyCredParams": [
                { "type": "public-key", "alg": -8 },
                { "type": "public-key", "alg": -7 },
                { "type": "public-key", "alg": -257 }
            ],
            "timeout": self.options.timeout.num_milliseconds(),
            "excludeCredentials": exclude.iter().map(|id| json!({ "id": URL_SAFE_NO_PAD.encode(id), "type": "public-key" })).collect::<Vec<_>>(),
            "authenticatorSelection": { "residentKey": "required", "requireResidentKey": true, "userVerification": "required" },
            "attestation": "none"
        })
        .to_string()
    }

    fn verify_registration(
        &self,
        options_json: &str,
        response_json: &str,
    ) -> Result<PasskeyRegistration> {
        let body: Json =
            serde_json::from_str(response_json).map_err(|_| fail("The response is not JSON."))?;
        let response = body
            .get("response")
            .ok_or_else(|| fail("The response has no response."))?;
        let raw_id = b64(body.get("rawId"), "rawId")?;
        let attestation = b64(response.get("attestationObject"), "attestationObject")?;
        let object: Value = ciborium::from_reader(attestation.as_slice())
            .map_err(|_| fail("The attestation object is not CBOR."))?;
        let auth_data = object
            .as_map()
            .and_then(|m| m.iter().find(|(k, _)| k.as_text() == Some("authData")))
            .and_then(|(_, v)| v.as_bytes())
            .ok_or_else(|| fail("The attestation object has no authenticator data."))?;
        let data = self.check(options_json, response, "webauthn.create", auth_data)?;
        if data.flags & AT == 0 || data.rest.len() < 18 {
            return Err(fail("The authenticator data has no credential."));
        }
        let aaguid = &data.rest[..16];
        let id_len = u16::from_be_bytes([data.rest[16], data.rest[17]]) as usize;
        let id = data
            .rest
            .get(18..18 + id_len)
            .ok_or_else(|| fail("The credential id is cut short."))?;
        if id != raw_id {
            return Err(fail("The credential id is not the response's."));
        }
        // The COSE key is one CBOR item; extensions may follow it.
        let mut key_bytes = &data.rest[18 + id_len..];
        let before = key_bytes.len();
        let _: Value = ciborium::from_reader(&mut key_bytes)
            .map_err(|_| fail("The public key is not CBOR."))?;
        let public_key = data.rest[18 + id_len..18 + id_len + before - key_bytes.len()].to_vec();
        // An unsupported algorithm fails here rather than at the first sign-in.
        read_key(&public_key)?;
        let transports = response
            .get("transports")
            .and_then(Json::as_array)
            .map(|t| {
                t.iter()
                    .filter_map(|t| t.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        let aaguid = (aaguid != [0u8; 16]).then(|| {
            let h: String = aaguid.iter().map(|b| format!("{b:02x}")).collect();
            format!(
                "{}-{}-{}-{}-{}",
                &h[..8],
                &h[8..12],
                &h[12..16],
                &h[16..20],
                &h[20..]
            )
        });
        Ok(PasskeyRegistration {
            credential_id: raw_id,
            public_key,
            sign_count: data.sign_count,
            transports,
            aaguid,
            backup_eligible: data.flags & BE != 0,
            backed_up: data.flags & BS != 0,
        })
    }

    fn create_sign_in_options(&self) -> String {
        json!({
            "challenge": challenge(),
            "timeout": self.options.timeout.num_milliseconds(),
            "rpId": self.options.rp_id,
            "allowCredentials": [],
            "userVerification": "required"
        })
        .to_string()
    }

    fn verify_sign_in(
        &self,
        options_json: &str,
        response_json: &str,
        credential: &StoredPasskey,
    ) -> Result<PasskeyAssertion> {
        let body: Json =
            serde_json::from_str(response_json).map_err(|_| fail("The response is not JSON."))?;
        let response = body
            .get("response")
            .ok_or_else(|| fail("The response has no response."))?;
        let raw_id = b64(body.get("rawId"), "rawId")?;
        if raw_id != credential.registration.credential_id {
            return Err(fail("The response is for another credential."));
        }
        let auth_data = b64(response.get("authenticatorData"), "authenticatorData")?;
        let data = self.check(options_json, response, "webauthn.get", &auth_data)?;
        let client_data = b64(response.get("clientDataJSON"), "clientDataJSON")?;
        let signature = b64(response.get("signature"), "signature")?;
        let mut message = auth_data.clone();
        message.extend_from_slice(&Sha256::digest(&client_data));
        verify(
            &read_key(&credential.registration.public_key)?,
            &message,
            &signature,
        )?;
        let user_handle = match response.get("userHandle") {
            Some(Json::String(_)) => b64(response.get("userHandle"), "userHandle")?,
            _ => Vec::new(),
        };
        Ok(PasskeyAssertion {
            credential_id: raw_id,
            user_handle,
            sign_count: data.sign_count,
            backed_up: data.flags & BS != 0,
        })
    }
}
