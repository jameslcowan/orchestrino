//! Parse only the command prefix. Context, excerpts, and the task itself
//! never choose a provider. Model-only invocations pass to OpenCode.
use crate::{workers::BUILTINS, Outcome};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};
const HELP: &str = "Try “Run a native swarm with Claude Code and OpenCode to review this change.”";
pub const SAMPLE:&str="A user submits 9 AM, then selects 10 AM before the first booking succeeds. Which time should the confirmation show? Suggest one fix in two sentences.";
pub fn sample(label: &str) -> String {
    format!("Run a native swarm with {label} to review this example. {SAMPLE}")
}

macro_rules! re {
    ($pat:literal) => {{
        static RE: std::sync::LazyLock<Regex> =
            std::sync::LazyLock::new(|| Regex::new($pat).unwrap());
        &*RE
    }};
}

pub fn slug(name: &str) -> bool {
    re!(r"^[a-z][a-z0-9-]{0,39}$").is_match(name)
}
pub fn alias(raw: &str) -> String {
    let normalized = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .to_ascii_lowercase();
    match normalized.as_str() {
        "claudecode" => "claude-code",
        "open-code" => "opencode",
        "grok-build" => "grok",
        "google-antigravity" | "anti-gravity" | "agy" => "antigravity",
        "github-copilot" | "co-pilot" | "github-co-pilot" => "copilot",
        _ => return normalized,
    }
    .to_string()
}
fn split(text: &str) -> Outcome<Vec<String>> {
    let mut names = Vec::new();
    for part in re!(r"(?i)\s*(?:,\s*(?:and\s+)?|\band\b|\bplus\b|[+&])\s*").split(text) {
        let id = alias(part);
        if !slug(&id)
            || names.contains(&id)
            || matches!(id.as_str(), "claude" | "neon" | "opus" | "gpt" | "host")
        {
            return Err(HELP.into());
        }
        names.push(id);
    }
    Ok(names)
}
pub fn plan(args: &Value) -> Outcome<Option<Value>> {
    let request = args["request"]
        .as_str()
        .filter(|r| r.len() <= 32000 && r.chars().count() <= 8000)
        .ok_or(HELP)?
        .trim();
    let context = args["context"].as_str().unwrap_or("");
    if context.chars().count() > 16000 {
        return Err("Use at most 16,000 characters of relevant project context.".into());
    }
    let mut text=re!(r"(?i)^(?:(?:ok(?:ay)?|hey|alright|all right|so|please|let['’]s|let us|(?:can|could|would|will) (?:you|we)|i(?:['’]d like| want| need)(?: (?:you|us))? to|go ahead and|just)[,.! ]+)+").replace(request,"").into_owned();
    let preview = re!(r"(?i)^(?:preview|dry[ -]run)\s+");
    let dry = preview.is_match(&text);
    text = preview.replace(&text, "").into_owned();
    let mut lead = args
        .get("nativeLead")
        .map(|s| {
            s.as_str()
                .filter(|s| slug(s))
                .map(str::to_owned)
                .ok_or(HELP)
        })
        .transpose()?;
    if let Some(c) =
        re!(r"(?i)^(?:have|let|use)\s+([a-z][a-z0-9 -]{0,39}?)\s+(?:as\s+(?:the\s+)?)?lead\s+")
            .captures(&text)
    {
        let name = alias(&c[1]);
        if lead.as_ref().is_some_and(|l| l != &name) {
            return Err("Conflicting native leads.".into());
        }
        lead = Some(name);
        text = text[c[0].len()..].to_string();
    }
    let all = re!(
        r"(?i)^((?:all|every)(?:\s+(?:my|the|available|installed|native))*\s+harness(?:es)?|all (?:six|6)(?: (?:native )?(?:harnesses|clients|clis))?)\b"
    );
    let direct = re!(r"(?i)^(?:use|utili[sz]e) +");
    let body = direct.replace(&text, "");
    if all.is_match(&body) {
        text = format!("native swarm with {body}")
    }
    let Some(header)=re!(r"(?i)^(?:(?:start|run|launch|kick off|spin up|use|utili[sz]e|codex,? run)\s+)?(?:(?:a|an|the) )?(native )?/?(swarm|swarms|arena)\b[,\s]*").captures(&text) else{
        if args.get("nativeLead").is_some(){return Err(HELP.into())}
        return Ok(None)
    };
    let flow = if header[2].eq_ignore_ascii_case("arena") {
        "arena"
    } else {
        "swarm"
    };
    let rest = &text[header[0].len()..];
    let with = re!(r"(?i)^(with|using|across|through|via)\s+").find(rest);
    let list = with.map_or(rest, |s| &rest[s.end()..]);
    let boundary=re!(r"(?i)\s+(?:to|for|on|about)\s+|\s*[:.!—]\s*|,\s*(?:please |review |fix |compare |check |audit |build )").find(list);
    let names = boundary.as_ref().map_or(list, |b| &list[..b.start()]);
    let distinct = re!(r"(?i)\b(?:claude[ -]?code|open[ -]?code|grok build|anti[ -]?gravity)\b");
    let explicit = header.get(1).is_some()
        || header[2].eq_ignore_ascii_case("swarms")
        || all.is_match(list)
        || distinct
            .find(names)
            .is_some_and(|m| with.is_some() || m.start() == 0)
        || lead
            .as_deref()
            .is_some_and(|s| matches!(s, "opencode" | "claude-code" | "antigravity"));
    if !explicit {
        if args.get("nativeLead").is_some() {
            return Err(HELP.into());
        }
        return Ok(None);
    }
    let mut chosen = json!(["claude-code", "opencode"]);
    let mut excluded = Vec::new();
    let mut task = rest;
    if with.is_some() || all.is_match(list) || distinct.find(names).is_some_and(|m| m.start() == 0)
    {
        let b = boundary.ok_or(HELP)?;
        task = if b.as_str().starts_with(',') {
            &list[b.start() + 1..]
        } else {
            &list[b.end()..]
        };
        let names = names.trim();
        let mut parts =
            re!(r"(?i),?\s+(?:minus|without|except(?: for)?|excluding)\s+").split(names);
        let spec = parts.next().unwrap();
        if let Some(tail) = parts.next() {
            excluded = split(tail)?;
        }
        if parts.next().is_some() {
            return Err(HELP.into());
        }
        let group = all.find(spec).is_some_and(|m| m.end() == spec.len());
        if group && re!(r"(?i)^all (six|6)\b").is_match(spec) {
            if excluded
                .iter()
                .any(|id| !BUILTINS.iter().any(|x| x.0 == id))
            {
                return Err(HELP.into());
            }
            let ids = BUILTINS
                .iter()
                .map(|x| x.0)
                .filter(|id| !excluded.iter().any(|e| e == id))
                .collect::<Vec<_>>();
            if ids.is_empty() {
                return Err(HELP.into());
            }
            chosen = json!(ids)
        } else if group || matches!(spec.to_ascii_lowercase().as_str(), "all" | "everyone") {
            chosen = json!("all")
        } else {
            if !excluded.is_empty() {
                return Err(HELP.into());
            }
            let ids = split(&re!(r"(?i)^native\s+").replace(spec, ""))?;
            if ids != ["opencode", "claude-code"] {
                chosen = json!(ids)
            }
        }
    }
    let task = re!(r"(?i)^[,:\s.!—]*(?:to\s+|for\s+|on\s+|about\s+)?")
        .replace(task, "")
        .trim()
        .to_owned();
    if task.is_empty()||re!(r"(?i)^(?:to|on|for|about)$|^(?:minus|without|excluding|except|led by)\b|\b(?:without|except|excluding|minus)\s+(?:claude[ -]?code|open[ -]?code|opus|neon|codex|copilot|grok|antigravity)\s*[.!?]*$").is_match(&task){return Err(HELP.into())}
    if BUILTINS.iter().any(|x| request == sample(x.1)) {
        if lead.as_deref().is_some_and(|id| id != "host")
            || !context.is_empty()
            || args["files"].as_array().is_some_and(|f| !f.is_empty())
        {
            return Err("The sample permits only its original reviewer and no context.".into());
        }
        lead = Some("host".into())
    }
    Ok(Some(
        json!({"task":task,"workflow":flow,"preview":dry,"context":context,"lead":lead,"chosen":chosen,"excluded":excluded}),
    ))
}

pub struct Excerpts<'a> {
    entries: Vec<(&'a str, &'a str)>,
    pub bytes: usize,
}

// Validate in memory so a preview or a failed roster never stages the brief.
pub fn excerpts(files: &[Value]) -> Outcome<Excerpts<'_>> {
    let err = "Use distinct safe relative names and at most 128 KiB of sanitized text.";
    if files.len() > 12 {
        return Err(err.into());
    }
    let mut bytes = 0;
    let mut entries = Vec::new();
    for item in files {
        let path = item["path"].as_str().ok_or(err)?;
        let text = item["text"].as_str().ok_or(err)?;
        bytes += text.len();
        if item.as_object().unwrap().len()!=2||path.len()>240||bytes>131072||text.contains('\0')||
        path.split('/').any(|s|!re!(r"^[a-zA-Z0-9_-][a-zA-Z0-9_. -]*$").is_match(s)||s.ends_with([' ','.'])||
        re!(r"(?i)^(?:claude\.md|agents\.md|opencode\.jsonc?|credentials.*|auth\.json|service\.json|id_rsa.*|id_ed25519.*)$|\.(?:env|key|pem|pfx|p12|kdbx)$|^(?:con|nul|prn|aux|com[0-9]|lpt[0-9])(?:\.|$)").is_match(s)){return Err(err.into())}
        let p = Path::new(path);
        if entries
            .iter()
            .any(|&(other, _)| p.starts_with(other) || Path::new(other).starts_with(p))
        {
            return Err(err.into());
        }
        entries.push((path, text));
    }
    Ok(Excerpts { entries, bytes })
}

impl Excerpts<'_> {
    pub fn stage(self, dir: &Path) -> Outcome<Vec<String>> {
        let err = "Cannot stage these excerpts. Use distinct file names.";
        let mut names = Vec::new();
        if !self.entries.is_empty() {
            // Never follow an inputs directory left by a client during checks.
            fs::create_dir(dir.join("inputs")).map_err(|_| err)?;
        }
        for (path, text) in self.entries {
            let name = format!("inputs/{path}");
            let dest = dir.join(&name);
            fs::create_dir_all(dest.parent().unwrap()).map_err(|_| err)?;
            let mut opts = OpenOptions::new();
            opts.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o400);
            }
            opts.open(dest)
                .and_then(|mut f| f.write_all(text.as_bytes()))
                .map_err(|_| err)?;
            names.push(name)
        }
        Ok(names)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(s: &str) -> Outcome<Option<Value>> {
        plan(&json!({"request":s}))
    }
    #[test]
    fn named_and_automatic_lead_routing() {
        for (id, name, ..) in BUILTINS {
            for flow in ["swarm", "arena"] {
                let text = format!(
                    "Please have {name} lead a native {flow} with all six harnesses to check this"
                );
                let p = parse(&text).unwrap().unwrap();
                assert_eq!(p["lead"], id);
                assert_eq!(p["chosen"].as_array().unwrap().len(), 6);
                assert_eq!(p["task"], "check this");
                assert_eq!(p["workflow"], flow)
            }
            let p = parse(&sample(name)).unwrap().unwrap();
            assert_eq!(p["lead"], "host");
            assert_eq!(p["chosen"], json!([id]))
        }
        let p = parse("Preview a native arena with all except Grok Build to compare")
            .unwrap()
            .unwrap();
        assert_eq!(p["excluded"], json!(["grok"]));
        assert_eq!(p["preview"], true);
        assert_eq!(
            parse("Use every harness except Copilot to check")
                .unwrap()
                .unwrap()["chosen"],
            "all"
        );
        assert_eq!(
            parse("Utilize the swarms to review").unwrap().unwrap()["chosen"],
            json!(["claude-code", "opencode"])
        );
        for s in [
            "Run a swarm to compare Claude Code and OpenCode",
            "Have Claude lead a swarm with GPT and Grok to review",
            "Run an arena with all five to compare",
        ] {
            assert!(parse(s).unwrap().is_none())
        }
    }
    #[test]
    fn invalid_requests_are_rejected() {
        for s in [
            "Run a native swarm",
            "Run a native swarm with Claude to review",
            "Run a swarm with OpenCode and Open Code to compare",
            "Run a native swarm with all six minus Copilot and Copilot to test",
            "Run a native swarm to assess this without Claude Code",
        ] {
            assert!(parse(s).is_err(), "{s}")
        }
        assert!(plan(&json!({"request":sample("Grok Build"),"nativeLead":"codex"})).is_err());
        assert!(plan(
            &json!({"request":"Run an arena with all five to check","nativeLead":"grok"})
        )
        .is_err());
    }
    #[test]
    fn only_inline_files_are_staged() {
        let temp = tempfile::tempdir().unwrap();
        for path in [
            "../src",
            "auth.json",
            "a//b",
            "src/AGENTS.md",
            "credentials.json",
            "dir/a.key",
            "opencode.jsonc",
            "/absolute",
            "CON",
            "a\\b",
        ] {
            assert!(
                excerpts(&[json!({"path":path,"text":"test"})]).is_err(),
                "{path}"
            )
        }
        let file = json!({"path":"src/main.rs","text":"test"});
        let folder = json!({"path":"src","text":"hidden"});
        for pair in [[&file, &file], [&file, &folder], [&folder, &file]] {
            assert!(excerpts(&pair.map(Clone::clone)).is_err());
        }
        let files = [file];
        let checked = excerpts(&files).unwrap();
        assert!(!temp.path().join("inputs").exists());
        assert_eq!(checked.stage(temp.path()).unwrap(), ["inputs/src/main.rs"]);
        assert!(excerpts(&files).unwrap().stage(temp.path()).is_err())
    }
}
