// Synthetic CLI protocol fixtures. No real profile, model prompts or API keys.
#![cfg(unix)]
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{fs, os::unix::fs::PermissionsExt, path::Path, process::Command};

fn usage(home: &Path, json: bool) -> String {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_orchestrino"));
    cmd.env_clear()
        .env("HOME", home)
        .env("PATH", home)
        .current_dir(home)
        .arg("usage");
    if json {
        cmd.arg("--json");
    }
    let output = cmd.output().unwrap();
    assert!(output.status.success() && output.stderr.is_empty());
    let s = String::from_utf8(output.stdout).unwrap();
    assert!(!s.contains("PRIVATE") && !s.contains(home.to_str().unwrap()));
    s
}

#[test]
fn read_only_overview_and_cli_cover_all_plans() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let empty: Value = serde_json::from_str(&usage(&home, true)).unwrap();
    assert_eq!(empty["subscriptions"].as_array().unwrap().len(), 5);
    assert!(empty["tokens"].is_null() && empty["sessions"].is_null());
    let db = home.join(".local/share/opencode/opencode.db");
    assert!(!db.exists());
    fs::create_dir_all(db.parent().unwrap()).unwrap();
    Connection::open(&db)
        .unwrap()
        .execute_batch(
            r#"
        CREATE TABLE session_v2(agent,model,time_busy,time_idle,idle_outcome,tokens_input,
            tokens_output,tokens_reasoning,tokens_cache_read,tokens_cache_write,title);
        INSERT INTO session_v2 VALUES
        ('other',null,1234,null,null,1,1,1,1,1,'PRIVATE'),
        ('orchestrino-reader','{"providerID":"xai"}',12,null,null,1,2,3,4,5,'PRIVATE'),
        ('neon-panel','{"providerID":"PRIVATE"}',3,6,'PRIVATE',null,2,3,4,5,'PRIVATE');
    "#,
        )
        .unwrap();
    for name in ["opencode", "claude", "codex"] {
        let file = home.join(name);
        fs::write(&file, CLI).unwrap();
        fs::set_permissions(file, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let data: Value = serde_json::from_str(&usage(&home, true)).unwrap();
    assert_eq!(data["steps"], 6);
    assert_eq!(data["tokens"], 400);
    assert_eq!(data["subscriptions"][1]["tokens"], 400);
    let plans = data["subscriptions"].as_array().unwrap();
    for (plan, left) in plans.iter().zip([78., 75., 58.8, 45., 65.]) {
        assert_eq!(plan["windows"][0]["left"], left);
        assert_eq!(plan["windows"][0]["reset"], 4_102_444_800_000i64);
    }
    assert_eq!(
        data["sessions"],
        json!([
            {"name":"grok","role":"Native","start":12,"state":"running","tokens":15},
            {"name":"other","role":"Panel","start":3,"state":"unknown","tokens":null}
        ])
    );
    let text = usage(&home, false)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    for s in [
        "Neon monthly 78%",
        "Codex 5h 75%",
        "Claude 5h 58.8%",
        "Grok weekly 45%",
        "Copilot monthly 65%",
        "reset 2100-01-01 00:00 UTC",
        "openai/gpt-6 400 tokens 6 steps",
    ] {
        assert!(text.contains(s), "{text}");
    }
}

const CLI: &str = r#"#!/bin/sh
set -eu
echo PRIVATE >&2
case "$0 $*" in
    */codex' app-server --stdio '*)
        read -r init
        echo '{"id":1,"result":{}}'
        read -r ack
        read -r limits
        echo '{"id":2,"result":{"rateLimits":{"primary":{"windowDurationMins":300,"usedPercent":25,"resetsAt":4102444800}}}}';;
    */claude' -p --safe-mode '*)
        read -r query
        case "$query" in *get_usage*'"skip_behaviors":true'*) ;; *) exit 3;; esac
        echo PRIVATE
        echo '{"type":"control_response","response":{"request_id":"limits","subtype":"success","response":{"subscription_type":"max","rate_limits_available":true,"rate_limits":{"five_hour":{"utilization_precise":41.2,"resets_at":"2100-01-01T00:00:00Z"}}}}}';;
    */opencode' stats --days 7 --models --cost --json')
        echo '{"steps":6,"tokens":{"input":200,"output":100,"reasoning":60,"cache":{"read":30,"write":10}},"models":[
        {"model":{"providerID":"openai","id":"gpt-6"},"steps":3,"tokens":{"input":100,"output":50,"reasoning":30,"cache":{"read":15,"write":5}}},
        {"model":{"providerID":"openai","id":"gpt-6","variant":"high"},"steps":3,"tokens":{"input":100,"output":50,"reasoning":30,"cache":{"read":15,"write":5}}},
        {"model":{"providerID":"PRIVATE@example.com","id":"/home/PRIVATE"}}]}';;
    */opencode' api POST /api/rpc/orchestrino.lead.limits/read '*)
        echo '{"output":{"neon":[{"left":78,"period":"monthly","reset":4102444800000,"account":"PRIVATE"}]}}';;
    */opencode' api POST /api/rpc/orchestrino.bridge.limits/read '*)
        echo '{"output":{"neon":[{"left":1,"period":"monthly"}],"copilot":[{"left":65,"period":"monthly","reset":4102444800000}],"grok":[{"left":45,"period":"weekly","reset":4102444800000}]}}';;
    *) exit 1;;
esac
"#;
