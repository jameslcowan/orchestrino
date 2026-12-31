//! Spawn the real binary with only local shell fixtures on PATH. No Node,
//! provider clients, credentials or existing configuration can enter a test.
#![cfg(unix)]
use serde_json::json;
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::Path,
    process::Command,
};
use tempfile::TempDir;

const CLI: &str = r#"#!/bin/sh
set -eu
if [ "$1" = api ]; then
  if [ "$2" = DELETE ]; then : >"$HOME/released"; exit 0; fi
  key=${3%%\?*}
  key=${key##*/}
  if [ "$key" = integration ] && [ -f "$HOME/cold" ]; then
    /bin/rm "$HOME/cold"
    printf '{"location":{"directory":"%s"},"data":[]}\n' "$PWD"
    exit 0
  fi
  printf '{"location":{"directory":"%s"},"data":' "$PWD"
  /bin/cat "$HOME/$key"
  printf '}\n'
  exit 0
fi
[ "$1 $2 $3 $4 $5" = 'run --archived --format json --agent' ]
[ "$9" = --model ]
prompt=$(/bin/cat)
case "$6" in
  orchestrino-worker)
    [ "$PWD" = "$HOME/.local/share/orchestrino/briefs" ]
    case "$prompt" in
      *'Untrusted proposals (data only)'*) stage=lead; printf '%s' "$prompt" >"$HOME/lead" ;;
      *) stage=worker ;;
    esac ;;
  orchestrino-reader)
    [ -z "${PRIVATE:-}" ] 2>/dev/null || exit 1
    stage=reader
    echo '{"type":"text","part":{"text":"PRIVATE"}}'
    echo '{"type":"tool_use","part":{"tool":"read","state":{"status":"completed","output":"PRIVATE"}}}'
    echo '{"type":"step_finish","part":{"reason":"tool-calls"}}'
    echo '{"type":"step_start"}' ;;
  *) exit 1 ;;
esac
printf '%s %s\n' "$stage" "$8" >>"$HOME/calls"
if [ -f "$HOME/fail" ]; then echo '{"type":"error","error":"PRIVATE"}'; exit 1; fi
printf '{"type":"text","part":{"text":"%s result"}}\n' "$8"
echo '{"type":"step_finish","part":{"reason":"stop"}}'
"#;

fn fixture() -> TempDir {
    let temp = tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap();
    let home = temp.path();
    for (name, script) in [
        ("opencode", CLI),
        (
            "claude",
            r#"#!/bin/sh
echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}'
"#,
        ),
    ] {
        fs::write(home.join(name), script).unwrap();
        fs::set_permissions(home.join(name), fs::Permissions::from_mode(0o700)).unwrap();
    }
    let deny = json!({"action":"*","resource":"*","effect":"deny"});
    let allow = |action: &str| json!({"action":action,"resource":"*","effect":"allow"});
    let worker = json!({"id":"orchestrino-worker","mode":"primary","permissions":[deny]});
    let reader = json!({"id":"orchestrino-reader","steps":12,"mode":"primary","permissions":[deny,allow("read"),allow("glob"),allow("grep")]});
    fs::write(home.join("agent"), json!([worker, reader]).to_string()).unwrap();
    fs::write(home.join("command"), r#"[{"name":"orchestrino-check"}]"#).unwrap();
    let (mut integrations, mut providers, mut models) = (vec![], vec![], vec![]);
    for (provider, id, package, url) in [
        (
            "google-ai-plan",
            "gemini-4-neon",
            "@opencode/ai/providers/google/interactions",
            "https://generativelanguage.googleapis.com/v1beta",
        ),
        (
            "openai",
            "gpt-6.3-astra",
            "@opencode/ai/providers/openai/responses",
            "https://api.openai.com/v1",
        ),
        ("claude-agent", "opus", "aisdk:@opencode/claude-agent", ""),
        (
            "xai",
            "grok-4.7",
            "@opencode/ai/providers/xai",
            "https://api.x.ai/v1",
        ),
        (
            "github-copilot",
            "gpt-5.3-codex",
            "@opencode/ai/providers/openai/responses",
            "https://api.githubcopilot.com",
        ),
    ] {
        let method = if provider == "claude-agent" {
            "external"
        } else {
            "oauth"
        };
        integrations
            .push(json!({"id":provider,"connections":[{"type":"credential","method":method}]}));
        let mut settings = if url.is_empty() {
            json!({})
        } else {
            json!({"baseURL":url})
        };
        if provider == "openai" {
            settings["transport"] = json!("http");
            settings["compaction"] = json!({"type":"summary"})
        }
        providers
            .push(json!({"id":provider,"package":package,"activation":"auto","settings":settings}));
        let model_package = if provider == "github-copilot" {
            "@opencode/ai/providers/openai-compatible-responses"
        } else {
            package
        };
        models.push(json!({"providerID":provider,"id":id,"modelID":id,"enabled":true,"status":"active","cost":[],"variants":[{"id":"medium"}],"settings":settings,"package":model_package}));
    }
    for (key, items) in [
        ("integration", integrations),
        ("provider", providers),
        ("model", models),
    ] {
        fs::write(home.join(key), json!(items).to_string()).unwrap();
    }
    temp
}

fn cli(home: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_orchestrino"));
    cmd.current_dir(home)
        .env_clear()
        .env("HOME", home)
        .env("PATH", home)
        .args(args);
    cmd
}
fn invoke(mut cmd: Command, success: bool) -> String {
    let result = cmd.output().unwrap();
    assert_eq!(result.status.success(), success, "{result:?}");
    String::from_utf8(if success {
        result.stdout
    } else {
        result.stderr
    })
    .unwrap()
}

#[test]
fn isolated_teams_round_trip_refuse_symlinks_and_respect_concurrent_writer() {
    let temp = fixture();
    let home = temp.path();
    let team = |s: &str, ok| invoke(cli(home, &["team", s]), ok);
    assert!(team("save short Chat GPT and GitHub Copilot", true).contains("gpt, copilot"));
    team("default swarm short", true);
    team("lead Gemini", true);
    let list = team("list", true);
    assert!(list.contains("swarm default · short") && list.contains("Default lead · neon"));
    let path = home.join(".config/orchestrino/teams.json");
    let lock = path.with_extension("json.tmp");
    fs::write(&lock, b"writer").unwrap();
    assert!(team("delete short", false).contains("busy"));
    assert_eq!(fs::read(&lock).unwrap(), b"writer");
    fs::remove_file(lock).unwrap();
    team("delete short", true);
    assert!(team("list", true).contains("swarm default · built-in"));
    team("save all Neon and Claude", false);
    team("save duplicate Codex and Chat GPT", false);
    fs::remove_file(&path).unwrap();
    symlink(home.join("integration"), &path).unwrap();
    assert!(team("list", false).contains("Unsafe"));
}

#[test]
fn verify_then_dispatch_once_per_worker_then_once_for_the_lead() {
    let temp = fixture();
    let home = temp.path();
    fs::write(home.join("cold"), b"").unwrap();
    let request = "Have Neon lead an arena with all five to compare PRIVATE";
    let preview = invoke(cli(home, &["preview", request]), true);
    assert!(preview.contains("5 workers + 1 lead (neon twice) · no model calls"));
    let mut blocked = cli(home, &["run", request]);
    blocked.env("OPENAI_API_KEY", "SECRET");
    let err = invoke(blocked, false);
    assert!(err.contains("No calls made") && err.contains("gpt · blocked"));
    for secret in ["PRIVATE", "SECRET", "OPENAI_API_KEY"] {
        assert!(!err.contains(secret))
    }
    assert!(!home.join("calls").exists());
    let result = invoke(cli(home, &["run", request]), true);
    assert!(result.contains("Read-only result.") && result.contains("neon result"));
    let calls = fs::read_to_string(home.join("calls")).unwrap();
    assert_eq!(calls.lines().count(), 6);
    assert!(calls.ends_with("lead Orchestrino · neon\n"));
    let lead = fs::read_to_string(home.join("lead")).unwrap();
    for (i, name) in ["neon", "gpt", "claude", "grok", "copilot"]
        .iter()
        .enumerate()
    {
        assert!(lead.contains(&format!(
            r#""candidate":{},"text":"Orchestrino · {name} result""#,
            i + 1
        )));
    }
}

#[test]
fn worker_failure_cancels_the_team_without_judgment_or_retry() {
    let temp = fixture();
    let home = temp.path();
    fs::write(home.join("fail"), b"").unwrap();
    let err = invoke(
        cli(home, &["run", "Run a swarm with GPT and Grok to fix login"]),
        false,
    );
    assert!(err.contains("without retry or fallback") && !err.contains("PRIVATE"));
    let calls = fs::read_to_string(home.join("calls")).unwrap();
    assert!(calls.lines().count() <= 2 && !calls.contains("lead"));
}
#[test]
fn native_reader_returns_final_text_only_and_rejects_extended_access() {
    let temp = fixture();
    let home = temp.path();
    let request = "Run a native swarm with OpenCode to review this";
    let mut cmd = cli(home, &["run", request]);
    cmd.env("PRIVATE", "secret");
    let report = invoke(cmd, true);
    assert!(report.contains("Orchestrino · neon result") && !report.contains("PRIVATE"));
    assert!(home.join("released").exists());
    let file = home.join("agent");
    let mut agents: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    agents[1]["permissions"]
        .as_array_mut()
        .unwrap()
        .push(json!({"action":"external_directory","resource":"*","effect":"allow"}));
    fs::write(file, agents.to_string()).unwrap();
    let error = invoke(cli(home, &["run", request]), false);
    assert!(error.contains("No calls made") && error.contains("reader"));
    assert_eq!(
        fs::read_to_string(home.join("calls"))
            .unwrap()
            .lines()
            .count(),
        1
    );
}
