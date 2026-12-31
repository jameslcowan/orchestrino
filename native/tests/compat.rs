#![cfg(unix)]
use std::{fs, os::unix::fs::PermissionsExt, process::Command};

#[test]
fn compat_inspects_help_only_and_keeps_raw_output_private() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("codex");
    fs::write(
        &bin,
        r#"#!/bin/sh
[ "$*" = 'exec --help' ] && [ "$HOME" != "$PATH" ] && [ -z "$OPENAI_API_KEY" ] || exit 1
echo 'private --sandbox-extra --ignore-user-config --no-read-memories --no-subagents' >&2
"#,
    )
    .unwrap();
    fs::set_permissions(bin, fs::Permissions::from_mode(0o700)).unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_orchestrino"))
        .env_clear()
        .env("PATH", dir.path())
        .env("HOME", dir.path())
        .env("OPENAI_API_KEY", "fixture")
        .args(["doctor", "--compat"])
        .output()
        .unwrap();
    let text = String::from_utf8(out.stdout).unwrap();
    assert!(out.status.success());
    assert!(
        text.contains("Codex · unverified · help omits --sandbox\n"),
        "{text}"
    );
    assert!(text.contains("OpenCode · not found"));
    assert!(!text.contains("private"));
}
