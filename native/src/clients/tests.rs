use super::*;
use std::{fs, os::unix::fs::PermissionsExt};

// Run a fresh process with test-only PATH and HOME. No ambient account or
// environment mutations, no external tools required beyond the shell.
#[test]
fn fixture_clients() {
    let base = env::temp_dir().canonicalize().unwrap();
    let home = tempfile::tempdir_in(base).unwrap();
    for name in ["claude", "codex", "copilot", "gh", "agy", "grok"] {
        let p = home.path().join(name);
        fs::write(&p, FIXTURE).unwrap();
        fs::set_permissions(p, fs::Permissions::from_mode(0o700)).unwrap();
    }
    for mode in ["normal", "overrides", "invalid-effort", "low"] {
        let mut child = Command::new(env::current_exe().unwrap());
        child
            .args(["--exact", "clients::tests::isolated", "--nocapture"])
            .current_dir(home.path())
            .env_clear()
            .env("HOME", home.path())
            .env("PATH", home.path())
            .env("ORCH_CLIENT_FIXTURE", mode)
            .env("PRIVATE", "SECRET");
        if mode == "overrides" {
            for key in [
                "ANTHROPIC_API_KEY",
                "OPENAI_BASE_URL",
                "GH_TOKEN",
                "XAI_API_KEY",
                "GEMINI_API_KEY",
            ] {
                child.env(key, "SECRET");
            }
        }
        if matches!(mode, "invalid-effort" | "low") {
            child.env("ORCHESTRINO_GROK_EFFORT", mode);
        }
        let out = child.output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(home.path().join(mode).exists());
    }
}

#[test]
fn isolated() {
    let Ok(mode) = env::var("ORCH_CLIENT_FIXTURE") else {
        return;
    };
    assert!(matches!(
        mode.as_str(),
        "normal" | "overrides" | "low" | "invalid-effort"
    ));
    let dir = env::current_dir().unwrap();
    assert_eq!(env::var_os("PATH").unwrap(), dir);
    let until = Instant::now() + Duration::from_secs(20);
    let cancel = AtomicBool::new(false);
    let ids = ["claude-code", "codex", "copilot", "grok", "antigravity"];
    if mode == "invalid-effort" {
        assert!(check("grok", &dir, until, &cancel)
            .unwrap_err()
            .contains("ORCHESTRINO_GROK_EFFORT"));
    } else if mode == "low" {
        assert_eq!(grok_effort().unwrap(), "low");
    } else if mode == "overrides" {
        for id in ids {
            let error = check(id, &dir, until, &cancel).unwrap_err();
            assert!(error.contains("override") && !error.contains("SECRET"));
        }
    } else {
        assert_eq!(codex_limits(until, &cancel).unwrap()["planType"], "plus");
        assert_eq!(
            grok_billing(until, &cancel).unwrap()["subscription_tier"],
            "SuperGrok"
        );
        let files = [json!({"path":"sample.txt","text":"@private"})];
        let invoke = |id: &str| {
            let mut text = String::new();
            let result = run(id, &dir, "SECRET", &files, until, &cancel, |s| {
                text = s.trim().to_owned()
            });
            (result, text)
        };
        for id in ids {
            check(id, &dir, until, &cancel).unwrap();
            let (reply, draft) = invoke(id);
            assert_eq!(reply.unwrap(), "answer", "{id}");
            assert_eq!(draft, "answer", "{id}");
        }
        let runs = || fs::read_to_string("runs").unwrap().lines().count();
        assert_eq!(runs(), 5);
        for profile in fs::read_to_string("profiles").unwrap().lines() {
            assert!(!Path::new(profile).exists())
        }
        // A plan can expire or change after a preview. Never dispatch.
        fs::write("reject", "").unwrap();
        for id in ids {
            let (result, text) = invoke(id);
            assert!(!result.unwrap_err().contains("SECRET") && text.is_empty());
        }
        assert_eq!(runs(), 5);
        fs::remove_file("reject").unwrap();
        fs::write("malformed", "").unwrap();
        for id in ids {
            assert!(!invoke(id).0.unwrap_err().contains("SECRET"));
        }
        assert_eq!(runs(), 10);
    }
    fs::write(mode, "").unwrap();
}

const FIXTURE: &str = r#"#!/bin/sh
set -e
[ -z "$PRIVATE" ]
case "$*" in *SECRET*) exit 20;; esac
case "$0 $*" in
    */claude*'--safe-mode --restricted'*'auth status --json')
        if [ -f reject ]; then echo '{"authMethod":"apiKey"}'
        else echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}'; fi
        exit;;
    */codex' login status') echo 'Logged in using ChatGPT' >&2; exit;;
    */codex' app-server --stdio '*)
        read -r init
        echo '{"id":1,"result":{}}'
        read -r notification
        read -r request
        case "$request" in *account/rateLimits/read*) ;; *) exit 22;; esac
        credits=false
        if [ -f reject ]; then credits=true; fi
        echo '{"id":2,"result":{"rateLimitsByLimitId":{"codex":{"planType":"plus","credits":{"hasCredits":'$credits',"unlimited":false},"primary":{"usedPercent":10}}}}}'
        exit;;
    */copilot*--version) echo "Copilot"; exit;;
    */gh' auth status --active --hostname github.com') echo 'Token: gho_*****' >&2; exit;;
    */gh' api '*'overage_permitted == false'*)
        if [ ! -f reject ]; then echo active; fi
        exit 0;;
    */agy*'login --status') echo "Signed in as example (Google OAuth)."; exit;;
    */agy*models) echo "gemini-4-neon-medium"; exit;;
    */agy*'usage --json')
        fraction=1
        if [ -f reject ]; then fraction=0; fi
        echo '{"status":"SUCCESS","command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"remaining_fraction":'$fraction'}]}]}}}'
        exit;;
    */grok' inspect --json')
        [ "$GROK_DISABLE_API_KEY_AUTH" = 1 ] && [ "$GROK_AUTH_PATH" = "$PATH/.grok/auth.json" ] || exit 1
        echo '{"loginPolicy":{"apiKeyAuthDisabled":true},"hooks":[],"mcpServers":[],"plugins":[]}'
        exit;;
    */grok' models') echo 'You are logged in with grok.com.'; exit;;
    */grok' agent --no-leader stdio')
        read -r init
        echo '{"id":1,"result":{"protocolVersion":1}}'
        read -r billing
        echo '{"id":2,"result":{"subscription_tier":"SuperGrok","config":{"isUnifiedBillingUser":true,"creditUsagePercent":0,"prepaidBalance":{"val":0}}}}'
        read -r topup
        if [ -f reject ]; then echo '{"id":3,"result":{"rule":{"enabled":true}}}'
        else echo '{"id":3,"result":{}}'; fi
        exit;;
esac
echo "$0" >> runs
input=""
while IFS= read -r line || [ -n "$line" ]; do input="$input$line"; done
case "$input" in *SECRET*) ;; *) exit 23;; esac
if [ -f malformed ]; then
    echo SECRET >&2
    case "$0" in */copilot) exit 1;; *) echo "SECRET"; exit;; esac
fi
case "$0" in
    */claude) [ "$input" = SECRET ];;
    *) case "$input" in *sample.txt*) ;; *) exit 24;; esac;;
esac
case "$0 $*" in
    */claude*'--tools Read,Grep,Glob')
        [ "$CLAUDE_CODE_MAX_RETRIES" = 0 ]
        echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"answer"}}}'
        echo '{"type":"result","subtype":"success","is_error":false,"result":" answer "}';;
    */codex' exec '*'--sandbox read-only'*'--no-subagents'*'--model gpt-6.3-astra -')
        echo '{"type":"item.completed","item":{"type":"agent_message","text":"answer"}}'
        echo '{"type":"turn.completed"}';;
    */copilot*'--available-tools=view'*)
        [ "$HOME" != "$PATH" ] && [ "$COPILOT_HOME" = "$HOME" ] || exit 25
        case "$input" in *@*) exit 26;; esac
        echo "$HOME" >> profiles
        echo answer;;
    */grok*'--deny *'*'--no-subagents'*'--reasoning-effort medium '*)
        [ "$HOME" != "$PATH" ]
        echo "$HOME" >> profiles
        echo '{"type":"text","data":"an"}'
        echo '{"type":"text","data":"swer"}'
        echo '{"type":"end","stopReason":"end_turn"}';;
    */agy*'"useG1Credits":false'*'--mode plan'*)
        echo '{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"answer"}}'
        echo '{"event":"result","result":{"status":"SUCCESS","response":"answer"}}';;
    *) exit 27;;
esac
"#;
