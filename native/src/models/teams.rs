//! Shared with the OpenCode plugin. Keep its file format, builtins and exclusive writer lock.
use super::{alias, opening, Outcome, NAMES};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

const FLOWS: [&str; 4] = ["swarm", "arena", "council", "audit"];
const INVALID: &str = "Invalid orchestrino/teams.json. Check your team settings.";
const UNSAFE: &str = "Unsafe Orchestrino preferences path. Check ownership, permissions and links.";
const USAGE: &str = "Use /team list, save <name> <agents>, default <workflow|all> <name>, lead <agent|auto>, reset [workflow], or delete <name>.";

fn validate_name(name: &str, members: &Value) -> Outcome<()> {
    if !rx!("^[a-z][a-z0-9-]{0,23}$").is_match(name)
        || matches!(name, "standard" | "all" | "prototype" | "constructor")
    {
        return Err("Choose a unique team name of up to 24 letters, digits or hyphens. Start with a letter.".into());
    }
    if !members.as_array().is_some_and(|list| {
        (2..=NAMES.len()).contains(&list.len())
            && list
                .iter()
                .enumerate()
                .all(|(i, a)| NAMES.contains(&a.as_str().unwrap_or("")) && !list[..i].contains(a))
    }) {
        return Err(
            "Choose at least two distinct agents from Neon, GPT, Claude, Grok and Copilot.".into(),
        );
    }
    Ok(())
}

fn file() -> Outcome<PathBuf> {
    let base = env::var_os("XDG_CONFIG_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|dir| dir.join(".config")))
        .filter(|p| p.is_absolute())
        .ok_or("Use an absolute user configuration path.")?;
    let dir = base.join("orchestrino");
    let file = dir.join("teams.json");
    for path in [&base, &dir, &file] {
        let metadata = match path.symlink_metadata() {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(_) => return Err(UNSAFE.into()),
        };
        let invalid = if path == &file {
            !metadata.is_file() || metadata.len() > 65536
        } else {
            !metadata.is_dir()
        };
        if invalid {
            return Err(UNSAFE.into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.mode() & 0o022 != 0
                || metadata.uid() != unsafe { libc::geteuid() }
                || (path == &file && metadata.nlink() != 1)
            {
                return Err(UNSAFE.into());
            }
        }
    }
    Ok(file)
}

fn decode(data: &[u8]) -> Outcome<Value> {
    let mut state: Value = serde_json::from_slice(data).map_err(|_| INVALID)?;
    if !state
        .as_object()
        .ok_or(INVALID)?
        .keys()
        .all(|k| matches!(k.as_str(), "teams" | "defaults" | "lead"))
        || state
            .get("lead")
            .is_some_and(|s| !NAMES.contains(&s.as_str().unwrap_or("")))
    {
        return Err(INVALID.into());
    }
    for (key, names) in state["teams"].as_object().ok_or(INVALID)? {
        validate_name(key, names)?;
    }
    state["teams"]["all"] = json!(NAMES);
    state["teams"]["standard"] = json!(["gpt", "claude", "grok"]);
    for (flow, key) in state["defaults"].as_object().ok_or(INVALID)? {
        if !FLOWS.contains(&flow.as_str())
            || state["teams"].get(key.as_str().ok_or(INVALID)?).is_none()
        {
            return Err(INVALID.into());
        }
    }
    Ok(state)
}

pub(super) fn load() -> Outcome<Value> {
    match fs::read(file()?) {
        Ok(data) => decode(&data),
        Err(e) if e.kind() == ErrorKind::NotFound => decode(br#"{"teams":{},"defaults":{}}"#),
        Err(_) => Err(INVALID.into()),
    }
}

fn update(path: &Path, change: impl FnOnce(&mut Value) -> Outcome<String>) -> Outcome<String> {
    let mut dirs = fs::DirBuilder::new();
    dirs.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        dirs.mode(0o700);
    }
    dirs.create(path.parent().unwrap()).map_err(|_| UNSAFE)?;
    let lock = path.with_extension("json.tmp");
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let guard = options.open(&lock).map_err(|e| {
        if e.kind() == ErrorKind::AlreadyExists {
            "Teams are busy. Retry shortly or inspect orchestrino/teams.json.tmp."
        } else {
            UNSAFE
        }
    })?;
    let result = (|| {
        let mut state = load()?;
        let status = change(&mut state)?;
        let teams = state["teams"].as_object_mut().unwrap();
        teams.remove("all");
        teams.remove("standard");
        let mut data = serde_json::to_vec_pretty(&state).map_err(|_| INVALID)?;
        data.push(b'\n');
        if data.len() > 65536 {
            return Err("Too many saved teams.".into());
        }
        crate::journal::write(path, &data)?;
        Ok(status)
    })();
    drop(guard);
    let _ = fs::remove_file(lock);
    result
}

const DEFAULT_TEAM: &str =
    r"^(?:set|switch|swap|change) (?:my |the )?default (?:(\S+) )?team to (\S+)$";

fn spoken(input: &str) -> Option<String> {
    if let Some(cmd) = input.strip_prefix("/team ") {
        return Some(cmd.to_owned());
    }
    if input == "/team" || rx!(r"^(?:show|list) (?:my )?teams$").is_match(input) {
        return Some("list".into());
    }
    if let Some(c) = rx!(r"^save (?:my )?team (\S+) (?:with|using) (.+)$").captures(input) {
        return Some(format!("save {} {}", &c[1], &c[2]));
    }
    if let Some(c) = rx!(r"^use team (\S+) for (\S+) by default$").captures(input) {
        return Some(format!("default {} {}", &c[2], &c[1]));
    }
    if let Some(c) = rx!(r"^use team (\S+) by default(?: for (\S+))?$").captures(input) {
        return Some(format!(
            "default {} {}",
            c.get(2).map_or("all", |m| m.as_str()),
            &c[1]
        ));
    }
    if let Some(c) = rx!(DEFAULT_TEAM).captures(input) {
        return Some(format!(
            "default {} {}",
            c.get(1).map_or("all", |m| m.as_str()),
            &c[2]
        ));
    }
    if let Some(c) = rx!(r"^reset (?:my )?(?:default )?(?:(\S+) )?teams?$").captures(input) {
        return Some(format!("reset {}", c.get(1).map_or("all", |m| m.as_str())));
    }
    if let Some(c) = rx!(r"^delete (?:my )?team (\S+)$").captures(input) {
        return Some(format!("delete {}", &c[1]));
    }
    if let Some(c) =
        rx!(r"^(?:set|switch|swap|change) (?:my |the )?default lead to (.+)$").captures(input)
    {
        return Some(format!("lead {}", &c[1]));
    }
    if rx!(r"^reset (?:my )?default lead$").is_match(input) {
        return Some("lead auto".into());
    }
    None
}

fn change(command: &str, state: &mut Value) -> Outcome<String> {
    let tokens = command.split(' ').collect::<Vec<_>>();
    match tokens.as_slice() {
        ["lead", _, ..] => {
            let lead = alias(&command[5..])?;
            if lead == "auto" {
                state.as_object_mut().unwrap().remove("lead");
            } else {
                state["lead"] = json!(lead)
            }
            Ok(format!("Default lead · {lead}"))
        }
        ["save", key, _, ..] => {
            let raw = &command[6 + key.len()..];
            let names = rx!(r"\b(?:git[ -]?hub )?co[ -]?pilot\b").replace_all(raw, "copilot");
            let names = rx!(r"\b(?:chat[ -]?)?g[. ]*p[. ]*t\b\.?").replace_all(&names, "gpt");
            let list = rx!(r"\s*(?:,\s*(?:and\s+)?|\band\b|\+)\s*| +")
                .split(&names)
                .map(alias)
                .collect::<Outcome<Vec<_>>>()?;
            let members = json!(list);
            validate_name(key, &members)?;
            state["teams"][*key] = members;
            Ok(format!("Saved team {key} · {}", list.join(", ")))
        }
        ["delete", key] => {
            if matches!(*key, "all" | "standard")
                || state["teams"]
                    .as_object_mut()
                    .unwrap()
                    .remove(*key)
                    .is_none()
            {
                return Err("Choose a saved custom team.".into());
            }
            state["defaults"]
                .as_object_mut()
                .unwrap()
                .retain(|_, v| v != *key);
            Ok(format!("Deleted team {key}"))
        }
        ["default", _, _] | ["reset"] | ["reset", _] => {
            let flow = tokens.get(1).copied().unwrap_or("all");
            let flows = if flow == "all" {
                &FLOWS[..]
            } else if FLOWS.contains(&flow) {
                std::slice::from_ref(&flow)
            } else {
                return Err(USAGE.into());
            };
            let name = tokens.get(2);
            if name.is_some_and(|k| state["teams"].get(*k).is_none()) {
                return Err("Unknown team. Use /team list.".into());
            }
            for &flow in flows {
                if let Some(k) = name {
                    state["defaults"][flow] = json!(k)
                } else {
                    state["defaults"].as_object_mut().unwrap().remove(flow);
                }
            }
            Ok(format!(
                "Default for {} · {}",
                flows.join(", "),
                name.copied().unwrap_or("built-in")
            ))
        }
        _ => Err(USAGE.into()),
    }
}

pub(super) fn command(text: &str) -> Outcome<String> {
    let text = text.trim();
    let command = (!text.contains(['\r', '\n']))
        .then(|| {
            opening(text)
                .trim_end_matches(['.', '!', '?', '…'])
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_ascii_lowercase()
        })
        .and_then(|input| spoken(&input))
        .ok_or("Use an explicit team command. Try ‘Show my teams’.")?;
    if command != "list" {
        return update(&file()?, |state| change(&command, state));
    }
    let state = load()?;
    let mut lines = vec![format!(
        "Default lead · {}",
        state["lead"].as_str().unwrap_or("auto")
    )];
    let keys = state["teams"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .filter(|k| !matches!(*k, "all" | "standard"));
    for key in ["all", "standard"].into_iter().chain(keys) {
        let members = state["teams"][key]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        lines.push(format!("{key} · {}", members.join(", ")))
    }
    for flow in FLOWS {
        lines.push(format!(
            "{flow} default · {}",
            state["defaults"][flow].as_str().unwrap_or("built-in")
        ))
    }
    Ok(lines.join("\n"))
}
