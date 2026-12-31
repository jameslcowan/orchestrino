//! Exercise the browser contract over a real loopback socket. No external
//! services, executable fixtures or developer state are involved.
use super::*;
use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    os::unix::fs::PermissionsExt,
    sync::mpsc,
};

const REMOTE: &str = "https://test.example.ts.net:8443";
const PROXY:&str="X-Forwarded-Host: test.example.ts.net:8443\r\nX-Forwarded-Proto: https\r\nTailscale-User-Login: test@example.test\r\n";

#[derive(Clone)]
struct Browser {
    local: String,
    authority: String,
    origin: String,
    headers: String,
    cookie: String,
}
impl Browser {
    fn send(&self, request: &str, status: u16) -> (String, Vec<u8>) {
        let mut stream = TcpStream::connect(&self.local).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).unwrap();
        let start = buf.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let headers = String::from_utf8(buf[..start].into()).unwrap();
        assert!(
            headers.starts_with(&format!("HTTP/1.1 {status} ")),
            "Unexpected response: {}",
            String::from_utf8_lossy(&buf)
        );
        assert!(headers.contains("X-Orchestrino-Board: 1"));
        assert!(headers.contains("Cache-Control: no-store"));
        assert!(headers.contains("Content-Security-Policy:"));
        (headers, buf[start..].to_vec())
    }
    fn request(&self, path: &str, body: Option<Value>, status: u16) -> (String, Value) {
        let (method, payload) = if let Some(b) = body {
            let text = b.to_string();
            ("POST",format!("Origin: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{text}",self.origin,text.len()))
        } else {
            ("GET", "\r\n".to_owned())
        };
        let request=format!("{method} {path} HTTP/1.1\r\nHost: {}\r\nX-Orchestrino: board\r\nCookie: {}\r\n{}{payload}",self.authority,self.cookie,self.headers);
        let (header, bytes) = self.send(&request, status);
        (header, serde_json::from_slice(&bytes).unwrap())
    }
    fn pair(&mut self, code: &Value) {
        let body = json!({"label":"Test","code":code});
        let h = self.request("/pair", Some(body.clone()), 200).0;
        assert!(h.contains("HttpOnly; SameSite=Strict"));
        assert_eq!(h.contains("; Secure"), self.origin == REMOTE);
        self.cookie = h
            .split("Set-Cookie: ")
            .nth(1)
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        self.request("/pair", Some(body), 403);
    }
}

#[test]
fn local_and_mobile_pairing_and_live_cards() {
    let dir = tempfile::tempdir().unwrap();
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let mut db = store::open(dir.path()).unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    let local = addr.to_string();
    let alias = format!("localhost:{}", addr.port());
    let mut desktop = Browser {
        local: local.clone(),
        authority: alias.clone(),
        origin: format!("http://{alias}"),
        cookie: String::new(),
        headers: String::new(),
    };
    let mut legacy = Browser {
        authority: local.clone(),
        origin: format!("http://{local}"),
        ..desktop.clone()
    };
    let code = store::invite(&mut db, &desktop.origin).unwrap();
    let old = store::invite(&mut db, &legacy.origin).unwrap();
    let shared = State::new(db, false).unwrap();
    let host = Host {
        local: local.clone(),
        remote: Some(Remote {
            origin: REMOTE.into(),
            login: "test@example.test".into(),
        }),
        state: shared,
        archive: Mutex::new(Archive::new(dir.path().join("runs"))),
        snapshot: Mutex::new(Some((Instant::now(), json!({"subscriptions":[]})))),
    };
    let (stop, signal) = mpsc::channel::<()>();
    let handle = thread::spawn(move || {
        http::serve(&listener, host, || {
            !matches!(signal.try_recv(), Err(mpsc::TryRecvError::Empty))
        })
        .unwrap()
    });
    let (_, page) = desktop.send(&format!("GET / HTTP/1.1\r\nHost: {alias}\r\n\r\n"), 200);
    assert!(String::from_utf8(page).unwrap().contains("Orchestrino"));
    let (_, image) = desktop.send(
        &format!("GET /icon-192.png HTTP/1.1\r\nHost: {local}\r\n\r\n"),
        200,
    );
    assert_eq!(image, include_bytes!("../../../board/icon-192.png"));
    desktop.request("/state", None, 401);
    legacy.pair(&old["code"]);
    desktop.pair(&code["code"]);
    legacy.request("/state", None, 200);
    Browser {
        cookie: desktop.cookie.clone(),
        ..legacy.clone()
    }
    .request("/state", None, 401);
    Browser {
        origin: legacy.origin.clone(),
        ..desktop.clone()
    }
    .request("/invite", Some(json!({})), 403);
    for h in [
        "Forwarded: for=127.0.0.1\r\n",
        "X-Forwarded-Host: wrong\r\n",
        "Tailscale-User-Login: test@example.test\r\n",
        PROXY,
        "Sec-Fetch-Site: cross-site\r\n",
    ] {
        Browser {
            headers: h.to_owned(),
            ..desktop.clone()
        }
        .request("/state", None, 403);
    }
    for h in [
        "localhost",
        "LOCALHOST:4727",
        "localhost:1",
        "localhost.example",
        "127.0.0.2",
        "[::1]",
    ] {
        Browser {
            authority: h.to_owned(),
            ..desktop.clone()
        }
        .request("/state", None, 403);
    }
    let invitation = desktop.request("/invite", Some(json!({})), 200).1;
    assert!(invitation["qr"]
        .as_str()
        .unwrap()
        .starts_with("data:image/svg+xml;base64,"));
    let mut phone = Browser {
        authority: REMOTE.trim_start_matches("https://").to_owned(),
        origin: REMOTE.into(),
        headers: PROXY.into(),
        ..desktop.clone()
    };
    phone.request("/state", None, 401);
    phone.pair(&invitation["code"]);
    Browser {
        headers: PROXY.replace("test@", "other@"),
        ..phone.clone()
    }
    .request("/state", None, 403);
    phone.request("/invite", Some(json!({})), 404);
    let state = phone.request("/state", None, 200).1;
    assert_eq!(state["devices"], json!([]));
    assert_eq!(state["runner"], false);
    assert_eq!(state["host"], false);
    assert_eq!(state["remoteUrl"], Value::Null);
    let mut wait = phone.clone();
    wait.headers.push_str(&format!(
        "X-Orchestrino-Since: {}\r\n",
        state["revision"].as_str().unwrap()
    ));
    let live = thread::spawn(move || wait.request("/state", None, 200).1);
    thread::sleep(Duration::from_millis(80));
    desktop.request(
        "/cards",
        Some(json!({"title":"Test board","lane":0,"flow":"swarm"})),
        200,
    );
    let row = live.join().unwrap()["cards"][0].clone();
    assert_eq!(row["title"], "Test board");
    phone.request("/preview", Some(json!({})), 403);
    phone.request("/preview", Some(row), 403);
    phone.request(
        "/push",
        Some(json!({"subscription":{"endpoint":"https://localhost/x"}})),
        400,
    );
    phone.request("/push", None, 200);
    phone.request("/logout", Some(json!({})), 200);
    phone.request("/state", None, 401);
    let current = desktop.request("/state", None, 200).1;
    assert_eq!(current["remoteUrl"], REMOTE);
    let other = current["devices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["current"] == false)
        .unwrap();
    desktop.request("/revoke", Some(json!({"id":other["id"]})), 200);
    legacy.request("/state", None, 401);
    for header in [
        "Host: localhost",
        "Transfer-Encoding: chunked",
        "Content-Length: 12",
        "Upgrade: websocket",
    ] {
        desktop.send(
            &format!("GET / HTTP/1.1\r\nHost: {alias}\r\n{header}\r\n\r\n"),
            400,
        );
    }
    drop(stop);
    handle.join().unwrap();
}

#[test]
fn only_personal_magicdns_hosts_can_offer_remote_pairing() {
    let mut fixture = json!({"BackendState":"Running","Self":{"DNSName":"test.example.ts.net.","UserID":1},"User":{"1":{"LoginName":"test@example.test"}}});
    let remote = Remote::parse(&fixture).unwrap();
    assert_eq!(remote.origin, REMOTE);
    assert_eq!(remote.login, "test@example.test");
    fixture["Self"]["Tags"] = json!(["tag:server"]);
    assert!(Remote::parse(&fixture).is_none());
    fixture["Self"]["Tags"] = json!([]);
    fixture["Self"]["DNSName"] = json!("unexpected.test");
    assert!(Remote::parse(&fixture).is_none())
}
