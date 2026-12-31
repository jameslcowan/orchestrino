//! A stable command is easier to remember than a private hostname.
//! Only the address is opened. Never put a pairing code into browser history.
use crate::{board, program, Outcome};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpStream},
    process::{Command, Stdio},
    time::Duration,
};
fn link(args: &[String]) -> Outcome<String> {
    let mut remote = false;
    let mut usage = false;
    for arg in args {
        match arg.as_str() {
            "--remote" if !remote => remote = true,
            "--usage" if !usage => usage = true,
            _ => {
                return Err(
                    "Use orchestrino open or url with optional --remote and --usage.".into(),
                )
            }
        }
    }
    Ok(format!(
        "{}/{}",
        board::url(remote)?,
        if usage { "#usage" } else { "" }
    ))
}
fn ready(addr: SocketAddr) -> bool {
    let timeout = Duration::from_millis(500);
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else {
        return false;
    };
    if stream.set_read_timeout(Some(timeout)).is_err()
        || stream.set_write_timeout(Some(timeout)).is_err()
    {
        return false;
    }
    if write!(
        stream,
        "GET / HTTP/1.1\r\nHost: localhost:{}\r\nConnection: close\r\n\r\n",
        addr.port()
    )
    .is_err()
    {
        return false;
    }
    let mut lines = BufReader::new(stream.take(4096))
        .lines()
        .map_while(Result::ok);
    lines.next().is_some_and(|l| l.starts_with("HTTP/1.1 200 "))
        && lines
            .take_while(|l| !l.is_empty())
            .any(|l| l.eq_ignore_ascii_case("X-Orchestrino-Board: 1"))
}
pub fn command(open: bool, args: &[String]) -> Outcome<String> {
    let url = link(args)?;
    if !open {
        return Ok(url);
    }
    if !ready(([127, 0, 0, 1], 4727).into()) {
        return Err("Start the board with orchestrino board, then run orchestrino open in another terminal.".into());
    }
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    if program(opener).is_ok_and(|bin| {
        Command::new(bin)
            .arg(&url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }) {
        Ok(url)
    } else {
        Ok(format!("Open this address in your browser\n{url}"))
    }
}
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{net::TcpListener, thread};
    #[test]
    fn only_known_links_are_allowed() {
        assert_eq!(link(&[]).unwrap(), "http://localhost:4727/");
        assert_eq!(
            link(&["--usage".into()]).unwrap(),
            "http://localhost:4727/#usage"
        );
        assert!(link(&["https://other.test".into()]).is_err());
    }
    #[test]
    fn check_marker_in_response_headers_only() {
        for (text, ok) in [
            ("200 OK\r\nX-Orchestrino-Board: 1\r\n\r\n", true),
            ("403 Forbidden\r\nX-Orchestrino-Board: 1\r\n\r\n", false),
            ("200 OK\r\n\r\nX-Orchestrino-Board: 1\r\n", false),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let worker = thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                // A single TCP read can stop midway through ready()'s request.
                for line in BufReader::new(&stream).lines() {
                    if line.unwrap().is_empty() {
                        break;
                    }
                }
                write!(stream, "HTTP/1.1 {text}").unwrap()
            });
            assert_eq!(ready(addr), ok);
            worker.join().unwrap();
        }
    }
}
