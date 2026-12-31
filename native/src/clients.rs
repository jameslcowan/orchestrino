//! Verified, read-only sessions for the native provider clients. Account
//! metadata comes from the signed-in CLI, never from our own credential reader.
mod guards;
mod streams;

use crate::process;
use serde_json::{json, Value};
use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};
use tempfile::TempDir;

type Result<T> = std::result::Result<T, String>;
const PROVIDER: &[&str] = &[
    "-c",
    r#"model_provider="openai""#,
    "-c",
    r#"chatgpt_base_url="https://chatgpt.com/backend-api/""#,
];
const NEON: &str = "gemini-4-neon-medium";

pub fn check(id: &str, dir: &Path, until: Instant, cancel: &AtomicBool) -> Result<()> {
    Client::new(id, Some(dir), until, cancel)?.verify()
}

pub fn run(
    id: &str,
    dir: &Path,
    prompt: &str,
    files: &[Value],
    until: Instant,
    cancel: &AtomicBool,
    on_text: impl FnMut(&str),
) -> Result<String> {
    if prompt.trim().is_empty() {
        return Err("Missing task.".into());
    }
    let client = Client::new(id, Some(dir), until, cancel)?;
    // A planning or sibling turn may have used up the allowance since preview.
    client.verify()?;
    client.turn(prompt, files, on_text)
}

// A display reading must remain available when the account is exhausted.
// The stricter spend checks below are mandatory before launching work.
pub fn codex_limits(until: Instant, cancel: &AtomicBool) -> Result<Value> {
    Client::new("codex", None, until, cancel)?.codex_limits()
}

fn grok_effort() -> Result<String> {
    let value = env::var("ORCHESTRINO_GROK_EFFORT").unwrap_or_else(|_| "medium".into());
    match value.as_str() {
        "low" | "medium" | "high" | "xhigh" => Ok(value),
        _ => Err("Set ORCHESTRINO_GROK_EFFORT to low, medium, high or xhigh.".into()),
    }
}

pub fn grok_billing(until: Instant, cancel: &AtomicBool) -> Result<Value> {
    Client::new("grok", None, until, cancel)?
        .grok_metadata()
        .map(|(billing, _)| billing)
}

struct Client<'a> {
    bin: &'static str,
    dir: PathBuf,
    home: PathBuf,
    profile: Option<TempDir>,
    until: Instant,
    cancel: &'a AtomicBool,
}

impl<'a> Client<'a> {
    fn new(id: &str, dir: Option<&Path>, until: Instant, cancel: &'a AtomicBool) -> Result<Self> {
        let (bin, blocked): (_, &[&str]) = match id {
            "claude-code" => (
                "claude",
                &[
                    "ANTHROPIC_",
                    "CLAUDE_API_KEY",
                    "CLAUDE_CONFIG_DIR",
                    "CLAUDE_CODE_USE_",
                    "CLAUDE_CODE_OAUTH_TOKEN",
                    "CLAUDE_CODE_EXTRA_BODY",
                    "OPENCODE_CLAUDE_PATH",
                ],
            ),
            "codex" => (
                "codex",
                &[
                    "OPENAI_",
                    "CHATGPT_",
                    "CODEX_API_KEY",
                    "CODEX_BASE_URL",
                    "CODEX_HOME",
                    "CODEX_ACCESS_TOKEN",
                ],
            ),
            "copilot" => (
                "copilot",
                &[
                    "COPILOT_",
                    "GITHUB_COPILOT_",
                    "GH_CONFIG_DIR",
                    "GH_TOKEN",
                    "GH_HOST",
                    "GH_ENTERPRISE_TOKEN",
                    "GH_ENTERPRISE_HOST",
                    "GITHUB_TOKEN",
                    "GITHUB_HOST",
                    "GITHUB_ENTERPRISE_TOKEN",
                    "GITHUB_ENTERPRISE_HOST",
                ],
            ),
            "antigravity" => ("agy", &["GOOGLE_", "AGY_", "GEMINI_", "ANTIGRAVITY_"]),
            "grok" => ("grok", &["XAI_", "GROK_"]),
            _ => return Err("Unknown native client.".into()),
        };
        if env::vars_os().any(|(key, value)| {
            let key = key.to_string_lossy().to_ascii_uppercase();
            !value.is_empty() && blocked.iter().any(|prefix| key.starts_with(prefix))
        }) {
            return Err("Provider environment override detected. Unset provider credentials and overrides before using this client.".into());
        }
        let home = env::home_dir()
            .filter(|p| p.is_absolute())
            .ok_or("Missing home directory.")?;
        let profile = if matches!(bin, "copilot" | "grok") {
            Some(
                tempfile::Builder::new()
                    .prefix("orch-client-")
                    .tempdir()
                    .map_err(|_| "Cannot isolate client profile.")?,
            )
        } else {
            None
        };
        let dir = dir
            .or_else(|| profile.as_ref().map(TempDir::path))
            .unwrap_or(&home)
            .to_owned();
        if !dir.is_absolute() {
            return Err("A staged directory is required.".into());
        }
        Ok(Self {
            bin,
            dir,
            home,
            profile,
            until,
            cancel,
        })
    }

    fn command(&self, bin: &str) -> Result<Command> {
        let mut cmd = Command::new(crate::program(bin)?);
        let home = self
            .profile
            .as_ref()
            .filter(|_| bin == self.bin)
            .map(TempDir::path)
            .unwrap_or(&self.home);
        cmd.current_dir(&self.dir)
            .env_clear()
            .env("HOME", home)
            .env("PATH", env::var_os("PATH").unwrap_or_default())
            .env("LANG", "C.UTF-8");
        #[cfg(windows)]
        {
            cmd.env("USERPROFILE", home);
            for var in ["SystemRoot", "TEMP", "TMP"] {
                if let Some(path) = env::var_os(var) {
                    cmd.env(var, path);
                }
            }
        }
        match bin {
            "claude" => {
                cmd.env("CLAUDE_CODE_DISABLE_ARTIFACT", "1")
                    .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
                    .env("CLAUDE_CODE_MAX_RETRIES", "0")
                    .env("CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK", "1")
                    .args([
                        "--safe-mode",
                        "--restricted",
                        "--strict-mcp-config",
                        "--no-chrome",
                        "--disable-slash-commands",
                        "--permission-mode",
                        "dontAsk",
                        "--permission-prompts",
                        "none",
                    ]);
            }
            "grok" => {
                cmd.env("GROK_AUTH_PATH", self.home.join(".grok/auth.json"))
                    .env("GROK_DISABLE_API_KEY_AUTH", "1")
                    .env("GROK_DISABLE_AUTOUPDATER", "1");
            }
            "copilot" | "gh" => {
                let config = if cfg!(windows) {
                    self.home.join("AppData/Roaming/GitHub CLI")
                } else {
                    self.home.join(".config/gh")
                };
                cmd.env("GH_CONFIG_DIR", config);
                if bin == "copilot" {
                    cmd.env("COPILOT_HOME", home);
                }
            }
            "agy" => {
                cmd.args(["--no-server","--settings"]).arg(json!({
                    "modelProvider":"","useG1Credits":false,"allowNonWorkspaceAccess":false,"toolPermission":"strict",
                    "permissions":{"deny":["command(*)","read_file(*)","write_file(*)","read_url(*)","execute_url(*)","download_url(*)","mcp(*)"]}
                }).to_string());
            }
            _ => {}
        }
        Ok(cmd)
    }

    fn check_deadline(&self) -> process::Deadline {
        process::limited(self.until, Duration::from_secs(15))
    }
}

#[cfg(all(test, unix))]
mod tests;
