//! Central registry. Select only built-ins or private executables under the
//! user's adapter directory. Every invocation goes through a subscription guard.
use crate::{clients, models, process, request, Outcome};
use serde_json::{json, Value};
use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::AtomicBool,
    time::Instant,
};

// CLI id, display name, program, plan, sign-in command.
pub const BUILTINS: [(&str, &str, &str, &str, &str); 6] = [
    (
        "claude-code",
        "Claude Code",
        "claude",
        "Claude subscription",
        "claude auth login --claudeai",
    ),
    (
        "opencode",
        "OpenCode",
        "opencode",
        "Google AI Ultra",
        "opencode auth login google-ai-plan --method google",
    ),
    ("codex", "Codex", "codex", "ChatGPT", "codex login"),
    (
        "copilot",
        "GitHub Copilot",
        "copilot",
        "GitHub OAuth",
        "gh auth login --hostname github.com --web",
    ),
    ("grok", "Grok Build", "grok", "SuperGrok", "grok login"),
    (
        "antigravity",
        "Antigravity",
        "agy",
        "Google AI Ultra",
        "agy login",
    ),
];
fn custom_dir() -> Option<PathBuf> {
    Some(env::home_dir()?.join(".config/orchestrino/harnesses"))
}
#[cfg(unix)]
fn executable(id: &str) -> Option<PathBuf> {
    use std::os::unix::fs::MetadataExt;
    let dir = custom_dir()?;
    if !request::slug(id)
        || request::alias(id) != id
        || id == "host"
        || BUILTINS.iter().any(|e| e.0 == id)
    {
        return None;
    }
    let path = dir.join(id);
    let trusted =
        |s: &std::fs::Metadata| s.uid() == unsafe { libc::geteuid() } && s.mode() & 0o022 == 0;
    let root = dir.symlink_metadata().ok()?;
    if !root.is_dir() || !trusted(&root) {
        return None;
    }
    let meta = path.symlink_metadata().ok()?;
    (meta.is_file() && trusted(&meta) && meta.mode() & 0o100 != 0).then_some(path)
}
#[cfg(not(unix))]
fn executable(_id: &str) -> Option<PathBuf> {
    None
}

pub fn registry() -> Vec<Value> {
    let mut entries=BUILTINS.iter().map(|(id,label,..)|match *id{
        "claude-code"=>json!({"id":id,"name":"Claude Code · Opus","role":"Propose the smallest implementation with concrete changes."}),
        "opencode"=>json!({"id":id,"name":"OpenCode · Neon","role":"Independently check edge cases and propose targeted tests."}),
        _=>json!({"id":id,"name":label}),
    }).collect::<Vec<_>>();
    if let Some(dir) = custom_dir().and_then(|d| d.read_dir().ok()) {
        let mut ids = dir
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|id| executable(id).is_some())
            .collect::<Vec<_>>();
        ids.sort();
        entries.extend(ids.iter().map(|id| json!({"id":id,"name":id})))
    }
    entries
}
fn custom(id: &str, dir: &Path) -> Outcome<Command> {
    let mut cmd = Command::new(executable(id).ok_or("Unavailable local adapter.")?);
    cmd.current_dir(dir)
        .env_clear()
        .env("HOME", env::home_dir().ok_or("No home.")?)
        .env("PATH", env::var_os("PATH").unwrap_or_default())
        .env("LANG", "C.UTF-8");
    Ok(cmd)
}
pub fn check(id: &str, dir: &Path, end: Instant, cancel: &AtomicBool) -> Outcome<()> {
    if id == "opencode" {
        return models::reader_check(dir, end, cancel);
    }
    if BUILTINS.iter().any(|e| e.0 == id) {
        return clients::check(id, dir, end, cancel);
    }
    let bytes = process::run(
        custom(id, &env::home_dir().ok_or("No home.")?)?.arg("check"),
        &[],
        end,
        cancel,
    )?;
    let status = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
    if status["readOnly"] == true
        && status["subscription"] == true
        && status["apiFallback"] == false
    {
        Ok(())
    } else {
        Err("Local adapter did not confirm a read-only subscription without API fallback.".into())
    }
}
pub fn run(
    id: &str,
    dir: &Path,
    prompt: &str,
    files: &[Value],
    end: Instant,
    cancel: &AtomicBool,
    on_text: impl FnMut(&str),
) -> Outcome<String> {
    if id == "opencode" {
        return models::reader_run(dir, prompt, end, cancel, on_text);
    }
    if BUILTINS.iter().any(|e| e.0 == id) {
        return clients::run(id, dir, prompt, files, end, cancel, on_text);
    }
    check(id, dir, end, cancel)?;
    let bytes = process::run(custom(id, dir)?.arg("run"), prompt.as_bytes(), end, cancel)?;
    String::from_utf8(bytes).map_err(|_| "Invalid adapter output.".into())
}
