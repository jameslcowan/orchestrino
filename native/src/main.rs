//! Orchestrino's native runtime. Resolve trusted package files beside the
//! executable, never via a project path supplied by the calling client.
mod board;
mod engine;
mod journal;
mod mcp;
mod policy;
mod process;
use serde_json::{json, Value};
use std::{
    env,
    path::PathBuf,
    process::{Command, ExitCode},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

type Outcome<T> = Result<T, String>;

fn root() -> Outcome<PathBuf> {
    let exe = env::current_exe().map_err(|_| "Cannot locate executable.")?;
    let base = exe.parent().ok_or("Cannot locate package.")?;
    if base.join("native/adapter.mjs").is_file() {
        return Ok(base.to_owned());
    }
    // Source builds live in <repo>/native/target/{debug,release}.
    if let Some(native) = base
        .parent()
        .filter(|p| p.ends_with("target"))
        .and_then(|p| p.parent())
    {
        if native.ends_with("native") && native.join("adapter.mjs").is_file() {
            return Ok(native.parent().unwrap().to_owned());
        }
    }
    Err("Missing native/adapter.mjs. After an upgrade, fully quit and reopen your MCP client. For 0.6, keep the executable beside the native, bridge and board directories.".into())
}
fn node() -> Outcome<PathBuf> {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|d| d.is_absolute())
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
        .ok_or("Install Node.js 24+ to run the client adapters.".into())
}
fn adapter() -> Outcome<Command> {
    let mut command = Command::new(node()?);
    command.arg(root()?.join("native/adapter.mjs"));
    Ok(command)
}
fn rpc(message: Value, until: Instant, cancel: &AtomicBool) -> Outcome<Value> {
    let raw = process::run(
        &mut adapter()?,
        &serde_json::to_vec(&message).unwrap(),
        until,
        cancel,
    )?;
    let mut event: Value = serde_json::from_slice(&raw).map_err(|_| "Invalid adapter reply.")?;
    if let Some(error) = event["error"].as_str() {
        return Err(error.to_owned());
    }
    event
        .get_mut("value")
        .map(Value::take)
        .ok_or("Missing adapter reply.".into())
}

fn handle(name: &str, args: &Value, cancel: &AtomicBool) -> Outcome<String> {
    engine::route(name, args, cancel)
}
fn cli(args: &[String]) -> Outcome<String> {
    let (op, rest) = args
        .split_first()
        .map(|(s, r)| (s.as_str(), r))
        .unwrap_or(("help", &[]));
    let cancel = AtomicBool::new(false);
    match op {
        "board" => board::run(rest).map(|_|String::new()),
        "pair" | "remote" if rest.is_empty()=> board::run(args).map(|_|String::new()),
        "mcp" if rest.is_empty() => mcp::serve().map(|_|String::new()),
        "--version" | "-V" => Ok(env!("CARGO_PKG_VERSION").into()),
        "--help" | "-h" | "help" => {
            Ok("orchestrino mcp | harnesses | lead [id|host] | preview REQUEST | run REQUEST\n            swarm TASK | arena TASK | team OPTIONS | usage | status | doctor | setup | connect\n            board [--runner] [--tailscale] | pair | remote".into())
        }
        "usage" => rpc(
            json!({"action":"usage"}),
            Instant::now() + Duration::from_secs(45),
            &cancel,
        )?
        .as_str()
        .map(str::to_owned)
        .ok_or("Invalid usage response.".into()),
        "harnesses"=>handle("orchestrino_status",&json!({"native":true}),&cancel),
        "lead"=>engine::lead(rest,&cancel),
        "team"=>handle("orchestrino_team",&json!({"request":format!("/team {}",rest.join(" "))}),&cancel),
        "run"|"preview"|"swarm"|"arena"=>{
            let request=match op{
                "swarm"|"arena"=>format!("Run a native {op} {}",rest.join(" ")),
                _=>rest.join(" ")
            };
            handle("orchestrino_run",&json!({"request":request,"dryRun":op=="preview"}),&cancel)
        }
        "setup" | "doctor" | "connect" | "status" => {
            let status = Command::new(node()?)
                .arg(root()?.join("bridge/index.mjs"))
                .arg(op)
                .args(rest)
                .status()
                .map_err(|_| "Cannot start the client bridge.")?;
            if !status.success() {
                return Err("Client command failed.".into());
            }
            Ok(String::new())
        }
        _ => Err("Unknown command. Run orchestrino --help.".into()),
    }
}
fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    if !matches!(
        args.first().map(String::as_str),
        Some("setup" | "doctor" | "connect" | "status" | "mcp")
    ) {
        process::install_signals();
    }
    match cli(&args) {
        Ok(s) => {
            if !s.is_empty() {
                println!("{s}")
            }
            ExitCode::SUCCESS
        }
        Err(s) => {
            eprintln!("{s}");
            ExitCode::FAILURE
        }
    }
}
