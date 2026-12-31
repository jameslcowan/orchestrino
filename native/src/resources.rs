//! One advisory lock per live adapter process, shared by board, CLI and MCP.
//! Closing or crashing releases a lock. No daemon, PID registry or stale leases.
use crate::{journal, Outcome};
use std::{
    env,
    fs::{File, OpenOptions, TryLockError},
    path::Path,
    thread,
    time::Duration,
};

const SLOTS: &str = "ORCHESTRINO_MAX_PROCESSES";
const RESERVE: &str = "ORCHESTRINO_RESERVE_MIB";
fn setting(key: &str, default: u64, min: u64, max: u64) -> Outcome<u64> {
    match env::var_os(key) {
        None => Ok(default),
        Some(v) => v
            .to_str()
            .and_then(|s| s.parse().ok())
            .filter(|x| (min..=max).contains(x))
            .ok_or_else(|| format!("Set {key} to an integer from {min} to {max}.")),
    }
}
fn limit() -> Outcome<u64> {
    setting(SLOTS, 6, 1, 32)
}

#[derive(Clone, Copy)]
struct Memory {
    available: u64,
    total: u64,
}
impl Memory {
    fn reserve(self) -> Outcome<u64> {
        setting(RESERVE, (self.total / 10).clamp(256, 2048), 0, 1_048_576)
    }
    fn check(self, minimum: u64) -> Outcome<()> {
        if self.available < minimum {
            Err(format!(
                "Low memory · {} MiB available, {minimum} MiB reserved. No new process started.",
                self.available
            ))
        } else {
            Ok(())
        }
    }
}
#[cfg(target_os = "linux")]
fn memory() -> Option<Memory> {
    use std::fs::read_to_string;
    let data = read_to_string("/proc/meminfo").ok()?;
    let mib = |key: &str| {
        data.lines()
            .find_map(|line| line.strip_prefix(key))?
            .split_whitespace()
            .next()?
            .parse::<u64>()
            .ok()
            .map(|n| n / 1024)
    };
    let mut mem = Memory {
        available: mib("MemAvailable:")?,
        total: mib("MemTotal:")?,
    };
    // Respect smaller container or user slice budgets too. A limit on any
    // ancestor applies even if our own unit reports 'max'.
    let groups = read_to_string("/proc/self/cgroup").unwrap_or_default();
    if let Some(group) = groups.lines().find_map(|s| s.strip_prefix("0::/")) {
        let number = |p| read_to_string(p).ok()?.trim().parse::<u64>().ok();
        for part in Path::new(group).ancestors() {
            if !part
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_)))
            {
                continue;
            }
            let dir = Path::new("/sys/fs/cgroup").join(part);
            if let (Some(cap), Some(used)) = (
                number(dir.join("memory.max")),
                number(dir.join("memory.current")),
            ) {
                mem.total = mem.total.min(cap >> 20);
                mem.available = mem.available.min(cap.saturating_sub(used) >> 20);
            }
        }
    }
    Some(mem)
}
#[cfg(not(target_os = "linux"))]
fn memory() -> Option<Memory> {
    None
}

fn slot(dir: &Path, id: u64) -> Outcome<Option<File>> {
    let mut options = OpenOptions::new();
    options.create(true).read(true).write(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(dir.join(id.to_string()))
        .map_err(|_| "Cannot open process limit file.")?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(_)) => Err("Cannot lock process slot.".into()),
    }
}
fn wait(dir: &Path, count: u64, check: impl Fn() -> Outcome<()>) -> Outcome<File> {
    loop {
        check()?;
        for id in 0..count {
            if let Some(file) = slot(dir, id)? {
                check()?;
                if let Some(mem) = memory() {
                    mem.check(mem.reserve()?)?
                }
                return Ok(file);
            }
        }
        thread::sleep(Duration::from_millis(75))
    }
}
pub fn acquire(check: impl Fn() -> Outcome<()>) -> Outcome<File> {
    wait(&journal::folder("slots")?, limit()?, check)
}
pub fn status() -> Outcome<String> {
    let dir = journal::folder("slots")?;
    let count = limit()?;
    let mut busy = 0;
    for id in 0..count {
        if slot(&dir, id)?.is_none() {
            busy += 1
        }
    }
    let mut status = format!("Client processes · {busy}/{count} slots in use");
    if let Some(mem) = memory() {
        let reserve = mem.reserve()?;
        status.push_str(&format!(
            "\nMemory · {} MiB available · {reserve} MiB reserved",
            mem.available
        ));
        if mem.available < reserve {
            status.push_str("\nLow memory · new launches blocked.")
        }
    } else {
        status.push_str("\nMemory headroom unavailable. Process limits still apply.")
    }
    Ok(status)
}

// Optional OS enforcement for descendants the scheduler cannot see. Enter the
// scope once, before starting the host. No privileged daemon or persisted unit.
#[cfg(target_os = "linux")]
pub fn guard(args: &[String]) -> Outcome<String> {
    use std::{os::unix::process::CommandExt, process::Command};
    match args.first().map(String::as_str) {
        Some(
            "run" | "swarm" | "arena" | "preview" | "mcp" | "board" | "harnesses" | "resources"
            | "status" | "usage" | "doctor" | "setup",
        ) => {}
        _ => return Err("Choose one Orchestrino operation, e.g. orchestrino guard board.".into()),
    }
    let tasks = setting("ORCHESTRINO_MAX_TASKS", 512, 16, 4096)?;
    let ram = setting("ORCHESTRINO_RAM_PERCENT", 25, 5, 80)?;
    let err = Command::new(crate::program("systemd-run")?)
        .args([
            "--user",
            "--scope",
            "--quiet",
            "--collect",
            "--expand-environment=no",
        ])
        .arg(format!("--property=TasksMax={tasks}"))
        .arg(format!("--property=MemoryHigh={}%", ram * 4 / 5))
        .arg(format!("--property=MemoryMax={ram}%"))
        .args(["--property=MemorySwapMax=256M", "--"])
        .arg(env::current_exe().map_err(|_| "Cannot find Orchestrino.")?)
        .args(args)
        .exec();
    Err(format!("Cannot start guarded scope. {err}"))
}

#[cfg(not(target_os = "linux"))]
pub fn guard(_: &[String]) -> Outcome<String> {
    Err("Guarded scopes require Linux and a systemd user session.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn low_memory_stops_new_starts_without_touching_existing_workers() {
        let mem = Memory {
            available: 120,
            total: 2048,
        };
        assert!(mem.check(121).unwrap_err().contains("Low memory"));
        assert!(mem.check(120).is_ok());
    }
    #[test]
    fn capacity_is_released_and_queued_work_can_cancel() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let one = slot(dir, 0).unwrap().unwrap();
        assert!(slot(dir, 0).unwrap().is_none());
        let counter = std::cell::Cell::new(0);
        let cancelled = wait(dir, 1, || {
            counter.set(counter.get() + 1);
            if counter.get() == 2 {
                Err("Cancelled.".into())
            } else {
                Ok(())
            }
        });
        assert_eq!(cancelled.unwrap_err(), "Cancelled.");
        drop(one);
        assert!(slot(dir, 0).unwrap().is_some());
    }
}
