//! Experimental board entry point. Build beside the board directory.
//! Never execute checkout files found through the caller's current directory.
use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};

const HELP: &str = "./orchestrino-board check | up [--runner] [--tailscale] | pair | remote
  check     Check the host without contacting providers
  up        Start the local board. Launches and remote access are opt-in
  pair      Print a one-use link for this computer
  remote    Show instructions for private device access";

fn supported(version: &str) -> bool {
    let mut v = version.trim().trim_start_matches('v').split('.');
    let (Some(Ok(major)), Some(Ok(minor))) = (
        v.next().map(str::parse::<u32>),
        v.next().map(str::parse::<u32>),
    ) else {
        return false;
    };
    matches!((major, minor), (22, 13..) | (23, 4..) | (24.., _))
}

fn executable(file: &Path) -> bool {
    let Ok(meta) = file.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    meta.is_file()
}

fn find(name: &str) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    let mut dirs = env::split_paths(&paths).filter(|d| d.is_absolute());
    dirs.find_map(|dir| {
        let path = dir.join(name);
        executable(&path).then_some(path)
    })
}

fn board_args(args: &[String]) -> Result<&[String], &'static str> {
    match args.split_first() {
        Some((action, flags))
            if action == "up"
                && flags
                    .iter()
                    .all(|s| matches!(s.as_str(), "--runner" | "--tailscale")) =>
        {
            Ok(flags)
        }
        Some((action, [])) if matches!(action.as_str(), "pair" | "remote") => Ok(args),
        _ => Err(HELP),
    }
}

fn run() -> Result<(), &'static str> {
    let args: Vec<_> = env::args_os()
        .skip(1)
        .map(OsString::into_string)
        .collect::<Result<_, _>>()
        .map_err(|_| HELP)?;
    if args.is_empty() || matches!(args[0].as_str(), "help" | "--help" | "-h") {
        println!("{HELP}");
        return Ok(());
    }
    let check = args == ["check"];
    let flags = if check { &[][..] } else { board_args(&args)? };
    if !cfg!(unix) {
        return Err(
            "This build needs a Unix host. Open your paired Linux board in this device’s browser.",
        );
    }
    let exe = env::current_exe().map_err(|_| "Cannot locate launcher.")?;
    let root = exe.parent().ok_or("Cannot locate bundle.")?;
    let entry = root.join("board/server.mjs");
    if !entry.is_file() {
        return Err("Keep the launcher beside the board folder in the same release.");
    }
    let node = find("node").ok_or("Install Node.js 24+ and retry.")?;
    let version = Command::new(&node)
        .arg("--version")
        .output()
        .map_err(|_| "Cannot start Node.js.")?;
    let version_str = String::from_utf8_lossy(&version.stdout);
    if !version.status.success() || !supported(&version_str) {
        return Err("Use Node.js 22.13+, 23.4+ or 24+.");
    }
    if check {
        let tools: Vec<_> = ["codex", "claude", "opencode", "grok", "copilot", "agy"]
            .into_iter()
            .filter(|bin| find(bin).is_some())
            .collect();
        println!("Board files found · Node {}", version_str.trim());
        println!(
            "Clients on disk · {}",
            if tools.is_empty() {
                "none".into()
            } else {
                tools.join(", ")
            }
        );
        println!(
            "Tailscale on disk · {}",
            if find("tailscale").is_some() {
                "yes"
            } else {
                "no"
            }
        );
        println!("No sign-ins checked. Start with ./orchestrino-board up.");
        return Ok(());
    }
    if flags.iter().any(|a| a == "--tailscale" || a == "remote") && find("tailscale").is_none() {
        return Err("Install and sign in to Tailscale for private access. Local use needs only ./orchestrino-board up.");
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Replace the launcher so the server owns its terminal, signals and exit code.
        let _ = Command::new(node)
            .current_dir(root)
            .arg(entry)
            .args(flags)
            .exec();
    }
    Err("Unable to start the board.")
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn version_floor() {
        for v in ["v22.13.0\n", "v23.4.0", "v24.0.0"] {
            assert!(supported(v))
        }
        for v in ["", "x", "v20.20.1", "v22.12.1", "v23.2.0"] {
            assert!(!supported(v))
        }
    }
    #[test]
    fn local_only_by_default() {
        assert!(board_args(&["up".into()]).unwrap().is_empty());
        assert!(board_args(&["up".into(), "--runner".into(), "--tailscale".into()]).is_ok());
        for a in [
            ["up", "--host"],
            ["pair", "--runner"],
            ["run", "all"],
            ["up", "--eval"],
        ] {
            assert!(board_args(&a.map(String::from)).is_err());
        }
    }
}
