//! Exercise the packaged CLI, real subscription guard and journal using only
//! trusted test adapters. No user credentials or provider CLIs on this PATH.
#![cfg(unix)]

use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::PermissionsExt,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tempfile::{tempdir, TempDir};

const SWARM: &str = "Have local-a lead a native swarm with local-a and local-b to check the parser";
const ARENA: &str = "Have local-b lead a native arena with local-a and local-b to check the parser";

const WORKER: &str = r#"#!/bin/sh
set -eu
id=${0##*/}
flag(){ test -f "$HOME/$1"; }
if flag track; then
  echo enter >>"$HOME/active"
  trap 'echo leave >>"$HOME/active"' EXIT
  /bin/sleep 0.05
fi
if [ "$1" = check ]; then
  if flag files && ! flag "checked-$id"; then
    for input in "$HOME"/.local/share/orchestrino/briefs/*/inputs; do [ ! -e "$input" ] || exit 11; done
    : >"$HOME/checked-$id"
  fi
  api=false
  if flag "block-$id"; then api=true; fi
  printf '{"readOnly":true,"subscription":true,"apiFallback":%s}\n' "$api"
  exit
fi
[ "$1" = run ] || exit 2
input=$(/bin/cat)
case "$input" in
  "Phase: plan"*) phase=plan ;;
  "Phase: work"*) phase=work ;;
  "Phase: synthesize"*) phase=synthesize ;;
  *) exit 6 ;;
esac
echo "$id $phase" >>"$HOME/calls"
contains(){ case "$input" in *"$1"*) return 0;; *) return 1;; esac; }
case $phase in
  plan)
    if flag invalid; then echo '{"assignments":[{"id":"uninvited","task":"take over"}]}'
    elif flag arena; then echo '{"criteria":["correctness","coverage"]}'
    else echo '{"assignments":[{"id":"local-a","task":"test lexer"},{"id":"local-b","task":"test parser"}]}'; fi ;;
  work)
    if flag "block-runtime-$id"; then exit 9; fi
    if ! flag host; then
      if flag arena; then contains correctness
      elif [ "$id" = local-a ]; then contains 'test lexer'
      else contains 'test parser'; fi
    fi
    if flag wait; then /bin/sleep 6; exit 8; fi
    if flag files; then test "$(/bin/cat inputs/example.txt)" = source-marker; fi
    if [ "$id" = local-a ]; then echo 'first result'; else echo 'second result'; fi ;;
  synthesize)
    if flag arena && contains local-; then exit 10; fi
    contains 'first result'
    flag block-runtime-local-b || contains 'second result'
    echo "decision by $id" ;;
esac
"#;

struct Fixture(TempDir);

impl Fixture {
    fn new() -> Self {
        let home = tempdir().unwrap();
        let dir = home.path().join(".config/orchestrino/harnesses");
        fs::create_dir_all(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        let bin = home.path().join("bin");
        fs::create_dir(&bin).unwrap();

        for name in [
            "local-a", "local-b", "local-c", "local-d", "local-e", "local-f",
        ] {
            let file = dir.join(name);
            fs::write(&file, WORKER).unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
        }
        Self(home)
    }

    fn flag(&self, name: &str) {
        fs::write(self.0.path().join(name), "").unwrap();
    }

    fn calls(&self) -> String {
        fs::read_to_string(self.0.path().join("calls")).unwrap_or_default()
    }

    fn command(&self, op: &str) -> Command {
        let home = self.0.path();
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_orchestrino"));
        cmd.env_clear()
            .env("HOME", home)
            .env("PATH", home.join("bin"))
            .current_dir(home)
            .arg(op);
        cmd
    }

    fn cli(&self, op: &str, request: &str, ok: bool) -> String {
        let out = self.command(op).arg(request).output().unwrap();
        assert_eq!(out.status.success(), ok, "{out:?}");
        String::from_utf8(out.stdout).unwrap()
    }

    fn journal(&self) -> Value {
        let runs = self.0.path().join(".local/share/orchestrino/runs");
        let files: Vec<_> = fs::read_dir(runs)
            .unwrap()
            .map(|f| f.unwrap().path())
            .collect();
        assert_eq!(files.len(), 1);
        let path = &files[0];
        assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o077, 0);
        let text = fs::read_to_string(path).unwrap();
        for secret in [
            "check the parser",
            "source-marker",
            "context-marker",
            "Phase: ",
        ] {
            assert!(!text.contains(secret));
        }
        let log: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            log["id"].as_str(),
            path.file_stem().and_then(|s| s.to_str())
        );
        log
    }
}

#[test]
fn host_led_run_preserves_v06_report_fields_without_node() {
    let fx = Fixture::new();
    fx.flag("host");
    let request = "Run a native swarm with local-a and local-b to check the parser";
    fx.cli("run", request, true);
    let log = fx.journal();
    assert_eq!(log["status"], "completed");
    let reports = log["workers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| json!([w["name"], w["status"], w["text"], w["error"]]))
        .collect::<Vec<_>>();
    assert_eq!(
        json!(reports),
        json!([
            ["local-a", "completed", "first result", ""],
            ["local-b", "completed", "second result", ""]
        ])
    );
}

#[test]
fn clean_home_setup_never_executes_third_party_adapters() {
    let fx = Fixture::new();
    let text = fx.cli("setup", "--json", true);
    let preview: Value = serde_json::from_str(&text).unwrap();
    assert!(preview.get("request").is_none());
    assert!(preview["message"]
        .as_str()
        .unwrap()
        .contains("No verified worker"));
    assert!(fx.calls().is_empty());
}

#[test]
fn preview_runs_no_models_and_one_lead_can_also_work() {
    let fx = Fixture::new();
    let preview = fx.cli("preview", SWARM, true);
    assert!(preview.contains("local-a leads") && preview.contains("local-b"));
    assert!(fx.calls().is_empty());
    let report = fx.cli("run", SWARM, true);
    assert!(report.contains("completed") && report.contains("decision by local-a"));
    let trace = fx.calls();
    assert_eq!(trace.lines().count(), 4);
    assert_eq!(trace.lines().next(), Some("local-a plan"));
    assert!(trace.contains("local-a work") && trace.contains("local-b work"));
    assert_eq!(trace.lines().last(), Some("local-a synthesize"));
    assert_eq!(fx.journal()["status"], "completed");
}

#[test]
fn six_reviewers_include_the_lead_and_only_dispatch_after_preview() {
    let fx = Fixture::new();
    fx.flag("arena");
    let request = "Have local-a lead a native arena with local-a, local-b, local-c, local-d, local-e and local-f to check a secret";
    fx.flag("track");
    let run = |op: &str| {
        let out = fx
            .command(op)
            .env("ORCHESTRINO_MAX_PROCESSES", "3")
            .arg(request)
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        String::from_utf8(out.stdout).unwrap()
    };
    let preview = run("preview");
    assert!(preview.contains("Client slots · 3 shared · workers queue when full"));
    assert!(preview.contains("local-a + local-b + local-c + local-d + local-e + local-f"));
    assert!(preview.contains("Planned Orchestrino calls · 8 · one read-only proposal per worker"));
    assert!(preview.contains("local-a plans and judges (also a worker)"));
    assert!(preview.contains("No API-key fallback for built-ins"));
    assert!(!preview.contains("secret"));
    assert!(fx.calls().is_empty());
    assert!(run("run").contains("decision by local-a"));
    let trace = fx.calls();
    assert_eq!(trace.lines().count(), 8);
    assert_eq!(trace.lines().next(), Some("local-a plan"));
    assert_eq!(trace.lines().last(), Some("local-a synthesize"));
    for suffix in 'a'..='f' {
        assert!(trace.contains(&format!("local-{suffix} work")));
    }
    let mut active = 0;
    for event in fs::read_to_string(fx.0.path().join("active"))
        .unwrap()
        .lines()
    {
        active += if event == "enter" { 1 } else { -1 };
        assert!((0..=3).contains(&active));
    }
    assert_eq!(active, 0);
    fx.flag("block-local-f");
    fx.cli("run", request, false);
    assert_eq!(fx.calls(), trace);
}

#[test]
fn another_harness_can_judge_a_native_arena() {
    let fx = Fixture::new();
    fx.flag("arena");
    assert!(fx.cli("run", ARENA, true).contains("decision by local-b"));
    assert_eq!(fx.calls().lines().next(), Some("local-b plan"));
    assert_eq!(fx.journal()["workflow"], "arena");
}

#[test]
fn blocked_lead_or_worker_stops_before_first_dispatch() {
    for flag in ["block-local-c", "block-local-b"] {
        let fx = Fixture::new();
        fx.flag(flag);
        fx.cli("run", &SWARM.replacen("local-a", "local-c", 1), false);
        assert!(fx.calls().is_empty());
    }
}

#[test]
fn saved_lead_can_be_overridden_once_and_reset() {
    let fx = Fixture::new();
    let task = "Run a native swarm with local-a to check the parser";
    fx.cli("lead", "local-c", true);
    assert!(fx.cli("preview", SWARM, true).contains("local-a leads"));
    fx.flag("block-local-b");
    fx.cli("lead", "local-b", false);
    assert!(fx.cli("preview", task, true).contains("local-c leads"));
    fx.cli("lead", "host", true);
    assert!(fx.cli("preview", task, true).contains("host leads"));
    assert!(fx.calls().is_empty());
}

#[test]
fn uninvited_assignment_cannot_change_the_roster() {
    let fx = Fixture::new();
    fx.flag("invalid");
    fx.cli("run", SWARM, false);
    assert_eq!(fx.calls(), "local-a plan\n");
}

#[test]
fn failed_worker_keeps_its_siblings_report() {
    let fx = Fixture::new();
    fx.flag("block-runtime-local-b");
    assert!(fx.cli("run", SWARM, true).contains("partial"));
    let log = fx.journal();
    assert_eq!(log["status"], "partial");
    assert!(log["workers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["text"] == "first result"));
}

#[test]
fn interrupt_during_work_never_starts_synthesis() {
    let fx = Fixture::new();
    fx.flag("wait");
    let mut child = fx
        .command("run")
        .arg(SWARM)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let start = Instant::now();
    while !fx.calls().contains(" work") {
        assert!(child.try_wait().unwrap().is_none());
        assert!(start.elapsed() < Duration::from_secs(12));
        thread::sleep(Duration::from_millis(20));
    }
    // This is our unreaped child.
    assert_eq!(unsafe { libc::kill(child.id() as i32, libc::SIGINT) }, 0);
    child.wait().unwrap();
    assert!(!fx.calls().contains("synthesize"));
    assert_eq!(fx.journal()["status"], "cancelled");
}

#[test]
fn mcp_lead_can_use_staged_files_and_journal_omits_them() {
    let fx = Fixture::new();
    fx.flag("files");
    let args = json!({"request":"Run a native swarm with local-a and local-b to check the parser",
        "nativeLead":"local-b","context":"context-marker","files":[{"path":"example.txt","text":"source-marker"}]});
    let mut preview = args.clone();
    preview["dryRun"] = json!(true);
    preview["files"]
        .as_array_mut()
        .unwrap()
        .push(json!({"path":"hidden.txt","text":"é"}));
    let mut child = fx
        .command("mcp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut replies = BufReader::new(child.stdout.take().unwrap()).lines();
    for (id, method, params) in [
        (1, "initialize", json!({})),
        (
            2,
            "tools/call",
            json!({"name":"orchestrino_run","arguments":preview}),
        ),
        (
            3,
            "tools/call",
            json!({"name":"orchestrino_run","arguments":args}),
        ),
    ] {
        writeln!(
            input,
            "{}",
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
        )
        .unwrap();
        let msg: Value = serde_json::from_str(&replies.next().unwrap().unwrap()).unwrap();
        assert_eq!(msg["id"], id);
        if id == 2 {
            let text = msg["result"]["content"][0]["text"].as_str().unwrap();
            assert!(text
                .contains("Planned Orchestrino calls · 4 · one read-only assignment per worker"));
            assert!(text.contains("context included · excerpts 2 (15 bytes)"));
            for secret in [
                "example.txt",
                "hidden.txt",
                "source-marker",
                "context-marker",
                "check the parser",
            ] {
                assert!(!text.contains(secret));
            }
            assert!(fx.calls().is_empty());
            // Require the run to preflight with no excerpts on disk too.
            for id in ["local-a", "local-b"] {
                fs::remove_file(fx.0.path().join(format!("checked-{id}"))).unwrap();
            }
        }
        if id == 3 {
            assert_eq!(msg["result"]["isError"], false, "{msg}");
            assert!(msg["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("decision by local-b"));
        }
    }
    drop(input);
    assert!(child.wait().unwrap().success());
    let briefs = fx.0.path().join(".local/share/orchestrino/briefs");
    assert_eq!(fs::read_dir(briefs).unwrap().count(), 0);
    assert_eq!(fx.journal()["status"], "completed");
}

#[test]
fn no_arena_judgment_with_only_one_proposal() {
    let fx = Fixture::new();
    fx.flag("arena");
    fx.cli(
        "run",
        "Have local-a lead a native arena with local-b to compare",
        false,
    );
    assert!(fx.calls().is_empty());
    fx.flag("block-runtime-local-b");
    assert!(fx.cli("run", ARENA, true).contains("partial"));
    assert!(!fx.calls().contains("synthesize"));
}

#[test]
fn independent_hosts_share_slots_and_waiting_can_resume() {
    let fx = Fixture::new();
    let run = |op: &str| {
        let mut cmd = fx.command(op);
        cmd.env("ORCHESTRINO_MAX_PROCESSES", "1");
        cmd
    };
    let status = || String::from_utf8(run("resources").output().unwrap().stdout).unwrap();
    assert!(status().contains("0/1"));
    let lock = fs::File::open(fx.0.path().join(".local/share/orchestrino/slots/0")).unwrap();
    lock.try_lock().unwrap();
    assert!(status().contains("1/1"));
    let mut child = run("preview")
        .arg(SWARM)
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    thread::sleep(Duration::from_millis(160));
    assert!(child.try_wait().unwrap().is_none());
    drop(lock);
    assert!(child.wait().unwrap().success());
    assert!(fx.calls().is_empty());
    assert!(status().contains("0/1"));
    assert!(!fx
        .command("resources")
        .env("ORCHESTRINO_MAX_PROCESSES", "0")
        .output()
        .unwrap()
        .status
        .success());
}

#[cfg(target_os = "linux")]
#[test]
fn low_headroom_blocks_work_before_dispatch() {
    let fx = Fixture::new();
    let result = fx
        .command("run")
        .arg(SWARM)
        .env("ORCHESTRINO_RESERVE_MIB", "1048576")
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("Low memory"));
    assert!(fx.calls().is_empty());
}

#[cfg(target_os = "linux")]
#[test]
fn guard_does_not_run_arbitrary_commands_or_fall_back_when_missing() {
    let fx = Fixture::new();
    for op in ["guard", "bash", "resources"] {
        let result = fx.command("guard").arg(op).output().unwrap();
        assert!(!result.status.success());
    }
    assert!(fx.calls().is_empty())
}
