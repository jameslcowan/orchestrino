//! Allow only browser push providers. A paired client can't choose arbitrary
//! network destinations. Never put subscription URLs or task text into errors.
use super::{
    jobs::{lock, Shared},
    store::{now, Error, Result, PAIR, UNAVAILABLE},
};
use crate::push;
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::sync::OnceLock;

fn allowed(endpoint: &str) -> bool {
    static URL: OnceLock<Regex> = OnceLock::new();
    URL.get_or_init(||Regex::new(r"^https://(?:fcm\.googleapis\.com/(?:fcm|wp)/send|updates\.push\.services\.mozilla\.com/wpush/v[12]|web\.push\.apple\.com)/[A-Za-z0-9_:+/=.~-]{1,2048}$").unwrap())
        .is_match(endpoint) && !endpoint.split('/').any(|part|matches!(part,"."|".."))
}

fn keys(db: &Connection) -> Result<(String, String)> {
    if let Some(k) = db
        .query_row(
            "SELECT publicKey,privateKey FROM push_keys WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
    {
        return Ok(k);
    }
    let pair = push::keys().map_err(|_| UNAVAILABLE)?;
    db.execute(
        "INSERT INTO push_keys VALUES (1,?,?)",
        params![pair.0, pair.1],
    )?;
    Ok(pair)
}
pub fn status(db: &Connection, device: &str) -> Result<Value> {
    let public = keys(db)?.0;
    let subscribed: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM push_devices WHERE device=?)",
        [device],
        |r| r.get(0),
    )?;
    Ok(json!({"publicKey":public,"subscribed":subscribed}))
}
pub fn subscribe(db: &Connection, device: &str, data: Option<&Value>) -> Result<Value> {
    let invalid = Error(
        400,
        "Unsupported push subscription. Use this device’s browser alerts instead.",
    );
    let sub = data.ok_or(invalid)?;
    if sub.is_null() {
        db.execute("DELETE FROM push_devices WHERE device=?", [device])?;
    } else {
        let endpoint = sub["endpoint"]
            .as_str()
            .filter(|s| allowed(s))
            .ok_or(invalid)?;
        let p = sub["keys"]["p256dh"].as_str().ok_or(invalid)?;
        let auth = sub["keys"]["auth"].as_str().ok_or(invalid)?;
        if !push::valid_key(p, auth) {
            return Err(invalid);
        }
        if db.execute("INSERT OR REPLACE INTO push_devices SELECT id,?,?,? FROM devices WHERE id=? AND expires>?",
            params![endpoint,p,auth,device,now()])?==0 {return Err(PAIR)}
    }
    Ok(json!({"ok":true}))
}
pub fn notify(shared: &Shared, id: &str) -> Result<()> {
    let (pair, targets) = {
        let state = lock(shared)?;
        let mut stmt = state.db.prepare(
            "SELECT device,endpoint,p256dh,auth FROM push_devices
            JOIN devices ON devices.id=push_devices.device WHERE devices.expires>?",
        )?;
        let entries = stmt
            .query_map([now()], |r| {
                Ok([r.get::<_, String>(0)?, r.get(1)?, r.get(2)?, r.get(3)?])
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if entries.is_empty() {
            return Ok(());
        }
        (keys(&state.db)?, entries)
    };
    for [device, url, p, auth] in targets {
        if allowed(&url)
            && matches!(
                push::send(&pair.0, &pair.1, &url, &p, &auth, id),
                Ok(404 | 410)
            )
        {
            lock(shared)?.db.execute(
                "DELETE FROM push_devices WHERE device=? AND endpoint=?",
                params![device, url],
            )?;
        }
    }
    Ok(())
}
#[test]
fn destinations_are_limited_to_push_services() {
    for url in [
        "https://web.push.apple.com/abc",
        "https://fcm.googleapis.com/fcm/send/a:b=",
        "https://updates.push.services.mozilla.com/wpush/v2/a-3",
    ] {
        assert!(allowed(url))
    }
    for url in [
        "http://web.push.apple.com/abc",
        "https://web.push.apple.com@localhost/t",
        "https://fcm.googleapis.com/fcm/send/../abc",
        "https://localhost/test",
    ] {
        assert!(!allowed(url))
    }
}
