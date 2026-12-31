// Optional help probes only. Help is evidence of syntax, never proof of auth or permissions.
use super::*;

fn missing<'a>(help: &str, flags: &[&'a str]) -> Vec<&'a str> {
    let tokens = help.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_')));
    let mut absent = flags.to_vec();
    for flag in tokens.filter(|s| s.starts_with("--")) {
        absent.retain(|f| *f != flag);
    }
    absent
}

pub(super) fn inspect(cancel: &AtomicBool) -> Outcome<String> {
    let home = tempfile::tempdir().map_err(|_| "Cannot isolate client help checks.")?;
    let mut lines = vec![format!(
        "Orchestrino {} · CLI help only · no sign-in checks or model calls",
        env!("CARGO_PKG_VERSION")
    )];
    for (_, name, bin, ..) in BUILTINS {
        let Ok(path) = program(bin) else {
            lines.push(format!("{name} · not found"));
            continue;
        };
        let (args, flags): (&[&str], &[&str]) = match bin {
            "claude" => (
                &[],
                &[
                    "--restricted",
                    "--permission-mode",
                    "--strict-mcp-config",
                    "--tools",
                ],
            ),
            "opencode" => (&["run"], &["--archived", "--agent", "--format", "--model"]),
            "codex" => (
                &["exec"],
                &[
                    "--sandbox",
                    "--no-subagents",
                    "--ignore-user-config",
                    "--no-read-memories",
                ],
            ),
            "copilot" => (
                &[],
                &["--deny-tool", "--available-tools", "--disable-builtin-mcps"],
            ),
            "grok" => (&[], &["--deny", "--disallowed-tools", "--no-subagents"]),
            "agy" => (
                &[],
                &["--no-server", "--settings", "--mode", "--input-format"],
            ),
            _ => continue,
        };
        let mut cmd = Command::new(path);
        cmd.env_clear()
            .current_dir(home.path())
            .env("HOME", home.path())
            .env("NO_COLOR", "1");
        for key in ["PATH", "SystemRoot", "TEMP", "TMP"] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
        let output = process::run(
            cmd.args(args).arg("--help"),
            &[],
            Instant::now() + Duration::from_secs(4),
            cancel,
        );
        let status = match output {
            Ok(bytes) if !bytes.is_empty() => {
                let absent = missing(&String::from_utf8_lossy(&bytes), flags);
                if absent.is_empty() {
                    "flags listed".into()
                } else {
                    format!("unverified · help omits {}", absent.join(", "))
                }
            }
            Err(e) if e.contains("free process slot") || e.starts_with("Low memory") => {
                return Err(e)
            }
            Err(e) if e == process::TIMED_OUT => "unverified · help timed out".into(),
            _ => "unverified · help unavailable".into(),
        };
        lines.push(format!("{name} · {status}"));
    }
    lines.push("Check unverified client versions. Run orchestrino doctor for sign-ins.".into());
    Ok(lines.join("\n"))
}

#[test]
fn flags_are_whole_tokens() {
    let flags = ["--deny", "--sandbox", "--model"];
    assert_eq!(missing("--deny-tool --sandboxed --model_id", &flags), flags);
    assert!(missing("[-s, --sandbox] --deny=<name> --model, -m", &flags).is_empty());
}
