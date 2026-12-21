//! spec/conformance/identity-provider.json.

use base64::Engine as _;
use tars_conformance::{cases, vectors};
use tars_identity_provider::*;

#[test]
fn pkce() {
    for case in cases(&vectors("identity-provider"), "pkce") {
        let verifier = case["verifier"].as_str().unwrap();
        if case["fails"] == true {
            assert!(!pkce::is_valid_verifier(verifier), "{}", case["reason"]);
        } else {
            let challenge = case["challenge"].as_str().unwrap();
            assert_eq!(pkce::challenge(verifier), challenge, "{}", case["reason"]);
            assert!(pkce::verify(verifier, challenge));
        }
    }
}

#[test]
fn redirect_uris_and_client_ids() {
    let v = vectors("identity-provider");
    for case in cases(&v, "redirectUris") {
        let (r, q) = (
            case["registered"].as_str().unwrap(),
            case["requested"].as_str().unwrap(),
        );
        assert_eq!(
            redirect_uris::matches(r, q),
            case["matches"] == true,
            "{}",
            case["reason"]
        );
    }
    for case in cases(&v, "registrableRedirectUris") {
        assert_eq!(
            redirect_uris::is_registrable(case["uri"].as_str().unwrap()),
            case["valid"] == true,
            "{}",
            case["uri"]
        );
    }
    for case in cases(&v, "clientIdMetadataUrls") {
        let url = case["url"].as_str().unwrap();
        assert_eq!(
            client_id_metadata_urls::is_valid(url),
            case["valid"] == true,
            "{}",
            case["reason"]
        );
    }
}

#[test]
fn device_user_codes() {
    let v = &vectors("identity-provider")["deviceUserCodes"];
    assert_eq!(v["alphabet"], device_user_codes::ALPHABET);
    for case in v["display"].as_array().unwrap() {
        assert_eq!(
            device_user_codes::display(case["code"].as_str().unwrap()),
            case["shown"]
        );
    }
    for case in v["normalize"].as_array().unwrap() {
        assert_eq!(
            device_user_codes::normalize(case["input"].as_str().unwrap()),
            case["normalized"]
        );
    }
    let code = device_user_codes::generate();
    assert_eq!(device_user_codes::normalize(&code), code);
}

#[test]
fn dpop() {
    let v = vectors("identity-provider");
    let (now, lifetime) = (
        v["now"].as_i64().unwrap(),
        v["proofLifetimeSeconds"].as_i64().unwrap(),
    );
    for case in cases(&v, "dpopToken") {
        let request = DpopRequest {
            method: "POST",
            url: v["tokenUrl"].as_str().unwrap(),
            now,
            lifetime,
            access_token: None,
        };
        let result = verify_dpop_proof(case["proof"].as_str().unwrap(), &request);
        match case["fails"] == true {
            true => assert!(result.is_err(), "{}", case["reason"]),
            false => assert_eq!(
                result.unwrap().jkt,
                case["jkt"].as_str().unwrap(),
                "{}",
                case["reason"]
            ),
        }
    }
    for case in cases(&v, "dpopResource") {
        let request = DpopRequest {
            method: "GET",
            url: case["url"].as_str().unwrap(),
            now,
            lifetime,
            access_token: v["accessToken"].as_str(),
        };
        // A resource server also needs the proof's key to be the token's cnf.jkt.
        let accepted = verify_dpop_proof(case["proof"].as_str().unwrap(), &request)
            .is_ok_and(|p| Some(p.jkt.as_str()) == case["jkt"].as_str());
        assert_eq!(accepted, case["fails"] != true, "{}", case["reason"]);
    }
}

#[test]
fn certificates() {
    for case in cases(&vectors("identity-provider"), "certificates") {
        let der = base64::engine::general_purpose::STANDARD
            .decode(case["derBase64"].as_str().unwrap())
            .unwrap();
        assert_eq!(
            client_certificates::thumbprint(&der),
            case["x5t#S256"].as_str().unwrap()
        );
        let from_header =
            client_certificates::from_header(case["clientCertHeader"].as_str().unwrap()).unwrap();
        assert_eq!(from_header, der);
        let dn = case["subjectDn"].as_str().unwrap();
        assert!(client_certificates::subject_matches(&der, dn), "{dn}");
        assert!(!client_certificates::subject_matches(
            &der,
            "CN=someone-else"
        ));
    }
}

#[test]
fn metadata_urls() {
    let v = vectors("identity-provider");
    for case in cases(&v, "resourceMetadataUrls") {
        assert_eq!(
            metadata_urls::protected_resource(case["resource"].as_str().unwrap()).as_deref(),
            case["metadata"].as_str()
        );
    }
    for case in cases(&v, "authorizationServerMetadataUrls") {
        let issuer = case["issuer"].as_str().unwrap();
        assert_eq!(
            metadata_urls::authorization_server(issuer).as_deref(),
            case["oauth"].as_str()
        );
        assert_eq!(
            metadata_urls::openid_configuration(issuer),
            case["openid"].as_str().unwrap()
        );
    }
    let mcp = ProtectedResource {
        resource: "https://api.example/mcp".into(),
        authorization_servers: vec!["https://id.example".into()],
        scopes_supported: vec!["mcp".into()],
    };
    assert_eq!(
        mcp.challenge(Some("invalid_token"), None),
        "Bearer resource_metadata=\"https://api.example/.well-known/oauth-protected-resource/mcp\", error=\"invalid_token\""
    );
}
