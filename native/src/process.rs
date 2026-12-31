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
const LIMIT: usize = 4 << 20;
const POLL: Duration = Duration::from_millis(20);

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
        Err("Timed out.".into())
    } else {
        Ok(())
    }
}

pub fn run(
    cmd: &mut Command,
    input: &[u8],
    deadline: Instant,
    cancelled: &AtomicBool,
) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    pump(cmd, input, deadline, cancelled, |chunk| {
        output.extend_from_slice(chunk)
    })?;
    Ok(output)
}

pub fn run_lines(
    cmd: &mut Command,
    input: &[u8],
    deadline: Instant,
    cancelled: &AtomicBool,
    mut on_line: impl FnMut(&[u8]),
) -> Result<(), String> {
    let mut line = Vec::new();
    pump(cmd, input, deadline, cancelled, |chunk| {
        for part in chunk.split_inclusive(|&b| b == b'\n') {
            if let Some(text) = part.strip_suffix(b"\n") {
                line.extend_from_slice(text);
                on_line(line.strip_suffix(b"\r").unwrap_or(&line));
                line.clear();
            } else {
                line.extend_from_slice(part);
            }
        }
    })?;
    if !line.is_empty() {
        on_line(&line);
    }
    Ok(())
}

fn pump(
    cmd: &mut Command,
    input: &[u8],
    deadline: Instant,
    cancelled: &AtomicBool,
    mut consume: impl FnMut(&[u8]),
) -> Result<(), String> {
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
        .stderr(Stdio::null())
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

    // Duplex pipes must drain concurrently, even if a CLI fills stdout before
    // reading stdin. Bounded channels keep the deadline check off both pipes.
    let mut stdin = tree.child.stdin.take().unwrap();
    let mut stdout = tree.child.stdout.take().unwrap();
    let bytes = input.to_owned();
    let (tx, rx) = mpsc::sync_channel(2);
    let write_tx = tx.clone();
    thread::spawn(move || {
        if stdin.write_all(&bytes).is_err() {
            let _ = write_tx.send(Err("Adapter input failed."));
        }
    });
    thread::spawn(move || {
        let mut buf = [0; 16384];
        loop {
            match stdout.read(&mut buf) {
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

    let mut total = 0;
    loop {
        check(deadline, cancelled)?;
        let pause = POLL.min(deadline.saturating_duration_since(Instant::now()));
        match rx.recv_timeout(pause) {
            Ok(result) => {
                let chunk = result?;
                total += chunk.len();
                if total > LIMIT {
                    return Err("Adapter output too large.".into());
                }
                consume(&chunk);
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

    fn adapter(js: &str) -> Command {
        let mut cmd = Command::new("node");
        cmd.env_remove("NODE_OPTIONS").args(["-e", js]);
        cmd
    }

    fn deadline() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    #[test]
    fn reads_while_writing_and_preserves_split_lines() {
        let mut cmd = adapter(
            r"
            process.stdout.write('x'.repeat(300000) + '\r\n');
            process.stdin.pipe(process.stdout);",
        );
        let mut lines = Vec::new();
        let input = vec![b'y'; 300000];
        run_lines(
            &mut cmd,
            &input,
            deadline(),
            &AtomicBool::new(false),
            |line| lines.push(line.to_vec()),
        )
        .unwrap();
        assert_eq!(lines, [vec![b'x'; 300000], input]);
    }

    #[test]
    fn limits_output_and_discards_diagnostics() {
        let flag = AtomicBool::new(false);
        let mut noisy = adapter("process.stdout.write(Buffer.alloc(4194305))");
        assert_eq!(
            run(&mut noisy, b"", deadline(), &flag).unwrap_err(),
            "Adapter output too large."
        );
        let mut failed = adapter("console.error('secret'); process.exit(1)");
        assert_eq!(
            run(&mut failed, b"", deadline(), &flag).unwrap_err(),
            "Adapter failed."
        );
    }

    #[test]
    fn cancellation_keeps_drafts_even_if_stdin_is_stuck() {
        let mut cmd = adapter("console.log('draft'); setInterval(()=>{},1000)");
        let flag = AtomicBool::new(false);
        let result = run_lines(&mut cmd, &vec![b'a'; 300000], deadline(), &flag, |line| {
            assert_eq!(line, b"draft");
            flag.store(true, Ordering::Relaxed);
        });
        assert_eq!(result.unwrap_err(), "Cancelled.");
        assert_eq!(
            run(&mut Command::new("not-an-adapter"), b"", deadline(), &flag).unwrap_err(),
            "Cancelled."
        );
    }

    #[test]
    fn deadline_reaps_unresponsive_child() {
        let mut cmd = adapter("setInterval(()=>{},1000)");
        let end = Instant::now() + Duration::from_millis(100);
        assert_eq!(
            run(&mut cmd, b"", end, &AtomicBool::new(false)).unwrap_err(),
            "Timed out."
        );
    }

    #[test]
    fn closes_inherited_pipes_after_adapter_exits() {
        let mut cmd = adapter(
            r"
            require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},8500)'],
                {stdio:'inherit'}).unref();
            process.stdout.write('ok');",
        );
        assert_eq!(
            run(&mut cmd, b"", deadline(), &AtomicBool::new(false)).unwrap(),
            b"ok"
        );
    }
}
