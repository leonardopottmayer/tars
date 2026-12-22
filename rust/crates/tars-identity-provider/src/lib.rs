//! The rules of spec/identity-provider.md that every implementation checks the same way, so a client written
//! against one works with the other, and what a resource server (an MCP server among them) publishes so a client
//! finds its authorization server (RFC 9728).

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as B64};
use rand::Rng;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use url::{Host, Url};

fn sha256(bytes: &[u8]) -> String {
    B64.encode(Sha256::digest(bytes))
}

/// PKCE (RFC 7636) with `S256`, the only method the spec accepts.
pub mod pkce {
    /// Whether the verifier is 43 to 128 characters of `A-Z a-z 0-9 - . _ ~`.
    pub fn is_valid_verifier(verifier: &str) -> bool {
        (43..=128).contains(&verifier.len())
            && verifier
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
    }

    /// BASE64URL(SHA-256(ASCII(verifier))).
    pub fn challenge(verifier: &str) -> String {
        super::sha256(verifier.as_bytes())
    }

    /// Whether the verifier is valid and answers the challenge, compared in constant time.
    pub fn verify(verifier: &str, challenge: &str) -> bool {
        is_valid_verifier(verifier) && super::challenge_eq(&self::challenge(verifier), challenge)
    }
}

fn challenge_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

/// An `http` URL on a loopback IP literal (`127.x.x.x`, `[::1]`); `localhost` is not one.
fn loopback(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    let is_loopback = match url.host()? {
        Host::Ipv4(ip) => ip.octets()[0] == 127,
        Host::Ipv6(ip) => ip.is_loopback(),
        Host::Domain(_) => false,
    };
    (url.scheme() == "http" && is_loopback).then_some(url)
}

/// Redirect URIs: exact match, the port ignored only on loopback IP literals (RFC 8252, section 7.3).
pub mod redirect_uris {
    use super::*;

    pub fn matches(registered: &str, requested: &str) -> bool {
        if registered == requested {
            return true;
        }
        let (Some(mut r), Some(mut q)) = (loopback(registered), loopback(requested)) else {
            return false;
        };
        let _ = (r.set_port(None), q.set_port(None));
        r == q
    }

    /// Whether a client may register `uri`: https, loopback http, or a private-use scheme with a dot.
    pub fn is_registrable(uri: &str) -> bool {
        if uri.contains('#') || uri.contains('*') {
            return false;
        }
        let Ok(url) = Url::parse(uri) else {
            return false;
        };
        match url.scheme() {
            "https" => true,
            "http" => loopback(uri).is_some(),
            scheme => scheme.contains('.'),
        }
    }
}

/// Which `client_id` values name a Client ID Metadata Document, and which of those are accepted.
pub mod client_id_metadata_urls {
    use super::*;

    pub fn is_metadata_document_client_id(client_id: &str) -> bool {
        client_id.starts_with("https://")
    }

    /// Absolute https, a path other than `/`, no fragment, user info or dot segments, the default port, at most
    /// 2048 characters.
    pub fn is_valid(url: &str) -> bool {
        if url.len() > 2048 || !url.starts_with("https://") || url.contains('#') {
            return false;
        }
        let Ok(parsed) = Url::parse(url) else {
            return false;
        };
        let authority = url[8..].split(['/', '?']).next().unwrap_or_default();
        if !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.port().is_some()
            || authority.contains('@')
        {
            return false;
        }
        // Url removes dot segments on parsing, so they are looked for in the raw path.
        let raw_path = url[8..]
            .find('/')
            .map(|i| url[8 + i..].split('?').next().unwrap_or_default())
            .unwrap_or("");
        raw_path.len() > 1 && !raw_path.split('/').any(|s| s == "." || s == "..")
    }
}

/// Device flow user codes (RFC 8628, section 6.1): 8 characters with no vowels, shown as `XXXX-XXXX`.
pub mod device_user_codes {
    use super::*;

    pub const ALPHABET: &str = "BCDFGHJKLMNPQRSTVWXZ";
    pub const LENGTH: usize = 8;

    pub fn generate() -> String {
        let alphabet = ALPHABET.as_bytes();
        let mut rng = rand::thread_rng();
        (0..LENGTH)
            .map(|_| alphabet[rng.gen_range(0..alphabet.len())] as char)
            .collect()
    }

    pub fn display(code: &str) -> String {
        if code.len() == LENGTH {
            format!("{}-{}", &code[..4], &code[4..])
        } else {
            code.into()
        }
    }

    /// What the user typed, uppercased with everything outside the alphabet removed.
    pub fn normalize(input: &str) -> String {
        input
            .to_uppercase()
            .chars()
            .filter(|c| ALPHABET.contains(*c))
            .collect()
    }
}

/// A DPoP proof that passed: its key's RFC 7638 thumbprint (`cnf.jkt`) and its `jti`, whose replay check needs
/// state every instance shares and so is the caller's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DpopProof {
    pub jkt: String,
    pub jti: String,
}

/// The request a DPoP proof goes with.
#[derive(Debug, Clone)]
pub struct DpopRequest<'a> {
    pub method: &'a str,
    pub url: &'a str,
    /// Unix seconds.
    pub now: i64,
    /// How far `iat` may be from `now`, either way. 60 s.
    pub lifetime: i64,
    /// At a resource server: the access token, whose hash `ath` must be.
    pub access_token: Option<&'a str>,
}

/// The RFC 7638 SHA-256 thumbprint of an EC P-256 JWK.
pub fn jwk_thumbprint(jwk: &tars_identity::Jwk) -> String {
    let canonical = json!({ "crv": jwk.crv, "kty": jwk.kty, "x": jwk.x, "y": jwk.y });
    sha256(canonical.to_string().as_bytes())
}

// htu is compared without query and fragment (RFC 9449, section 4.3).
fn target(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    Some(format!(
        "{}://{}{}{}",
        url.scheme(),
        url.host_str()?,
        port,
        url.path()
    ))
}

/// Checks a DPoP proof (RFC 9449) as the spec says: `typ` `dpop+jwt`, ES256, the public key in `jwk`, `jti`, `htm`,
/// `htu`, `iat` within the lifetime, and `ath` when it goes with an access token. A resource server then compares
/// the thumbprint with the token's `cnf.jkt`.
pub fn verify_dpop_proof(proof: &str, request: &DpopRequest) -> Result<DpopProof, String> {
    use p256::ecdsa::signature::Verifier;
    let fail = |m: &str| Err(format!("The DPoP proof {m}."));
    let parts: Vec<&str> = proof.split('.').collect();
    let [header, payload, signature] = parts[..] else {
        return fail("is not a JWT");
    };
    let decode = |part: &str| {
        B64.decode(part)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
    };
    let (Some(h), Some(p)) = (decode(header), decode(payload)) else {
        return fail("is not a JWT");
    };
    if h["typ"] != "dpop+jwt" {
        return fail("has a typ other than dpop+jwt");
    }
    if h["alg"] != "ES256" {
        return fail("is not ES256");
    }
    if h["jwk"].get("d").is_some() {
        return fail("holds a private key in its jwk");
    }
    let Ok(jwk) = serde_json::from_value::<tars_identity::Jwk>(h["jwk"].clone()) else {
        return fail("has no jwk");
    };
    let key = jwk
        .verifying_key()
        .ok_or("The DPoP proof's jwk is not a P-256 key.")?;
    let sig = B64
        .decode(signature)
        .ok()
        .and_then(|s| p256::ecdsa::Signature::from_slice(&s).ok());
    if !sig.is_some_and(|sig| {
        key.verify(format!("{header}.{payload}").as_bytes(), &sig)
            .is_ok()
    }) {
        return fail("does not verify with its jwk");
    }
    let jti = p["jti"]
        .as_str()
        .filter(|j| !j.is_empty())
        .ok_or("The DPoP proof has no jti.")?;
    if p["htm"].as_str() != Some(request.method) {
        return fail("is for another method");
    }
    if p["htu"].as_str().and_then(target).is_none()
        || p["htu"].as_str().and_then(target) != target(request.url)
    {
        return fail("is for another URL");
    }
    if !p["iat"]
        .as_i64()
        .is_some_and(|iat| (request.now - iat).abs() <= request.lifetime)
    {
        return fail("has an iat outside the accepted window");
    }
    if let Some(token) = request.access_token {
        if p["ath"].as_str() != Some(&sha256(token.as_bytes())) {
            return fail("has an ath that is not the access token's hash");
        }
    }
    Ok(DpopProof {
        jkt: jwk_thumbprint(&jwk),
        jti: jti.into(),
    })
}

/// Client certificates for mutual TLS (RFC 8705) and the RFC 9440 `Client-Cert` header a reverse proxy forwards.
pub mod client_certificates {
    use super::*;

    pub const HEADER_NAME: &str = "client-cert";

    /// BASE64URL(SHA-256(DER)): the `x5t#S256` confirmation of a certificate-bound token.
    pub fn thumbprint(der: &[u8]) -> String {
        sha256(der)
    }

    /// The DER certificate in a `Client-Cert` value (`:base64:`).
    pub fn from_header(value: &str) -> Option<Vec<u8>> {
        let inner = value.strip_prefix(':')?.strip_suffix(':')?;
        let der = STANDARD.decode(inner).ok()?;
        x509_parser::parse_x509_certificate(&der).ok()?;
        Some(der)
    }

    /// Whether the certificate's subject is `subject_dn` (RFC 4514), attribute by attribute, values compared
    /// case-insensitively, so order, escaping and spacing don't matter.
    pub fn subject_matches(der: &[u8], subject_dn: &str) -> bool {
        let Ok((_, cert)) = x509_parser::parse_x509_certificate(der) else {
            return false;
        };
        let mut actual: Vec<String> = cert
            .subject()
            .iter_attributes()
            .map(|a| {
                let value = a
                    .as_str()
                    .map(String::from)
                    .unwrap_or_else(|_| String::from_utf8_lossy(a.attr_value().data).into());
                format!(
                    "{}={}",
                    a.attr_type().to_id_string(),
                    value.trim().to_uppercase()
                )
            })
            .collect();
        actual.sort();
        attributes_of(subject_dn).is_some_and(|expected| expected == actual)
    }

    // RFC 4514, section 3, and the names certificates commonly carry.
    fn oid(name: &str) -> Option<&'static str> {
        Some(match name.to_uppercase().as_str() {
            "CN" => "2.5.4.3",
            "L" => "2.5.4.7",
            "ST" => "2.5.4.8",
            "O" => "2.5.4.10",
            "OU" => "2.5.4.11",
            "C" => "2.5.4.6",
            "STREET" => "2.5.4.9",
            "DC" => "0.9.2342.19200300.100.1.25",
            "UID" => "0.9.2342.19200300.100.1.1",
            "SERIALNUMBER" => "2.5.4.5",
            "E" | "EMAILADDRESS" => "1.2.840.113549.1.9.1",
            _ => return None,
        })
    }

    /// The attributes of an RFC 4514 string as sorted `OID=VALUE`, or `None` when it names one it can't. RDNs end
    /// at an unescaped `,` or `;`, multi-valued ones at `+`; escapes (`\,`, `\C3\A9`) are undone.
    fn attributes_of(dn: &str) -> Option<Vec<String>> {
        let mut attributes = Vec::new();
        let (mut kind, mut value): (String, Option<Vec<u8>>) = (String::new(), None);
        let mut known = true;
        let mut end = |kind: &mut String, value: &mut Option<Vec<u8>>| {
            let name = kind.trim();
            if let (false, Some(v)) = (name.is_empty(), value.as_ref()) {
                let oid = if name.chars().all(|c| c.is_ascii_digit() || c == '.') {
                    Some(name.to_owned())
                } else {
                    oid(name).map(String::from)
                };
                known &= oid.is_some();
                let text = String::from_utf8_lossy(v).trim().to_uppercase();
                attributes.push(format!("{}={text}", oid.unwrap_or_default()));
            }
            kind.clear();
            *value = None;
        };
        let chars: Vec<char> = dn.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            let push = |bytes: &[u8], kind: &mut String, value: &mut Option<Vec<u8>>| match value {
                Some(v) => v.extend_from_slice(bytes),
                None => kind.push_str(&String::from_utf8_lossy(bytes)),
            };
            if c == '\\' && i + 1 < chars.len() {
                let hex: String = chars[i + 1..(i + 3).min(chars.len())].iter().collect();
                if hex.len() == 2 && hex.chars().all(|h| h.is_ascii_hexdigit()) {
                    push(
                        &[u8::from_str_radix(&hex, 16).unwrap()],
                        &mut kind,
                        &mut value,
                    );
                    i += 3;
                } else {
                    push(chars[i + 1].to_string().as_bytes(), &mut kind, &mut value);
                    i += 2;
                }
                continue;
            }
            if c == '=' && value.is_none() {
                value = Some(Vec::new());
            } else if c == '+' || c == ',' || c == ';' {
                end(&mut kind, &mut value);
            } else {
                push(c.to_string().as_bytes(), &mut kind, &mut value);
            }
            i += 1;
        }
        end(&mut kind, &mut value);
        attributes.sort();
        known.then_some(attributes)
    }
}

/// Where the metadata of an issuer (RFC 8414, OpenID Connect Discovery) and of a resource (RFC 9728) are.
pub mod metadata_urls {
    use super::*;

    fn inserted(url: &str, well_known: &str) -> Option<String> {
        let u = Url::parse(url).ok()?;
        let port = u.port().map(|p| format!(":{p}")).unwrap_or_default();
        let path = u.path().strip_suffix('/').unwrap_or(u.path());
        Some(format!(
            "{}://{}{port}{well_known}{path}",
            u.scheme(),
            u.host_str()?
        ))
    }

    pub fn authorization_server(issuer: &str) -> Option<String> {
        inserted(issuer, "/.well-known/oauth-authorization-server")
    }

    pub fn openid_configuration(issuer: &str) -> String {
        format!(
            "{}/.well-known/openid-configuration",
            issuer.strip_suffix('/').unwrap_or(issuer)
        )
    }

    pub fn protected_resource(resource: &str) -> Option<String> {
        inserted(resource, "/.well-known/oauth-protected-resource")
    }
}

/// What a resource server publishes (RFC 9728) and answers without a valid token.
#[derive(Debug, Clone)]
pub struct ProtectedResource {
    /// The resource URL, the tokens' audience (`https://api.example/mcp`).
    pub resource: String,
    pub authorization_servers: Vec<String>,
    pub scopes_supported: Vec<String>,
}

impl ProtectedResource {
    pub fn metadata(&self) -> Value {
        json!({
            "resource": self.resource,
            "authorization_servers": self.authorization_servers,
            "scopes_supported": self.scopes_supported,
            "bearer_methods_supported": ["header"],
            "dpop_signing_alg_values_supported": ["ES256"]
        })
    }

    /// The `WWW-Authenticate` of a `401` (`error` `invalid_token` when a token was sent) or a `403`
    /// (`insufficient_scope`, with the scope needed).
    pub fn challenge(&self, error: Option<&str>, scope: Option<&str>) -> String {
        let url = metadata_urls::protected_resource(&self.resource).unwrap_or_default();
        let mut value = format!("Bearer resource_metadata=\"{url}\"");
        if let Some(error) = error {
            value.push_str(&format!(", error=\"{error}\""));
        }
        if let Some(scope) = scope {
            value.push_str(&format!(", scope=\"{scope}\""));
        }
        value
    }

    /// Serves the metadata at its well-known path, on the resource's host.
    pub fn router<S: Clone + Send + Sync + 'static>(&self) -> axum::Router<S> {
        let url = metadata_urls::protected_resource(&self.resource).unwrap_or_default();
        let path = Url::parse(&url)
            .map(|u| u.path().to_owned())
            .unwrap_or_default();
        let body = axum::Json(self.metadata());
        axum::Router::new().route(&path, axum::routing::get(move || async move { body }))
    }
}
