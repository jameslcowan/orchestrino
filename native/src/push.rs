//! VAPID keys use the same uncompressed base64url representation as the
//! previous host. Never send task contents, error bodies or client credentials.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use std::time::Duration;
use web_push_native::{
    jwt_simple::algorithms::ES256KeyPair,
    p256::{elliptic_curve::sec1::ToSec1Point, PublicKey},
    Auth, WebPushBuilder,
};

const INVALID: &str = "Invalid push subscription.";
fn raw(key: &ES256KeyPair) -> Result<String, String> {
    let public = PublicKey::from_sec1_bytes(&key.public_key().to_bytes()).map_err(|_| INVALID)?;
    Ok(B64.encode(public.to_sec1_point(false).as_bytes()))
}
pub fn keys() -> Result<(String, String), String> {
    let pair = ES256KeyPair::generate();
    Ok((raw(&pair)?, B64.encode(pair.to_bytes())))
}
fn receiver(p: &str, auth: &str) -> Option<(PublicKey, Auth)> {
    if p.len() != 87 || auth.len() != 22 {
        return None;
    }
    Some((
        PublicKey::from_sec1_bytes(&B64.decode(p).ok()?).ok()?,
        Auth::try_from(B64.decode(auth).ok()?.as_slice()).ok()?,
    ))
}
pub fn valid_key(p: &str, auth: &str) -> bool {
    receiver(p, auth).is_some()
}
fn payload(
    public: &str,
    private: &str,
    endpoint: &str,
    p: &str,
    auth: &str,
    id: &str,
) -> Result<ureq::http::Request<Vec<u8>>, String> {
    if id.is_empty()
        || id.len() > 96
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err(INVALID.into());
    }
    let (pk, auth) = receiver(p, auth).ok_or(INVALID)?;
    let pair = ES256KeyPair::from_bytes(&B64.decode(private).map_err(|_| INVALID)?)
        .map_err(|_| INVALID)?;
    if raw(&pair)? != public {
        return Err(INVALID.into());
    }
    let mut req = WebPushBuilder::new(endpoint.parse().map_err(|_| INVALID)?, pk, auth)
        .with_valid_duration(Duration::from_secs(3600))
        .with_vapid(&pair, "https://github.com/jameslcowan/orchestrino")
        .build(serde_json::json!({"run":id}).to_string())
        .map_err(|_| INVALID)?;
    req.headers_mut()
        .insert("urgency", ureq::http::HeaderValue::from_static("high"));
    Ok(req)
}
pub fn send(
    public: &str,
    private: &str,
    endpoint: &str,
    p: &str,
    auth: &str,
    id: &str,
) -> Result<u16, String> {
    let req = payload(public, private, endpoint, p, auth, id)?;
    let agent = ureq::Agent::config_builder()
        .proxy(None)
        .https_only(true)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(8)))
        .http_status_as_error(false)
        .build()
        .new_agent();
    agent
        .run(req)
        .map(|r| r.status().as_u16())
        .map_err(|_| "Push notification failed.".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_notification_uses_existing_key_format() {
        let (public, private) = keys().unwrap();
        let subscriber = keys().unwrap().0;
        let auth = B64.encode([13; 16]);
        assert_eq!((public.len(), private.len()), (87, 43));
        assert!(valid_key(&subscriber, &auth));
        assert!(!valid_key("invalid", &auth));
        let req = payload(
            &public,
            &private,
            "https://web.push.apple.com/fixture",
            &subscriber,
            &auth,
            "opaque-run",
        )
        .unwrap();
        assert_eq!(req.headers()["ttl"], "3600");
        assert!(req.headers()["authorization"]
            .to_str()
            .unwrap()
            .contains(&public));
        assert_eq!(req.headers()["content-encoding"], "aes128gcm");
        assert!(!req.body().windows(10).any(|s| s == b"opaque-run"));
    }
}
