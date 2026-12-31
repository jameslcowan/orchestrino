use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs::Permissions,
    io::{self, BufRead, BufReader, IsTerminal, Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::{fs::PermissionsExt, net::UnixStream},
    path::PathBuf,
    process::{Command, Stdio},
    sync::Arc,
    thread,
    time::Duration,
};

struct Route {
    socket: PathBuf,
    local: String,
    remote: Option<String>,
}

type Headers<'a> = BTreeMap<String, &'a str>;

impl Route {
    fn accept(&self, h: &Headers, post: bool) -> bool {
        let Some(host) = h.get("host") else {
            return false;
        };
        let forwarded = h.keys().any(|k| {
            k == "forwarded" || k.starts_with("x-forwarded-") || k.starts_with("tailscale-")
        });
        let origin = if forwarded {
            let Some(origin) = self.remote.as_deref() else {
                return false;
            };
            let expected = origin.strip_prefix("https://").unwrap_or("");
            if *host != expected && *host != self.local
                || h.get("x-forwarded-host") != Some(&expected)
                || h.get("x-forwarded-proto") != Some(&"https")
                || !h.contains_key("tailscale-user-login")
            {
                return false;
            }
            // The adapter verifies the login against Tailscale before reading cookies.
            origin.to_owned()
        } else {
            if *host != self.local {
                return false;
            }
            format!("http://{host}")
        };
        h.get("origin").map_or(!post, |v| *v == origin)
    }
}

// One bounded browser request per connection. Reconstruct the request instead
// of tunneling a byte stream across the private socket. Browsers send JSON
// with known lengths. Never pass ambiguous lengths, upgrade or pipeline data.
fn exchange(client: &mut TcpStream, route: &Route) -> Result<(), u16> {
    let io_error = |_: io::Error| 503u16;
    // macOS inherits the listener's nonblocking mode. Wait for split requests up to the timeout.
    client.set_nonblocking(false).map_err(io_error)?;
    client
        .set_read_timeout(Some(Duration::from_secs(15)))
        .map_err(io_error)?;
    client
        .set_write_timeout(Some(Duration::from_secs(15)))
        .map_err(io_error)?;
    let mut buf = [0u8; 16384];
    let mut used = 0;
    loop {
        let n = client.read(&mut buf[used..]).map_err(|_| 400u16)?;
        if n == 0 {
            return Err(400);
        }
        let from = used.saturating_sub(3);
        used += n;
        if buf[from..used].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let mut parsed = [httparse::EMPTY_HEADER; 96];
    let mut req = httparse::Request::new(&mut parsed);
    let httparse::Status::Complete(start) = req.parse(&buf[..used]).map_err(|_| 400u16)? else {
        return Err(400);
    };
    let method = req.method.ok_or(400u16)?;
    if !matches!(method, "GET" | "POST") {
        return Err(405);
    }
    let path = req.path.filter(|p| p.starts_with('/')).ok_or(400u16)?;
    let mut h = Headers::new();
    for entry in req.headers.iter() {
        let key = entry.name.to_ascii_lowercase();
        let value = std::str::from_utf8(entry.value).map_err(|_| 400u16)?;
        if h.insert(key, value).is_some() {
            return Err(400);
        }
    }
    if !route.accept(&h, method == "POST") {
        return Err(403);
    }
    if h.contains_key("transfer-encoding") || h.contains_key("expect") {
        return Err(400);
    }
    let len = h.remove("content-length").unwrap_or("0");
    if !len.bytes().all(|b| b.is_ascii_digit()) {
        return Err(400);
    }
    let len = len.parse::<usize>().map_err(|_| 400u16)?;
    if len > 512_000 {
        return Err(413);
    }
    if used - start > len || (method == "GET" && len != 0) {
        return Err(400);
    }
    let mut body = vec![0; len];
    body[..used - start].copy_from_slice(&buf[start..used]);
    client
        .read_exact(&mut body[used - start..])
        .map_err(|_| 400u16)?;

    let mut server = UnixStream::connect(&route.socket).map_err(io_error)?;
    server
        .set_read_timeout(Some(Duration::from_secs(35)))
        .map_err(io_error)?;
    server
        .set_write_timeout(Some(Duration::from_secs(15)))
        .map_err(io_error)?;
    let mut head =
        format!("{method} {path} HTTP/1.1\r\nConnection: close\r\nContent-Length: {len}\r\n");
    for (key, value) in h {
        if matches!(
            key.as_str(),
            "connection" | "upgrade" | "keep-alive" | "te" | "trailer"
        ) {
            continue;
        }
        head.push_str(&format!("{key}: {value}\r\n"));
    }
    head.push_str("\r\n");
    server.write_all(head.as_bytes()).map_err(io_error)?;
    server.write_all(&body).map_err(io_error)?;
    // Preserve binary assets, Set-Cookie, CSP and long-poll responses verbatim.
    let _ = io::copy(&mut server, client);
    Ok(())
}

fn serve(
    listener: &TcpListener,
    route: Route,
    backend: &mut std::process::Child,
    stopped: impl Fn() -> bool,
) -> io::Result<()> {
    listener.set_nonblocking(true)?;
    let route = Arc::new(route);
    while !stopped() {
        if backend.try_wait()?.is_some() {
            return Err(io::Error::other("Board backend stopped"));
        }
        let mut client = match listener.accept() {
            Ok((s, _)) => s,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(20));
                continue;
            }
            Err(e) => return Err(e),
        };
        if Arc::strong_count(&route) > 32 {
            continue;
        }
        let route = Arc::clone(&route);
        thread::Builder::new().spawn(move || {
            if let Err(code) = exchange(&mut client, &route) {
                let _ = write!(
                    client,
                    "HTTP/1.1 {code} Rejected\r\nConnection: close\r\n\
                    Cache-Control: no-store\r\nContent-Type: application/json\r\n\r\n\
                    {{\"error\":\"Board request refused.\"}}"
                );
            }
        })?;
    }
    Ok(())
}

pub fn run(args: &[String]) -> Result<(), String> {
    let root = crate::root()?;
    let mut node = Command::new(crate::node()?);
    node.current_dir(&root);
    if args.len() == 1 && matches!(args[0].as_str(), "pair" | "remote") {
        if node
            .arg("board/server.mjs")
            .args(args)
            .status()
            .map_err(|e| e.to_string())?
            .success()
        {
            return Ok(());
        }
        return Err("Check the board host and try again.".into());
    }
    if args
        .iter()
        .any(|a| !matches!(a.as_str(), "--runner" | "--tailscale"))
    {
        return Err("Use board [--runner] [--tailscale], board pair or board remote.".into());
    }
    // Bind before starting recovery. A second invocation must never touch live jobs.
    let listener = TcpListener::bind(("127.0.0.1", 4727))
        .map_err(|e| format!("Cannot bind the board on 127.0.0.1:4727: {e}"))?;
    start(
        node,
        args,
        listener,
        io::stdout().is_terminal(),
        crate::process::stopped,
    )
    .map_err(|e| e.to_string())
}

fn start(
    mut node: Command,
    args: &[String],
    listener: TcpListener,
    invite: bool,
    stopped: impl Fn() -> bool,
) -> io::Result<()> {
    let local = listener.local_addr()?;
    let folder = tempfile::Builder::new()
        .prefix("orch-")
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in("/tmp")?;
    let socket = folder.path().join("board.sock");
    node.arg("native/board-adapter.mjs")
        .arg(&socket)
        .arg(local.port().to_string())
        .args(args);
    if invite {
        node.arg("--invite");
    }
    let mut child = node.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    let result = (|| {
        let mut greeting = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .take(4096)
            .read_line(&mut greeting)?;
        let info: Value = serde_json::from_str(&greeting)
            .map_err(|_| io::Error::other("Cannot start board backend."))?;
        let remote = info["origin"].as_str().map(str::to_owned);
        println!("Orchestrino board · http://{local} · pair with orchestrino board pair");
        if let Some(url) = info["url"].as_str() {
            println!("{url}");
        }
        serve(
            &listener,
            Route {
                socket,
                local: local.to_string(),
                remote,
            },
            &mut child,
            stopped,
        )
    })();
    // Closing the control pipe also stops the adapter if this process is killed.
    drop(child.stdin.take());
    for _ in 0..40 {
        if child.try_wait()?.is_some() {
            return result;
        }
        thread::sleep(Duration::from_millis(25));
    }
    let _ = child.kill();
    child.wait()?;
    result
}

#[cfg(test)]
#[test]
fn private_board_parity() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let home = tempfile::tempdir().unwrap();
    let fake = home.path().join("tailscale");
    std::fs::write(&fake, r#"#!/bin/sh
echo '{"BackendState":"Running","Self":{"DNSName":"test.example.ts.net.","UserID":1},"User":{"1":{"LoginName":"test@example.test"}}}'
"#).unwrap();
    std::fs::set_permissions(fake, Permissions::from_mode(0o700)).unwrap();
    let node = || {
        let mut cmd = Command::new(crate::node().unwrap());
        cmd.current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
            .env_clear()
            .env("HOME", home.path())
            .env("PATH", home.path());
        cmd
    };
    let backend = node();
    let (stop, signal) = std::sync::mpsc::channel::<()>();
    let handle = thread::spawn(move || {
        start(backend, &["--tailscale".into()], listener, false, || {
            !matches!(signal.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty))
        })
    });
    let status = node()
        .args(["native/src/board/check.mjs", &origin])
        .status()
        .unwrap();
    drop(stop);
    handle.join().unwrap().unwrap();
    assert!(status.success());
}
