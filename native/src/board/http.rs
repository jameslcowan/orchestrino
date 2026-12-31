//! Exactly one bounded request per connection, no proxy to another runtime.
use super::{
    host::Host,
    store::{Error, Result},
};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    collections::BTreeMap,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

pub type Headers<'a> = BTreeMap<String, &'a str>;
pub const BAD_REQUEST: Error = Error(400, "Invalid request.");
const TIMEOUT: Duration = Duration::from_secs(15);

pub struct Reply {
    mime: &'static str,
    bytes: Cow<'static, [u8]>,
    cookie: String,
}
impl Reply {
    pub fn json(data: Value) -> Self {
        Self {
            mime: "application/json",
            bytes: Cow::Owned(data.to_string().into_bytes()),
            cookie: String::new(),
        }
    }
    pub fn session(mut self, local: bool, key: &str, secret: &str) -> Self {
        let ttl = if secret.is_empty() { 0 } else { 2_592_000 };
        let secure = if local { "" } else { "; Secure" };
        self.cookie=format!("Set-Cookie: {key}={secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age={ttl}{secure}\r\n");
        self
    }
    fn write(self, client: &mut TcpStream, code: u16) -> io::Result<()> {
        let reason = if code == 200 { "OK" } else { "Rejected" };
        client.set_write_timeout(Some(TIMEOUT))?;
        write!(client,"HTTP/1.1 {code} {reason}\r\nConnection: close\r\n\
            X-Orchestrino-Board: 1\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
            X-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\n\
            Content-Security-Policy: default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'\r\n\
            Content-Type: {}\r\nContent-Length: {}\r\n{}\r\n",self.mime,self.bytes.len(),self.cookie)?;
        client.write_all(&self.bytes)
    }
}

pub fn asset(path: &str) -> Option<Reply> {
    macro_rules! assets {
        ($dir:literal, $mime:literal, $($file:literal),+)=>{$(
            if path==concat!("/",$file){
                return Some(Reply{mime:$mime,bytes:Cow::Borrowed(include_bytes!(concat!("../../../",$dir,"/",$file))),cookie:String::new()})
            }
        )+}
    }
    if path == "/" {
        return Some(Reply {
            mime: "text/html",
            bytes: Cow::Borrowed(include_bytes!("../../../board/index.html")),
            cookie: String::new(),
        });
    }
    assets!("board", "text/css", "board.css");
    assets!(
        "board",
        "text/javascript",
        "theme.js",
        "board.js",
        "lanes.js",
        "notify.js",
        "sw.js"
    );
    assets!("board", "application/manifest+json", "manifest.webmanifest");
    assets!(
        "board",
        "image/png",
        "icon-192.png",
        "icon-512.png",
        "apple-touch-icon.png"
    );
    assets!("docs/assets", "text/css", "type.css");
    assets!(
        "docs/assets",
        "font/woff2",
        "inter.woff2",
        "newsreader.woff2"
    );
    assets!(
        "docs/assets",
        "image/svg+xml",
        "mark.svg",
        "claude.svg",
        "gemini.svg",
        "githubcopilot.svg",
        "grok.svg",
        "openai.svg"
    );
    None
}

fn exchange(client: &mut TcpStream, host: &Host) -> Result<Reply> {
    // macOS inherits the listener's nonblocking mode. Wait for split requests up to the timeout.
    client.set_nonblocking(false)?;
    let end = Instant::now() + TIMEOUT;
    let mut read = |buf: &mut [u8]| -> Result<usize> {
        let remaining = end
            .checked_duration_since(Instant::now())
            .ok_or(BAD_REQUEST)?;
        client.set_read_timeout(Some(remaining))?;
        match client.read(buf) {
            Ok(n) if n > 0 => Ok(n),
            _ => Err(BAD_REQUEST),
        }
    };
    let mut buf = [0u8; 16_384];
    let mut used = 0usize;
    loop {
        let from = used.saturating_sub(3);
        used += read(&mut buf[used..])?;
        if buf[from..used].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let mut parsed = [httparse::EMPTY_HEADER; 96];
    let mut req = httparse::Request::new(&mut parsed);
    let httparse::Status::Complete(start) = req.parse(&buf[..used]).map_err(|_| BAD_REQUEST)?
    else {
        return Err(BAD_REQUEST);
    };
    let post = match req.method {
        Some("GET") => false,
        Some("POST") => true,
        _ => return Err(Error(405, "GET or POST required.")),
    };
    let path = req.path.filter(|p| p.starts_with('/')).ok_or(BAD_REQUEST)?;
    let mut h = Headers::new();
    for entry in req.headers.iter() {
        let key = entry.name.to_ascii_lowercase();
        let value = std::str::from_utf8(entry.value).map_err(|_| BAD_REQUEST)?;
        if h.insert(key, value).is_some() {
            return Err(BAD_REQUEST);
        }
    }
    if h.contains_key("transfer-encoding") || h.contains_key("expect") || h.contains_key("upgrade")
    {
        return Err(BAD_REQUEST);
    }
    let len = h.remove("content-length").unwrap_or("0");
    if !len.bytes().all(|b| b.is_ascii_digit()) {
        return Err(BAD_REQUEST);
    }
    let len = len.parse::<usize>().map_err(|_| BAD_REQUEST)?;
    if len > 512_000 {
        return Err(Error(413, "Request is too large."));
    }
    if used - start > len || (!post && len != 0) {
        return Err(BAD_REQUEST);
    }
    let mut body = vec![0; len];
    let mut done = used - start;
    body[..done].copy_from_slice(&buf[start..used]);
    while done < len {
        done += read(&mut body[done..])?
    }
    host.request(&h, path, post.then_some(&body))
}

pub fn serve(listener: &TcpListener, host: Host, stopped: impl Fn() -> bool) -> io::Result<()> {
    listener.set_nonblocking(true)?;
    let host = Arc::new(host);
    while !stopped() {
        let mut client = match listener.accept() {
            Ok((s, _)) => s,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(20));
                continue;
            }
            Err(e) => return Err(e),
        };
        if Arc::strong_count(&host) > 32 {
            continue;
        }
        let host = Arc::clone(&host);
        thread::Builder::new().spawn(move || {
            let (status, response) = match exchange(&mut client, &host) {
                Ok(reply) => (200, reply),
                Err(Error(code, message)) => (code, Reply::json(json!({"error":message}))),
            };
            let _ = response.write(&mut client, status);
        })?;
    }
    host.stop();
    Ok(())
}
