//! Each adapter runs in a private process group or a kill-on-close Windows job.
//! Never include a command, its stderr or task input in a failure message.
use std::{
    io::{Read, Write},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

static STOP: AtomicBool = AtomicBool::new(false);
const LIMIT: usize = 8 << 20;
const POLL: Duration = Duration::from_millis(20);
pub const TIMED_OUT: &str = "Timed out.";

pub fn stopped() -> bool {
    STOP.load(Ordering::Relaxed)
}

#[cfg(unix)]
pub fn install_signals() {
    extern "C" fn stop(_: libc::c_int) {
        STOP.store(true, Ordering::Relaxed);
    }
    for sig in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
        // Only the async-signal-safe atomic store runs inside the handler.
        unsafe {
            libc::signal(sig, stop as *const () as libc::sighandler_t);
        }
    }
}

#[cfg(windows)]
pub fn install_signals() {
    unsafe extern "system" fn stop(_: u32) -> i32 {
        STOP.store(true, Ordering::Relaxed);
        1
    }
    unsafe {
        windows_sys::Win32::System::Console::SetConsoleCtrlHandler(Some(stop), 1);
    }
}

struct Tree {
    child: Child,
    result: Option<bool>,
    #[cfg(windows)]
    job: Option<std::os::windows::io::OwnedHandle>,
}

impl Tree {
    // A grandchild can keep our pipes open after the adapter exits. Close
    // the tree, then let the reader deliver the remaining buffered output.
    fn poll_exit(&mut self) -> Result<(), String> {
        if self.result.is_some() {
            return Ok(());
        }
        #[cfg(unix)]
        // Inspect without reaping so the PID cannot be reused before killpg.
        unsafe {
            let mut info = std::mem::zeroed::<libc::siginfo_t>();
            let flags = libc::WNOHANG | libc::WEXITED | libc::WNOWAIT;
            if libc::waitid(libc::P_PID, self.child.id(), &mut info, flags) != 0 {
                return Err("Cannot inspect adapter.".into());
            }
            if info.si_signo == 0 {
                return Ok(());
            }
        }
        #[cfg(windows)]
        if self
            .child
            .try_wait()
            .map_err(|_| "Cannot inspect adapter.")?
            .is_none()
        {
            return Ok(());
        }
        self.close();
        Ok(())
    }

    fn close(&mut self) {
        #[cfg(unix)]
        // The child starts its own group. Never signal our caller's group.
        unsafe {
            libc::kill(-(self.child.id() as i32), libc::SIGKILL);
        }
        #[cfg(windows)]
        drop(self.job.take());
        let _ = self.child.kill();
        self.result = Some(self.child.wait().is_ok_and(|status| status.success()));
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        if self.result.is_none() {
            self.close();
        }
    }
}

#[cfg(windows)]
fn attach(child: &Child) -> Option<std::os::windows::io::OwnedHandle> {
    use std::{
        mem::size_of_val,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr::null,
    };
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::{
            Diagnostics::ToolHelp::*,
            JobObjects::*,
            Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME},
        },
    };

    // Spawn suspended so no grandchild can escape before job assignment.
    // Every successful Win32 handle creation gets one owner, even on error.
    unsafe {
        let handle = CreateJobObjectW(null(), null());
        if handle.is_null() {
            return None;
        }
        let job = OwnedHandle::from_raw_handle(handle);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0
        {
            return None;
        }
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let _snapshot = OwnedHandle::from_raw_handle(snapshot);
        let mut entry = THREADENTRY32::default();
        entry.dwSize = size_of_val(&entry) as u32;
        let mut valid = Thread32First(snapshot, &mut entry);
        while valid != 0 {
            if entry.th32OwnerProcessID == child.id() {
                let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                if thread.is_null() {
                    return None;
                }
                let _thread = OwnedHandle::from_raw_handle(thread);
                return (ResumeThread(thread) == 1).then_some(job);
            }
            valid = Thread32Next(snapshot, &mut entry);
        }
        None
    }
}

fn check(deadline: Instant, cancelled: &AtomicBool) -> Result<(), String> {
    if cancelled.load(Ordering::Relaxed) || stopped() {
        Err("Cancelled.".into())
    } else if Instant::now() >= deadline {
        Err(TIMED_OUT.into())
    } else {
        Ok(())
    }
}

pub struct Deadline {
    until: Instant,
    timeout: Option<Duration>,
}

impl From<Instant> for Deadline {
    fn from(until: Instant) -> Self {
        Self {
            until,
            timeout: None,
        }
    }
}

pub fn limited(until: Instant, timeout: Duration) -> Deadline {
    Deadline {
        until,
        timeout: Some(timeout),
    }
}

pub fn run(
    cmd: &mut Command,
    input: &[u8],
    deadline: impl Into<Deadline>,
    cancelled: &AtomicBool,
) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    run_chunks(cmd, input, deadline, cancelled, |chunk| {
        output.extend_from_slice(chunk)
    })?;
    Ok(output)
}

// One fixed local status query at startup. Never wait for an AI client slot
// to restore the board. The deadline, output cap and process cleanup still apply.
pub fn tailscale_status() -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    pump(
        Command::new("tailscale").args(["status", "--json"]),
        &[],
        Instant::now() + Duration::from_secs(5),
        &AtomicBool::new(false),
        Mode::Tailnet,
        |chunk, _| {
            output.extend_from_slice(chunk);
            Ok(false)
        },
    )?;
    Ok(output)
}

pub fn run_chunks(
    cmd: &mut Command,
    input: &[u8],
    deadline: impl Into<Deadline>,
    cancelled: &AtomicBool,
    mut consume: impl FnMut(&[u8]),
) -> Result<(), String> {
    pump(cmd, input, deadline, cancelled, Mode::Run, |chunk, _| {
        consume(chunk);
        Ok(false)
    })
}

pub fn run_lines(
    cmd: &mut Command,
    input: &[u8],
    deadline: Instant,
    cancelled: &AtomicBool,
    mut on_line: impl FnMut(&[u8]),
) -> Result<(), String> {
    try_lines(cmd, input, deadline, cancelled, &mut None, |line| {
        on_line(line);
        Ok(())
    })
}

pub struct Timeout {
    pub queued: Duration,
    pub running: Duration,
}

// Invalid or disallowed frames must stop a turn immediately.
pub fn try_lines(
    cmd: &mut Command,
    input: &[u8],
    deadline: impl Into<Deadline>,
    cancelled: &AtomicBool,
    timeout: &mut Option<Timeout>,
    mut on_line: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    let mut line = Vec::new();
    *timeout = None;
    let mode = Mode::Lines(timeout);
    pump(cmd, input, deadline, cancelled, mode, |chunk, _| {
        for part in chunk.split_inclusive(|&b| b == b'\n') {
            if let Some(text) = part.strip_suffix(b"\n") {
                line.extend_from_slice(text);
                on_line(line.strip_suffix(b"\r").unwrap_or(&line))?;
                line.clear();
            } else {
                line.extend_from_slice(part);
            }
        }
        Ok(false)
    })?;
    if !line.is_empty() {
        on_line(&line)?
    }
    Ok(())
}

// Local sign-in checks and --help may use stderr. Only inspect bounded
// metadata here. Never surface raw CLI output or use this for prompts.
pub fn inspect_metadata<T>(
    cmd: &mut Command,
    deadline: impl Into<Deadline>,
    cancelled: &AtomicBool,
    inspect: impl FnOnce(&str) -> T,
) -> Result<T, String> {
    let mut bytes = Vec::new();
    pump(cmd, &[], deadline, cancelled, Mode::Metadata, |chunk, _| {
        if bytes.len() + chunk.len() > 65536 {
            return Err("Client metadata too large.".into());
        }
        bytes.extend_from_slice(chunk);
        Ok(false)
    })?;
    let text = std::str::from_utf8(&bytes).map_err(|_| "Invalid client metadata.")?;
    Ok(inspect(text.trim()))
}

// Send notifications and one request at a time. Never wait for a long-lived
// stdio server to exit after it has delivered the final matched response.
pub fn exchange(
    cmd: &mut Command,
    frames: &[serde_json::Value],
    deadline: impl Into<Deadline>,
    cancelled: &AtomicBool,
) -> Result<Vec<serde_json::Value>, String> {
    const BAD: &str = "Invalid client metadata response.";
    let count = frames.iter().filter(|v| v.get("id").is_some()).count();
    let mut requests = frames.iter();
    let mut next = || {
        let mut packet = Vec::new();
        for request in requests.by_ref() {
            serde_json::to_writer(&mut packet, request).map_err(|_| BAD)?;
            packet.push(b'\n');
            if let Some(id) = request.get("id") {
                return Ok::<_, &str>((id, packet));
            }
        }
        Err(BAD)
    };
    let (mut id, first) = next()?;
    let mut replies = Vec::new();
    let mut line = Vec::new();
    let mut done = false;
    pump(
        cmd,
        &first,
        deadline,
        cancelled,
        Mode::Rpc,
        |chunk, send| {
            for part in chunk.split_inclusive(|b| *b == b'\n') {
                line.extend_from_slice(part);
                if line.last() != Some(&b'\n') {
                    continue;
                }
                let mut v: serde_json::Value = serde_json::from_slice(&line).map_err(|_| BAD)?;
                line.clear();
                if !v.is_object() || !v["error"].is_null() {
                    return Err(BAD.into());
                }
                if v["id"].is_null() && v["method"].is_string() {
                    continue;
                }
                if v["id"] != *id || !v["result"].is_object() {
                    return Err(BAD.into());
                }
                replies.push(v["result"].take());
                if replies.len() == count {
                    done = true;
                    return Ok(true);
                }
                let (next_id, frame) = next()?;
                id = next_id;
                send.send(frame).map_err(|_| BAD)?;
            }
            Ok(false)
        },
    )?;
    if done {
        Ok(replies)
    } else {
        Err(BAD.into())
    }
}

enum Mode<'a> {
    Tailnet,
    Run,
    Lines(&'a mut Option<Timeout>),
    Metadata,
    Rpc,
}

fn pump(
    cmd: &mut Command,
    input: &[u8],
    deadline: impl Into<Deadline>,
    cancelled: &AtomicBool,
    mode: Mode<'_>,
    mut consume: impl FnMut(&[u8], &mpsc::Sender<Vec<u8>>) -> Result<bool, String>,
) -> Result<(), String> {
    let Deadline { until, timeout } = deadline.into();
    let queued = Instant::now();
    let report_wait = |error: String| {
        if error != TIMED_OUT {
            return error;
        }
        if queued >= until {
            return "Deadline expired before launch. Allow more time for the run.".into();
        }
        format!(
            "Timed out after {:.1}s waiting for a free process slot. Use fewer workers or wait for other runs to finish.",
            queued.elapsed().as_secs_f64()
        )
    };
    let _slot = match mode {
        Mode::Tailnet => None,
        _ => Some(crate::resources::acquire(|| check(until, cancelled)).map_err(report_wait)?),
    };
    // Only the overall deadline runs while waiting for a process slot.
    let started = Instant::now();
    let deadline = timeout.map_or(until, |limit| until.min(started + limit));
    check(deadline, cancelled)?;
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(cmd, 0);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(
        cmd,
        windows_sys::Win32::System::Threading::CREATE_SUSPENDED,
    );
    let child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if matches!(mode, Mode::Metadata) {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .spawn()
        .map_err(|_| "Cannot start adapter.")?;
    let mut tree = Tree {
        child,
        result: None,
        #[cfg(windows)]
        job: None,
    };
    #[cfg(windows)]
    {
        tree.job = Some(attach(&tree.child).ok_or("Cannot isolate adapter.")?);
    }

    // Keep all potentially blocking pipe I/O off the deadline/cancellation loop.
    let mut stdin = tree.child.stdin.take().unwrap();
    let (send, input_rx) = mpsc::channel();
    send.send(input.to_vec()).unwrap();
    let (tx, rx) = mpsc::sync_channel(2);
    let write_tx = tx.clone();
    let rpc = matches!(mode, Mode::Rpc);
    thread::spawn(move || {
        for bytes in input_rx {
            if stdin.write_all(&bytes).is_err() {
                let _ = write_tx.send(Err("Adapter input failed."));
                break;
            }
            if !rpc {
                break;
            }
        }
    });
    fn drain(
        mut stream: impl Read + Send + 'static,
        tx: mpsc::SyncSender<Result<Vec<u8>, &'static str>>,
    ) {
        thread::spawn(move || {
            let mut buf = [0; 16384];
            loop {
                match stream.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx.send(Ok(buf[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => {
                        let _ = tx.send(Err("Adapter output failed."));
                        break;
                    }
                }
            }
        });
    }
    if let Some(stderr) = tree.child.stderr.take() {
        drain(stderr, tx.clone())
    }
    drain(tree.child.stdout.take().unwrap(), tx);
    let mut total = 0;
    loop {
        if let Err(error) = check(deadline, cancelled) {
            if let (TIMED_OUT, Mode::Lines(timing)) = (error.as_str(), mode) {
                *timing = Some(Timeout {
                    queued: started.duration_since(queued),
                    running: started.elapsed(),
                });
            }
            return Err(error);
        }
        let pause = POLL.min(deadline.saturating_duration_since(Instant::now()));
        match rx.recv_timeout(pause) {
            Ok(result) => {
                let chunk = result?;
                total += chunk.len();
                if total > LIMIT {
                    return Err("Adapter output too large.".into());
                }
                if consume(&chunk, &send)? {
                    return Ok(());
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => tree.poll_exit()?,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                tree.poll_exit()?;
                match tree.result {
                    Some(true) => return Ok(()),
                    Some(false) => return Err("Adapter failed.".into()),
                    None => thread::sleep(pause),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        env,
        io::{stdin, stdout},
    };

    fn adapter(mode: &str) -> Command {
        let mut cmd = Command::new(env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "process::tests::adapter_fixture",
            "--quiet",
            "--nocapture",
        ])
        .env("ORCH_PROCESS_FIXTURE", mode);
        cmd
    }

    // Reuse the Rust test executable to exercise real pipe backpressure and
    // process groups on every target without another runtime on the PATH.
    #[test]
    fn adapter_fixture() {
        let Ok(mode) = env::var("ORCH_PROCESS_FIXTURE") else {
            return;
        };
        let mut out = stdout().lock();
        match mode.as_str() {
            "queued" => {
                let slot = crate::resources::acquire(|| Ok(())).unwrap();
                let error = run(
                    &mut adapter("ready"),
                    &[],
                    Instant::now() + Duration::from_millis(100),
                    &AtomicBool::new(false),
                )
                .unwrap_err();
                assert!(error.contains("waiting for a free process slot"));
                // Keep the only slot occupied while a local status check starts.
                pump(
                    &mut adapter("ready"),
                    &[],
                    Instant::now() + Duration::from_secs(2),
                    &AtomicBool::new(false),
                    Mode::Tailnet,
                    |_, _| Ok(false),
                )
                .unwrap();
                let timeout = Duration::from_millis(300);
                let release = thread::spawn(move || {
                    thread::sleep(timeout * 2);
                    drop(slot);
                });
                let mut timing = None;
                let measuring = Instant::now();
                let error = try_lines(
                    &mut adapter("hang"),
                    &[],
                    limited(deadline(), timeout),
                    &AtomicBool::new(false),
                    &mut timing,
                    |_| Ok(()),
                )
                .unwrap_err();
                assert_eq!(error, TIMED_OUT);
                let timing = timing.unwrap();
                assert!(timing.queued >= timeout && timing.running >= timeout);
                assert!(timing.queued + timing.running <= measuring.elapsed());
                let probe = |limit| {
                    run(
                        &mut adapter("ready"),
                        &[],
                        limited(deadline(), limit),
                        &AtomicBool::new(false),
                    )
                };
                let bytes = probe(timeout).unwrap();
                release.join().unwrap();
                assert!(String::from_utf8(bytes).unwrap().contains("ready"));
                assert_eq!(probe(Duration::ZERO).unwrap_err(), "Timed out.");
            }
            "ready" => writeln!(out, "ready").unwrap(),
            "duplex" => {
                out.write_all(&vec![b'x'; 300000]).unwrap();
                out.write_all(b"\r\n").unwrap();
                std::io::copy(&mut stdin().lock(), &mut out).unwrap();
            }
            "large" => out.write_all(&vec![0; LIMIT + 1]).unwrap(),
            "fail" => {
                eprintln!("secret");
                std::process::exit(1)
            }
            "hang" => thread::sleep(Duration::from_secs(9)),
            "draft" => {
                writeln!(out, "draft").unwrap();
                out.flush().unwrap();
                thread::sleep(Duration::from_secs(9))
            }
            "inherit" => {
                // The parent has to exit first to exercise orphan cleanup.
                #[allow(clippy::zombie_processes)]
                let _inherited = adapter("hang").spawn().unwrap();
                writeln!(out, "inherited").unwrap();
            }
            _ => panic!(),
        }
        out.flush().unwrap();
        std::process::exit(0)
    }
    fn deadline() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    #[test]
    fn probe_timeout_starts_after_slot_acquisition() {
        let home = tempfile::tempdir().unwrap();
        let result = adapter("queued")
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("ORCHESTRINO_MAX_PROCESSES", "1")
            .env("ORCHESTRINO_RESERVE_MIB", "0")
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }

    #[test]
    fn reads_while_writing_and_preserves_split_lines() {
        let mut lines = Vec::new();
        let input = vec![b'y'; 300000];
        run_lines(
            &mut adapter("duplex"),
            &input,
            deadline(),
            &AtomicBool::new(false),
            |line| lines.push(line.to_vec()),
        )
        .unwrap();
        assert!(lines.ends_with(&[vec![b'x'; 300000], input]));
    }

    #[test]
    fn limits_output_and_discards_diagnostics() {
        let flag = AtomicBool::new(false);
        assert_eq!(
            run(&mut adapter("large"), b"", deadline(), &flag).unwrap_err(),
            "Adapter output too large."
        );
        assert_eq!(
            run(&mut adapter("fail"), b"", deadline(), &flag).unwrap_err(),
            "Adapter failed."
        );
    }

    #[test]
    fn cancellation_keeps_drafts_even_if_stdin_is_stuck() {
        let flag = AtomicBool::new(false);
        let result = run_lines(
            &mut adapter("draft"),
            &vec![b'a'; 300000],
            deadline(),
            &flag,
            |line| {
                if line == b"draft" {
                    flag.store(true, Ordering::Relaxed)
                }
            },
        );
        assert_eq!(result.unwrap_err(), "Cancelled.");
        assert_eq!(
            run(&mut Command::new("not-an-adapter"), b"", deadline(), &flag).unwrap_err(),
            "Cancelled."
        );
    }

    #[test]
    fn deadline_reaps_unresponsive_child() {
        let end = limited(deadline(), Duration::from_millis(100));
        assert_eq!(
            run(&mut adapter("hang"), b"", end, &AtomicBool::new(false)).unwrap_err(),
            "Timed out."
        );
    }

    #[test]
    fn closes_inherited_pipes_after_adapter_exits() {
        let bytes = run(
            &mut adapter("inherit"),
            b"",
            deadline(),
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(String::from_utf8(bytes).unwrap().contains("inherited"));
    }

    #[cfg(unix)]
    #[test]
    fn rpc_matches_ids_and_reaps_persistent_servers() {
        use serde_json::json;
        let frames = [json!({"id":1}), json!({"method":"ready"}), json!({"id":2})];
        let script = r#"read a
             echo '{"method":"notification"}'
             echo '{"id":1,"result":{}}'
             read b; read c
             [ "$b" = '{"method":"ready"}' ] || exit 3
             echo '{"id":2,"result":{"ready":true}}'
             sleep 10"#;
        let rpc = |cmd: &str| {
            exchange(
                Command::new("/bin/sh").args(["-c", cmd]),
                &frames,
                deadline(),
                &AtomicBool::new(false),
            )
        };
        assert_eq!(rpc(script).unwrap(), [json!({}), json!({"ready":true})]);
        assert!(rpc(&script.replace("\"id\":1", "\"id\":3")).is_err());
        assert!(rpc(&script.replace("\"result\"", "\"error\"")).is_err());
    }
}
