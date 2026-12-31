use super::{
    alerts,
    http::{self, Headers, Reply, BAD_REQUEST},
    jobs::{lock, Shared, State},
    reports::Archive,
    store::{self, Error, Result, UNAVAILABLE},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use qrcode::{render::svg, QrCode};
use serde_json::{json, Value};
use std::{
    io::{self, IsTerminal},
    net::TcpListener,
    process::Command,
    sync::{atomic::AtomicBool, Mutex},
    thread,
    time::{Duration, Instant},
};

const LOCAL: &str = "127.0.0.1:4727";
const PRIVATE: Error = Error(403, "Private board access only.");
const TTL: Duration = Duration::from_secs(15);
struct Remote {
    origin: String,
    login: String,
}
impl Remote {
    fn parse(status: &Value) -> Option<Self> {
        let me = &status["Self"];
        let dns = me["DNSName"]
            .as_str()?
            .trim_end_matches('.')
            .to_ascii_lowercase();
        let user = &me["UserID"];
        let id = user
            .as_str()
            .map(str::to_owned)
            .or_else(|| user.as_u64().map(|n| n.to_string()))?;
        let login = status["User"][&id]["LoginName"].as_str()?;
        let tagged = !matches!(&me["Tags"], Value::Null)
            && !me["Tags"].as_array().is_some_and(Vec::is_empty);
        if status["BackendState"] != "Running"
            || tagged
            || login.is_empty()
            || !dns.ends_with(".ts.net")
            || !dns.split('.').all(|part| {
                !part.is_empty() && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
        {
            return None;
        }
        Some(Self {
            origin: format!("https://{dns}:8443"),
            login: login.to_owned(),
        })
    }
    fn discover() -> std::result::Result<Self, String> {
        crate::process::run(
            Command::new("tailscale").args(["status", "--json"]),
            &[],
            Instant::now() + Duration::from_secs(5),
            &AtomicBool::new(false),
        )
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .and_then(|v| Self::parse(&v))
        .ok_or_else(|| {
            "Start Tailscale with a personal login and MagicDNS before using --tailscale.".into()
        })
    }
}
pub struct Host {
    local: String,
    remote: Option<Remote>,
    state: Shared,
    archive: Mutex<Archive>,
    snapshot: Mutex<Option<(Instant, Value)>>,
}
struct Peer<'a> {
    local: bool,
    origin: String,
    key: &'static str,
    secret: &'a str,
}
impl Peer<'_> {
    fn session(&self, state: &State) -> Result<String> {
        store::session(&state.db, &self.origin, self.secret)
    }
}

impl Host {
    fn access<'a>(&self, h: &Headers<'a>, post: bool) -> Result<Peer<'a>> {
        let host = *h.get("host").ok_or(PRIVATE)?;
        let loopback = host == self.local
            || host
                .strip_prefix("localhost:")
                .is_some_and(|port| self.local.strip_prefix("127.0.0.1:") == Some(port));
        let local = loopback
            && !h.keys().any(|k| {
                k == "forwarded" || k.starts_with("x-forwarded-") || k.starts_with("tailscale-")
            });
        let (origin, key) = if local {
            (format!("http://{host}"), "orch_local")
        } else {
            let remote = self.remote.as_ref().ok_or(PRIVATE)?;
            let expected = remote.origin.strip_prefix("https://").ok_or(PRIVATE)?;
            if host != expected && host != self.local
                || h.get("x-forwarded-host") != Some(&expected)
                || h.get("x-forwarded-proto") != Some(&"https")
                || h.get("tailscale-user-login") != Some(&remote.login.as_str())
            {
                return Err(PRIVATE);
            }
            (remote.origin.clone(), "__Host-orchestrino")
        };
        if (post || h.contains_key("origin")) && h.get("origin") != Some(&origin.as_str()) {
            return Err(Error(403, "Invalid origin."));
        }
        let secret = h
            .get("cookie")
            .and_then(|s| {
                s.split(';').find_map(|part| {
                    let (name, value) = part.trim().split_once('=')?;
                    (name == key).then_some(value)
                })
            })
            .unwrap_or_default();
        Ok(Peer {
            local,
            origin,
            key,
            secret,
        })
    }

    pub fn request(&self, h: &Headers, path: &str, body: Option<&[u8]>) -> Result<Reply> {
        let peer = self.access(h, body.is_some())?;
        if body.is_none() {
            if let Some(asset) = http::asset(path) {
                return Ok(asset);
            }
        }
        if h.get("x-orchestrino") != Some(&"board")
            || h.get("sec-fetch-site").is_some_and(|s| *s != "same-origin")
        {
            return Err(Error(403, "Open the board in a same-origin browser tab."));
        }
        if let Some(bytes) = body {
            if !h
                .get("content-type")
                .and_then(|v| v.split(';').next())
                .is_some_and(|mime| mime.eq_ignore_ascii_case("application/json"))
            {
                return Err(Error(415, "JSON required."));
            }
            let body: Value = serde_json::from_slice(bytes).map_err(|_| BAD_REQUEST)?;
            if !body.is_object() {
                return Err(BAD_REQUEST);
            }
            self.post(&peer, path, &body)
        } else {
            self.get(&peer, path, h.get("x-orchestrino-since").copied())
                .map(Reply::json)
        }
    }
    fn post(&self, p: &Peer, path: &str, body: &Value) -> Result<Reply> {
        let mut state = lock(&self.state)?;
        let ok = || Reply::json(json!({"ok":true}));
        if path == "/pair" {
            let secret = store::redeem(&mut state.db, &p.origin, body)?;
            return Ok(ok().session(p.local, p.key, &secret));
        }
        let device = p.session(&state)?;
        let db = &mut state.db;
        let data = match path {
            "/invite" if p.local && self.remote.is_some() => {
                let mut data = store::invite(db, &self.remote.as_ref().unwrap().origin)?;
                let qr = QrCode::new(data["url"].as_str().ok_or(UNAVAILABLE)?.as_bytes())
                    .map_err(|_| UNAVAILABLE)?;
                let svg = qr.render::<svg::Color>().module_dimensions(6, 6).build();
                data["qr"] = json!(format!(
                    "data:image/svg+xml;base64,{}",
                    STANDARD.encode(svg)
                ));
                data
            }
            "/logout" => {
                db.execute("DELETE FROM devices WHERE id=?", [device])?;
                return Ok(ok().session(p.local, p.key, ""));
            }
            "/revoke" if p.local && body["id"].is_string() => {
                db.execute("DELETE FROM devices WHERE id=?", [body["id"].as_str()])?;
                return Ok(ok());
            }
            "/push" => alerts::subscribe(db, &device, body.get("subscription"))?,
            "/cards" | "/delete" | "/import" => store::mutate(db, path, body)?,
            "/preview" | "/launch" | "/cancel" | "/review" => {
                state.control(&self.state, path, body, &device)?
            }
            _ => return Err(Error(404, "Unavailable.")),
        };
        Ok(Reply::json(data))
    }
    fn get(&self, p: &Peer, path: &str, since: Option<&str>) -> Result<Value> {
        let state = lock(&self.state)?;
        let device = p.session(&state)?;
        let db = &state.db;
        if path == "/push" {
            return alerts::status(db, &device);
        }
        if let Some(id) = path.strip_prefix("/runs/") {
            return store::result(db, id);
        }
        if let Some(id) = path.strip_prefix("/history?card=") {
            return store::history(db, id);
        }
        drop(state);
        if path == "/state" {
            return self.board(p, since);
        }
        let result = if let Some(id) = path.strip_prefix("/native/") {
            self.archive
                .lock()
                .map_err(|_| UNAVAILABLE)?
                .report(id)
                .ok_or(Error(404, "Saved report unavailable."))?
        } else if path == "/overview" {
            // Fold concurrent refreshes into a single host-side usage check.
            let mut snapshot = self.snapshot.lock().map_err(|_| UNAVAILABLE)?;
            if snapshot.as_ref().is_none_or(|(at, _)| at.elapsed() > TTL) {
                let stats = crate::usage::overview();
                *snapshot = Some((Instant::now(), stats))
            }
            snapshot.as_ref().unwrap().1.clone()
        } else {
            return Err(Error(404, "Unavailable."));
        };
        p.session(&*lock(&self.state)?)?;
        Ok(result)
    }
    fn board(&self, p: &Peer, since: Option<&str>) -> Result<Value> {
        let until = Instant::now() + TTL;
        loop {
            // Never block an edit or job update during the client's long poll.
            let mut state = lock(&self.state)?;
            let mut archive = self.archive.lock().map_err(|_| UNAVAILABLE)?;
            let revision = format!(
                "{}.{}",
                state.db.total_changes(),
                archive.stamp().unwrap_or_default()
            );
            if since != Some(&revision) || Instant::now() >= until {
                let native = archive.summaries();
                state.expire()?;
                let device = p.session(&state)?;
                let devices = if p.local {
                    store::devices(&state.db, &device)?
                } else {
                    vec![]
                };
                let remote = self.remote.as_ref().filter(|_| p.local).map(|r| &r.origin);
                let cards = store::cards(&state.db)?;
                return Ok(
                    json!({"revision":revision,"host":p.local,"devices":devices,"remoteUrl":remote,
                    "runner":state.enabled,"cards":cards,"native":native}),
                );
            }
            drop(archive);
            drop(state);
            thread::sleep(Duration::from_millis(350))
        }
    }
    pub fn stop(&self) {
        for _ in 0..100 {
            if let Ok(mut state) = lock(&self.state) {
                state.enabled = false;
                if !state.stop() {
                    return;
                }
            }
            thread::sleep(Duration::from_millis(50))
        }
    }
}

pub fn url(remote: bool) -> std::result::Result<String, String> {
    if remote {
        return Ok(Remote::discover()?.origin);
    }
    Ok("http://localhost:4727".into())
}

pub fn run(args: &[String]) -> std::result::Result<(), String> {
    if args == ["remote"] {
        println!("Private board address {}\nStart with orchestrino board --tailscale. Add --runner to allow launches.\n\
            After checking port 8443 is unused in tailscale serve status, run\n\
            tailscale serve --bg --https=8443 http://{LOCAL}\n\
            Pair the host first, then open Devices and choose Pair a device.",url(true)?);
        return Ok(());
    }
    let origin = url(false)?;
    let open = || store::open(&crate::journal::folder("board")?).map_err(|e| e.1.to_owned());
    let invite =
        |db: &mut rusqlite::Connection| store::invite(db, &origin).map_err(|e| e.1.to_owned());
    if args == ["pair"] {
        let data = invite(&mut open()?)?;
        println!(
            "One use on this computer, valid for 10 minutes. Keep private.\n{}\n{}",
            data["url"].as_str().unwrap(),
            data["code"].as_str().unwrap()
        );
        return Ok(());
    }
    if args
        .iter()
        .any(|a| !matches!(a.as_str(), "--runner" | "--tailscale"))
    {
        return Err("Use board [--runner] [--tailscale], board pair or board remote.".into());
    }
    let remote = args
        .iter()
        .any(|a| a == "--tailscale")
        .then(Remote::discover)
        .transpose()?;
    // Acquire the port before recovery. A duplicate host can't interrupt a job.
    let listener =
        TcpListener::bind(LOCAL).map_err(|e| format!("Cannot bind the board on {LOCAL}: {e}"))?;
    let mut db = open()?;
    let archive = Archive::new(crate::journal::folder("runs")?);
    println!("Orchestrino board · {origin} · pair with orchestrino board pair");
    if io::stdout().is_terminal() {
        println!("{}", invite(&mut db)?["url"].as_str().unwrap())
    }
    let state = State::new(db, args.iter().any(|a| a == "--runner")).map_err(|e| e.1.to_owned())?;
    let host = Host {
        local: LOCAL.into(),
        remote,
        state,
        archive: Mutex::new(archive),
        snapshot: Mutex::new(None),
    };
    http::serve(&listener, host, crate::process::stopped).map_err(|e| e.to_string())
}
#[cfg(test)]
#[path = "tests.rs"]
mod tests;
