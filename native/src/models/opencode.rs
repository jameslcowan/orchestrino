//! The caller verifies the catalog before dispatch. The required OpenCode
//! guard repeats checks inside its own process when it resolves a model.
use super::{
    guard::{route, Catalog},
    Outcome,
};
use crate::{journal, process, program};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    env,
    path::Path,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

const WORKER: &str = "orchestrino-worker";
const READER: &str = "orchestrino-reader";
const READ_TOOLS: [&str; 3] = ["read", "glob", "grep"];
const CATALOG: &str =
    "Unverified OpenCode catalog. Run opencode reload and check the supported OpenCode version.";
const GUARD: &str =
    "Missing Orchestrino worker or guard. Reinstall the bridge and reload OpenCode.";
const ERROR: &str =
    "OpenCode request failed or timed out. Run opencode reload and check the local service.";

struct Cli<'a> {
    dir: &'a Path,
    until: Instant,
    cancel: &'a AtomicBool,
    reader: bool,
}

fn escape(path: &Path) -> Outcome<String> {
    let s = path
        .to_str()
        .ok_or("Use a Unicode path for the worker directory.")?;
    let mut escaped = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            escaped.push(b as char)
        } else {
            escaped.push_str(&format!("%{b:02X}"))
        }
    }
    Ok(escaped)
}

fn allowed_agent(list: &[Value], reader: bool) -> bool {
    let id = if reader { READER } else { WORKER };
    let mut entries = list.iter().filter(|a| a["id"] == id);
    let Some(a) = entries.next() else {
        return false;
    };
    if entries.next().is_some() || a["mode"] != "primary" || !a["model"].is_null() {
        return false;
    }
    let Some(rules) = a["permissions"].as_array() else {
        return false;
    };
    let Some(deny) = rules
        .iter()
        .rposition(|p| p["action"] == "*" && p["resource"] == "*" && p["effect"] == "deny")
    else {
        return false;
    };
    let enabled = rules[deny + 1..]
        .iter()
        .filter(|p| p["effect"] != "deny")
        .collect::<Vec<_>>();
    if !reader {
        return enabled.is_empty();
    }
    a["steps"] == 12
        && enabled.len() == READ_TOOLS.len()
        && READ_TOOLS.iter().all(|action| {
            enabled
                .iter()
                .any(|p| p["action"] == *action && p["resource"] == "*" && p["effect"] == "allow")
        })
        && (a["request"].is_null()
            || a["request"].as_object().is_some_and(|r| {
                r.values()
                    .all(|v| v.is_null() || v.as_object().is_some_and(|o| o.is_empty()))
            }))
}

impl Cli<'_> {
    fn command(&self) -> Outcome<Command> {
        let mut cmd = Command::new(program("opencode")?);
        cmd.current_dir(self.dir);
        if self.reader {
            cmd.env_clear();
            for key in [
                "HOME",
                "PATH",
                "LANG",
                "XDG_CONFIG_HOME",
                "XDG_CACHE_HOME",
                "XDG_DATA_HOME",
                "XDG_STATE_HOME",
                "XDG_RUNTIME_DIR",
                "USERPROFILE",
                "APPDATA",
                "LOCALAPPDATA",
                "SystemRoot",
                "TEMP",
                "TMP",
            ] {
                if let Some(v) = env::var_os(key) {
                    cmd.env(key, v);
                }
            }
        }
        Ok(cmd)
    }

    fn api(&self, verb: &str, path: &str) -> Outcome<Vec<u8>> {
        let until = self.until.min(Instant::now() + Duration::from_secs(12));
        process::run(
            self.command()?.args(["api", verb, path]),
            b"",
            until,
            self.cancel,
        )
        .map_err(|_| ERROR.into())
    }

    fn location(&self, path: &str) -> Outcome<String> {
        Ok(format!(
            "/api/{path}?location%5Bdirectory%5D={}",
            escape(self.dir)?
        ))
    }

    fn list(&self, resource: &str) -> Outcome<Vec<Value>> {
        let bytes = self.api("GET", &self.location(resource)?)?;
        let mut result: Value = serde_json::from_slice(&bytes).map_err(|_| CATALOG)?;
        let location = result["location"]["directory"].as_str().ok_or(CATALOG)?;
        let path = Path::new(location);
        if !path.is_absolute()
            || path.canonicalize().map_err(|_| CATALOG)?
                != self.dir.canonicalize().map_err(|_| CATALOG)?
        {
            return Err(CATALOG.into());
        }
        let data = result["data"]
            .as_array_mut()
            .filter(|list| list.iter().all(Value::is_object))
            .ok_or(CATALOG)?;
        Ok(std::mem::take(data))
    }

    // Only metadata is retried during cold service startup.
    fn wait(&self, millis: u64) -> Outcome<()> {
        let end = Instant::now() + Duration::from_millis(millis);
        while Instant::now() < end {
            if process::stopped()
                || self.cancel.load(Ordering::Relaxed)
                || Instant::now() >= self.until
            {
                return Err(ERROR.into());
            }
            thread::sleep(Duration::from_millis(20));
        }
        Ok(())
    }

    fn preflight(&self, names: &[String]) -> Outcome<BTreeMap<String, String>> {
        let keys: Vec<_> = env::vars_os()
            .filter(|(_, v)| !v.is_empty())
            .map(|(k, _)| k.to_string_lossy().to_ascii_uppercase())
            .collect();
        if keys
            .iter()
            .any(|k| k.starts_with("OPENCODE_SERVER") || k.starts_with("OPENCODE_CONFIG"))
        {
            return Err("OpenCode override detected. Clear OPENCODE_SERVER* and OPENCODE_CONFIG* and restart.".into());
        }
        for delay in [0, 600, 1200, 1800] {
            self.wait(delay)?;
            let (agents, commands) = thread::scope(|s| {
                let commands = s.spawn(|| self.list("command"));
                (self.list("agent"), commands.join().unwrap())
            });
            let agents = agents?;
            if agents
                .iter()
                .any(|a| a["id"] == "compaction" && !a["model"].is_null())
            {
                return Err(
                    "Disable the custom OpenCode compaction model before using Orchestrino.".into(),
                );
            }
            if commands?.iter().any(|c| c["name"] == "orchestrino-check")
                && agents.iter().any(|a| a["id"] == WORKER)
            {
                if !allowed_agent(&agents, false) {
                    return Err(GUARD.into());
                }
                if self.reader && !allowed_agent(&agents, true) {
                    return Err("Missing or modified Orchestrino reader. Reinstall the bridge and reload OpenCode.".into());
                }
                break;
            }
            if delay == 1800 {
                return Err(GUARD.into());
            }
        }
        let catalog = || {
            thread::scope(|s| -> Outcome<Catalog> {
                let providers = s.spawn(|| self.list("provider"));
                let models = s.spawn(|| self.list("model"));
                Ok(Catalog {
                    integrations: self.list("integration")?,
                    providers: providers.join().unwrap()?,
                    models: models.join().unwrap()?,
                })
            })
        };
        let mut data = catalog()?;
        if !data
            .integrations
            .iter()
            .any(|i| i["connections"].as_array().is_some_and(|a| !a.is_empty()))
        {
            self.wait(1000)?;
            data = catalog()?;
        }
        let claude_ok = !names.iter().any(|n| n == "claude")
            || crate::clients::check(
                "claude-code",
                self.dir,
                self.until.min(Instant::now() + Duration::from_secs(7)),
                self.cancel,
            )
            .is_ok();
        let mut blocked = BTreeMap::new();
        for n in names {
            if let Err(e) = data.validate(n, &keys, claude_ok) {
                blocked.insert(n.clone(), e.to_owned());
            }
        }
        Ok(blocked)
    }

    // Recover only text from this exact staged session after a premature CLI exit.
    fn recover(&self, session: &str) -> Option<String> {
        if session.len() <= 4
            || !session.starts_with("ses_")
            || !session
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        {
            return None;
        }
        let read = |suffix: &str| -> Option<Value> {
            let bytes = self
                .api("GET", &format!("/api/session/{session}{suffix}"))
                .ok()?;
            Some(
                serde_json::from_slice::<Value>(&bytes)
                    .ok()?
                    .get_mut("data")?
                    .take(),
            )
        };
        let info = read("")?;
        let pinned = route("neon").ok()?;
        if info["id"] != session
            || info["location"]["directory"] != self.dir.to_str()?
            || info["agent"] != READER
            || !info["parentID"].is_null()
            || !matches!(info["fork"], Value::Null | Value::Bool(false))
            || info["model"]["providerID"] != pinned.provider
            || info["model"]["id"] != pinned.id
        {
            return None;
        }
        let messages = read("/message?type=assistant&order=desc&limit=1")?;
        let m = &messages[0];
        if m["type"] != "assistant"
            || m["agent"] != READER
            || m["model"]["providerID"] != pinned.provider
            || m["model"]["id"] != pinned.id
        {
            return None;
        }
        let parts = m["content"].as_array()?;
        if parts.iter().any(|v| v["type"] == "tool") {
            return None;
        }
        let text: String = parts
            .iter()
            .filter(|v| v["type"] == "text")
            .filter_map(|v| v["text"].as_str())
            .collect();
        (!text.trim().is_empty()).then_some(text)
    }

    fn ask(
        &self,
        name: &str,
        prompt: &str,
        effort: &str,
        mut on_text: impl FnMut(&str),
    ) -> Outcome<String> {
        let r = route(name)?;
        let model = format!("{}/{}#{effort}", r.provider, r.id);
        let agent = if self.reader { READER } else { WORKER };
        let mut cmd = self.command()?;
        cmd.args([
            "run",
            "--archived",
            "--format",
            "json",
            "--agent",
            agent,
            "--title",
            &format!("Orchestrino · {name}"),
            "--model",
            &model,
        ]);
        let mut answer = Answer::default();
        let result = process::run_lines(
            &mut cmd,
            prompt.as_bytes(),
            self.until,
            self.cancel,
            |line| answer.read(line, self.reader),
        );
        if result.is_ok() && answer.done && !answer.bad && !answer.text.trim().is_empty() {
            return Ok(answer.text.trim().into());
        }
        if self.reader && !answer.bad {
            if let Some(text) = self.recover(&answer.session) {
                on_text(&text)
            }
        }
        Err(format!("{name} did not complete. Check the archived OpenCode session. Stopped without retry or fallback."))
    }
}

#[derive(Default)]
struct Answer {
    done: bool,
    bad: bool,
    text: String,
    session: String,
}
impl Answer {
    fn read(&mut self, line: &[u8], reader: bool) {
        if line.iter().all(u8::is_ascii_whitespace) {
            return;
        }
        let Ok(event) = serde_json::from_slice::<Value>(line) else {
            self.bad = true;
            return;
        };
        if self.done {
            self.bad = true;
            return;
        }
        if self.session.is_empty() {
            self.session = event["sessionID"]
                .as_str()
                .or_else(|| event["part"]["sessionID"].as_str())
                .unwrap_or_default()
                .into()
        }
        let part = &event["part"];
        match event["type"].as_str() {
            Some("text") if part["text"].is_string() => {
                self.text.push_str(part["text"].as_str().unwrap())
            }
            Some("step_start") => self.text.clear(),
            Some("step_finish") if part["reason"] == "stop" => self.done = true,
            Some("step_finish") if reader && part["reason"] == "tool-calls" => self.text.clear(),
            Some("tool_use")
                if reader
                    && READ_TOOLS.contains(&part["tool"].as_str().unwrap_or(""))
                    && part["state"]["status"] == "completed" => {}
            Some("reasoning") if !reader => (),
            _ => self.bad = true,
        }
    }
}

pub fn diagnostics(names: &[String], cancel: &AtomicBool) -> Outcome<BTreeMap<String, String>> {
    diagnostics_until(names, cancel, Instant::now() + Duration::from_secs(45))
}

pub fn diagnostics_until(
    names: &[String],
    cancel: &AtomicBool,
    until: Instant,
) -> Outcome<BTreeMap<String, String>> {
    Cli {
        dir: &journal::folder("briefs")?,
        until,
        reader: false,
        cancel,
    }
    .preflight(names)
}

pub fn reader_check(dir: &Path, until: Instant, cancel: &AtomicBool) -> Outcome<()> {
    let blocked = Cli {
        dir,
        until,
        reader: true,
        cancel,
    }
    .preflight(&["neon".into()])?;
    match blocked.get("neon") {
        Some(e) => Err(format!("OpenCode · {e}")),
        None => Ok(()),
    }
}
pub fn reader_run(
    dir: &Path,
    prompt: &str,
    until: Instant,
    cancel: &AtomicBool,
    on_text: impl FnMut(&str),
) -> Outcome<String> {
    if !dir.is_absolute() || prompt.trim().is_empty() {
        return Err("OpenCode needs a staged directory and a task.".into());
    }
    reader_check(dir, until, cancel)?;
    Cli {
        dir,
        until,
        reader: true,
        cancel,
    }
    .ask(
        "neon",
        &format!("Orchestrino read-only assignment.\n{prompt}"),
        "medium",
        on_text,
    )
}
pub fn release(dir: &Path) {
    let cli = Cli {
        dir,
        until: Instant::now() + Duration::from_secs(3),
        reader: true,
        cancel: &AtomicBool::new(false),
    };
    if let Ok(path) = cli.location("debug/location") {
        let _ = cli.api("DELETE", &path);
    }
}
pub(super) fn ask(
    name: &str,
    prompt: &str,
    effort: &str,
    until: Instant,
    cancel: &AtomicBool,
) -> Outcome<String> {
    Cli {
        dir: &journal::folder("briefs")?,
        until,
        reader: false,
        cancel,
    }
    .ask(name, prompt, effort, |_| {})
}
