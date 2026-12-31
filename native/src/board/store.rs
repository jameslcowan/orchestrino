//! Read the same private SQLite file as previous hosts. Only persisted JSON
//! produced by the board itself can supply a card's saved details and progress.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

#[derive(Debug, Clone, Copy)]
pub struct Error(pub u16, pub &'static str);
pub type Result<T> = std::result::Result<T, Error>;
pub const UNAVAILABLE: Error = Error(503, "Board unavailable. Check the host.");
pub const CONFLICT: Error = Error(409, "This card or run changed. Refresh and try again.");
pub const DAY: i64 = 86_400_000;
pub const PAIR: Error = Error(401, "Pair this device first.");
const NAMES: [&str; 5] = ["neon", "gpt", "claude", "grok", "copilot"];
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        UNAVAILABLE
    }
}
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        UNAVAILABLE
    }
}
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub fn token() -> Result<String> {
    let mut bytes = [0; 18];
    getrandom::fill(&mut bytes).map_err(|_| UNAVAILABLE)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
pub fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f' | b'-'))
}
pub fn private(meta: &fs::Metadata) -> bool {
    meta.uid() == unsafe { libc::geteuid() } && meta.mode() & 0o077 == 0
}
pub fn open(dir: &Path) -> Result<Connection> {
    let meta = dir.symlink_metadata()?;
    let denied = Error(
        503,
        "Use a private board directory and database owned by this user.",
    );
    if !meta.is_dir() || !private(&meta) {
        return Err(denied);
    }
    // SQLite NOFOLLOW also rejects parent aliases, e.g. macOS /var → /private/var.
    // Resolve only the checked directory. Never follow a database symlink.
    let physical = dir.canonicalize()?;
    let resolved = physical.metadata()?;
    if (meta.dev(), meta.ino()) != (resolved.dev(), resolved.ino()) {
        return Err(denied);
    }
    let file = physical.join("board.sqlite");
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&file)
    {
        Ok(_) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(_) => return Err(denied),
    }
    let meta = file.symlink_metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || !private(&meta) {
        return Err(denied);
    }
    let db = Connection::open_with_flags(
        &file,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.execute_batch("
    PRAGMA busy_timeout=3000;
    PRAGMA foreign_keys=ON;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS devices(
      id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, label TEXT NOT NULL,
      origin TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invites(digest TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS cards(
      id TEXT PRIMARY KEY, details TEXT NOT NULL, lane INTEGER NOT NULL, version INTEGER NOT NULL,
      updated INTEGER NOT NULL, latest TEXT);
    CREATE TABLE IF NOT EXISTS runs(
      id TEXT PRIMARY KEY, card TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      state TEXT NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL,
      snapshot TEXT NOT NULL, progress TEXT NOT NULL, result TEXT, reviewer TEXT, reviewExpires INTEGER);
    CREATE INDEX IF NOT EXISTS run_history ON runs(card,started);
    CREATE UNIQUE INDEX IF NOT EXISTS one_active ON runs(card)
      WHERE state IN ('queued','running','cancelling','review');
    CREATE TABLE IF NOT EXISTS push_keys (
      id INTEGER PRIMARY KEY CHECK(id=1), publicKey TEXT NOT NULL, privateKey TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_devices (
      device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
      endpoint TEXT UNIQUE NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL);")?;
    Ok(db)
}

pub fn invite(db: &mut Connection, origin: &str) -> Result<Value> {
    let code = token()?;
    let expires = now() + 600_000;
    let tx = db.transaction()?;
    tx.execute(
        "DELETE FROM invites WHERE origin=? OR expires<=?",
        params![origin, now()],
    )?;
    tx.execute(
        "INSERT INTO invites VALUES (?,?,?)",
        params![hash(&code), origin, expires],
    )?;
    tx.commit()?;
    Ok(json!({"code":code,"expires":expires,"url":format!("{origin}/#pair={code}")}))
}
fn text(value: &Value, max: usize, min: usize) -> bool {
    value
        .as_str()
        .is_some_and(|s| s.trim().encode_utf16().count() >= min && s.encode_utf16().count() <= max)
}
pub fn redeem(db: &mut Connection, origin: &str, body: &Value) -> Result<String> {
    if !text(&body["label"], 60, 1) || !text(&body["code"], 24, 24) {
        return Err(Error(400, "Enter the pairing code and a device name."));
    }
    let tx = db.transaction()?;
    let at = now();
    if tx.execute(
        "DELETE FROM invites WHERE digest=? AND origin=? AND expires>?",
        params![hash(body["code"].as_str().unwrap()), origin, at],
    )? == 0
    {
        return Err(Error(
            403,
            "Invalid, used or expired code. Request a new invitation.",
        ));
    }
    tx.execute("DELETE FROM devices WHERE expires<=?", [at])?;
    let secret = token()?;
    tx.execute(
        "INSERT INTO devices VALUES (?,?,?,?,?,?)",
        params![
            Uuid::new_v4().to_string(),
            hash(&secret),
            body["label"].as_str().unwrap().trim(),
            origin,
            at,
            at + 30 * DAY
        ],
    )?;
    tx.commit()?;
    Ok(secret)
}
pub fn session(db: &Connection, origin: &str, secret: &str) -> Result<String> {
    db.query_row(
        "SELECT id FROM devices WHERE digest=? AND origin=? AND expires>?",
        params![hash(secret), origin, now()],
        |row| row.get(0),
    )
    .optional()?
    .ok_or(PAIR)
}
pub fn devices(db: &Connection, device: &str) -> Result<Vec<Value>> {
    let mut stmt =
        db.prepare("SELECT id,label,created FROM devices WHERE expires>? ORDER BY created")?;
    let rows=stmt.query_map([now()],|r|{
        let id=r.get::<_, String>(0)?;
        Ok(json!({"id":id,"label":r.get::<_, String>(1)?,"created":r.get::<_,i64>(2)?,"current":id==device}))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn details(card: &Value, legacy: bool) -> Result<Value> {
    let title = &card["title"];
    let blank = json!("");
    let brief = card.get("brief").unwrap_or(&blank);
    let lead = card.get("lead").unwrap_or(&blank);
    let flow = &card["flow"];
    let mut workers = card.get("workers").unwrap_or(&blank).clone();
    if legacy && workers == "all" {
        workers = json!(NAMES)
    }
    let known = |v: &Value| v.as_str().is_some_and(|s| NAMES.contains(&s));
    if !text(title, 280, 1)
        || !text(brief, 6000, 0)
        || !(flow == "swarm" || flow == "arena")
        || !(lead == "" || lead == "auto" || known(lead))
        || !matches!(card["lane"].as_i64(), Some(0..=2))
        || workers != ""
            && !workers.as_array().is_some_and(|a| {
                (2..=5).contains(&a.len())
                    && a.iter()
                        .enumerate()
                        .all(|(i, w)| known(w) && !a[..i].contains(w))
            })
    {
        return Err(Error(
            400,
            "Check task text, workflow, lead and the selection of at least two different workers.",
        ));
    }
    Ok(
        json!({"title":title.as_str().unwrap().trim(),"brief":brief.as_str().unwrap().trim(),"lead":lead,"flow":flow,"workers":workers}),
    )
}

fn read(row: &Row<'_>, index: &str) -> rusqlite::Result<Value> {
    serde_json::from_str(&row.get::<_, String>(index)?).map_err(|_| rusqlite::Error::InvalidQuery)
}
fn summary(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut run = read(row, "progress")?;
    let fields = json!({"id":row.get::<_,String>("id")?, "state":row.get::<_,String>("state")?,
       "started":row.get::<_,i64>("started")?,"updated":row.get::<_,i64>("updated")?,
       "reviewExpires":row.get::<_,Option<i64>>("reviewExpires")?});
    run.as_object_mut()
        .ok_or(rusqlite::Error::InvalidQuery)?
        .extend(fields.as_object().unwrap().clone());
    Ok(run)
}
pub fn history(db: &Connection, id: &str) -> Result<Value> {
    if !valid_id(id) {
        return Err(Error(400, "Invalid card."));
    }
    let mut stmt=db.prepare("SELECT id,state,started,updated,reviewExpires,progress FROM runs WHERE card=? ORDER BY started DESC")?;
    let rows = stmt
        .query_map([id], summary)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"runs":rows}))
}
pub fn result(db: &Connection, id: &str) -> Result<Value> {
    db.query_row("SELECT * FROM runs WHERE id=?", [id], |row| {
        let mut value = read(row, "snapshot")?;
        value
            .as_object_mut()
            .ok_or(rusqlite::Error::InvalidQuery)?
            .extend(summary(row)?.as_object().unwrap().clone());
        value["result"] = json!(row.get::<_, Option<String>>("result")?);
        Ok(value)
    })
    .optional()?
    .ok_or(Error(404, "Run unavailable."))
}
pub fn cards(db: &Connection) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT c.id AS cardID,c.details,c.version,c.lane,c.updated AS changed,
        EXISTS (SELECT 1 FROM runs h WHERE h.card=c.id) AS hasRuns,
        r.id,r.state,r.started,r.updated,r.progress,r.reviewExpires FROM cards c
        LEFT JOIN runs r ON r.id=c.latest ORDER BY c.updated DESC",
    )?;
    let rows=stmt.query_map([],|row|{
        let mut card=read(row,"details")?;
        let run=if row.get::<_,Option<String>>("id")?.is_some(){summary(row)?}else{Value::Null};
        let fields=json!({"id":row.get::<_,String>("cardID")?,"version":row.get::<_,i64>("version")?,
            "lane":row.get::<_,i64>("lane")?,"updated":row.get::<_,i64>("changed")?,
            "hasRuns":row.get::<_,bool>("hasRuns")?,"run":run});
        card.as_object_mut().ok_or(rusqlite::Error::InvalidQuery)?.extend(fields.as_object().unwrap().clone());
        Ok(card)
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn available(db: &Connection, data: &Value) -> Result<Value> {
    let id = data["id"]
        .as_str()
        .filter(|s| valid_id(s))
        .ok_or(CONFLICT)?;
    let version = data["version"].as_i64().ok_or(CONFLICT)?;
    db.query_row("SELECT c.details FROM cards c LEFT JOIN runs r ON r.id=c.latest
        WHERE c.id=? AND c.version=? AND (r.state IS NULL OR r.state NOT IN ('queued','running','cancelling','review'))",
        params![id,version],|row|read(row,"details")).optional()?.ok_or(CONFLICT)
}

pub fn mutate(db: &mut Connection, path: &str, data: &Value) -> Result<Value> {
    let tx = db.transaction()?;
    let reply = if path == "/import" {
        let list = data["cards"]
            .as_array()
            .filter(|a| a.len() <= 500)
            .ok_or(Error(400, "Import up to 500 cards at once."))?;
        let mut count = 0;
        for c in list {
            let id = c["id"]
                .as_str()
                .filter(|s| valid_id(s))
                .ok_or(Error(400, "Invalid browser card."))?;
            count += tx.execute(
                "INSERT OR IGNORE INTO cards VALUES (?,?,?,1,?,NULL)",
                params![id, details(c, true)?.to_string(), c["lane"].as_i64(), now()],
            )?;
        }
        json!({"imported":count})
    } else if path == "/delete" {
        available(&tx, data)?;
        tx.execute("DELETE FROM cards WHERE id=?", [data["id"].as_str()])?;
        json!({"ok":true})
    } else {
        let value = details(data, false)?;
        if data.get("id").is_some() {
            let old = available(&tx, data)?;
            let changed = old != value;
            tx.execute("UPDATE cards SET details=?,lane=?,version=version+1,updated=?,latest=CASE WHEN ? THEN NULL ELSE latest END WHERE id=?",
                params![value.to_string(),data["lane"].as_i64(),now(),changed,data["id"].as_str()])?;
            json!({"id":data["id"]})
        } else {
            let id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO cards VALUES (?,?,?,1,?,NULL)",
                params![id, value.to_string(), data["lane"].as_i64(), now()],
            )?;
            json!({"id":id})
        }
    };
    tx.commit()?;
    Ok(reply)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    #[test]
    fn pairing_scopes_tokens_and_rejects_insecure_storage() {
        let dir = tempfile::tempdir().unwrap();
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let mut db = open(dir.path()).unwrap();
        let code = invite(&mut db, "origin").unwrap();
        let body = json!({"code":code["code"],"label":"phone"});
        assert_eq!(redeem(&mut db, "wrong", &body).unwrap_err().0, 403);
        let secret = redeem(&mut db, "origin", &body).unwrap();
        assert_ne!(secret, code["code"]);
        assert_eq!(redeem(&mut db, "origin", &body).unwrap_err().0, 403);
        assert_eq!(session(&db, "wrong", &secret).unwrap_err().0, 401);
        let id = session(&db, "origin", &secret).unwrap();
        assert!(devices(&db, &id).unwrap()[0]["current"] == true);
        db.execute("UPDATE devices SET expires=0", []).unwrap();
        assert_eq!(session(&db, "origin", &secret).unwrap_err().0, 401);
        drop(db);
        let file = dir.path().join("board.sqlite");
        assert_eq!(file.metadata().unwrap().mode() & 0o077, 0);
        fs::hard_link(&file, dir.path().join("alias")).unwrap();
        assert!(open(dir.path()).is_err());
    }
    #[test]
    fn card_updates_and_atomic_import() {
        let dir = tempfile::tempdir().unwrap();
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let mut db = open(dir.path()).unwrap();
        let mut initial =
            json!({"title":" To do ","lane":0,"flow":"arena","workers":["gpt","claude"]});
        let new = mutate(&mut db, "/cards", &initial).unwrap();
        let mut card = cards(&db).unwrap().pop().unwrap();
        assert_eq!(card["title"], "To do");
        assert_eq!(card["id"], new["id"]);
        card["lane"] = json!(1);
        mutate(&mut db, "/cards", &card).unwrap();
        assert_eq!(mutate(&mut db, "/delete", &card).unwrap_err().0, 409);
        initial["workers"] = json!("all");
        initial["id"] = json!(Uuid::new_v4().to_string());
        assert_eq!(
            mutate(&mut db, "/import", &json!({"cards":[initial,{}]}))
                .unwrap_err()
                .0,
            400
        );
        assert_eq!(cards(&db).unwrap().len(), 1);
        let result = mutate(&mut db, "/import", &json!({"cards":[initial,initial]})).unwrap();
        assert_eq!(result["imported"], 1);
    }
}
