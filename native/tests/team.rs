//! Exercise the packaged CLI, real subscription guard and journal using only
//! trusted test adapters. No user credentials or provider CLIs on this PATH.
#![cfg(unix)]

use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::{symlink, PermissionsExt},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tempfile::{tempdir, TempDir};

const SWARM: &str = "Have local-a lead a native swarm with local-a and local-b to check the parser";
const ARENA: &str = "Have local-b lead a native arena with local-a and local-b to check the parser";

const WORKER: &str = r#"#!/usr/bin/env node
const fs = require('node:fs')
const id = require('node:path').basename(__filename)
const home = process.env.HOME
const flag = key => fs.existsSync(home + '/' + key)
if (process.argv[2] === 'check') {
  if (flag('files') && !flag('checked-'+id)) {
    const root = home + '/.local/share/orchestrino/briefs/'
    if (fs.readdirSync(root).some(d => fs.existsSync(root+d+'/inputs'))) process.exit(11)
    fs.writeFileSync(home+'/checked-'+id, '')
  }
  console.log(JSON.stringify({readOnly:true,subscription:true,apiFallback:flag('block-'+id)}))
  process.exit(0)
}
if (process.argv[2] !== 'run') process.exit(2)
const input = fs.readFileSync(0,'utf8')
const phase = input.match(/Phase: (plan|work|synthesize)/)?.[1] || (flag('host') ? 'work' : 'unknown')
fs.appendFileSync(home+'/calls',id+' '+phase+'\n')
if (phase === 'plan') {
  if (flag('invalid')) console.log('{"assignments":[{"id":"uninvited","task":"take over"}]}')
  else if (flag('arena')) console.log('{"criteria":["correctness","coverage"]}')
  else console.log('{"assignments":[{"id":"local-a","task":"test lexer"},{"id":"local-b","task":"test parser"}]}')
} else if (phase === 'work') {
  if (flag('block-runtime-'+id)) process.exit(9)
  if (!flag('host') && !input.includes(flag('arena') ? 'correctness' : id === 'local-a' ? 'test lexer' : 'test parser')) process.exit(7)
  if (flag('wait')) setTimeout(()=>process.exit(8),6000)
  if (flag('files') && fs.readFileSync('inputs/example.txt','utf8') !== 'source-marker') process.exit(3)
  console.log(id === 'local-a' ? 'first result' : 'second result')
} else if (phase === 'synthesize') {
  if (flag('arena') && /local-[ab]/.test(input)) process.exit(10)
  if (!input.includes('first result')) process.exit(4)
  if (!flag('block-runtime-local-b') && !input.includes('second result')) process.exit(5)
  console.log('decision by '+id)
} else process.exit(6)
"#;

struct Fixture(TempDir);

impl Fixture {
    fn new() -> Self {
        let home = tempdir().unwrap();
        let node = std::env::split_paths(&std::env::var_os("PATH").unwrap())
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join("node"))
            .find(|p| p.is_file())
            .unwrap();
        let dir = home.path().join(".config/orchestrino/harnesses");
        fs::create_dir_all(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        let bin = home.path().join("bin");
        fs::create_dir(&bin).unwrap();
        symlink(node, bin.join("node")).unwrap();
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
fn host_led_rust_and_node_runs_have_identical_board_reports() {
    let fx = Fixture::new();
    fx.flag("host");
    let request = "Run a native swarm with local-a and local-b to check the parser";
    fx.cli("run", request, true);
    let home = fx.0.path();
    let compare = r#"
        import assert from "node:assert/strict"
        import {handle} from "../bridge/index.mjs"
        import {reports} from "../board/reports.mjs"
        await handle("orchestrino_run", {request:process.argv[1]}, new AbortController().signal)
        const read = reports()
        const runs = await read()
        assert.equal(runs.length, 2)
        const [a,b] = await Promise.all(runs.map(r => read(r.id)))
        assert.equal(a.status, "completed")
        assert.equal(a.status,b.status)
        assert.deepEqual(a.workers,b.workers)
    "#;
    let result = Command::new(home.join("bin/node"))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env_clear()
        .env("PATH", home.join("bin"))
        .env("HOME", home)
        .args(["--input-type=module", "-e", compare, request])
        .status()
        .unwrap();
    assert!(result.success());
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
    let run = |op: &str| fx.cli(op, request, true);
    let preview = run("preview");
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
