//! CLI, MCP server and private board share a single subscription-checked engine.
mod board;
mod clients;
mod engine;
mod journal;
mod launch;
mod mcp;
mod models;
mod onboarding;
mod policy;
mod process;
mod program;
mod request;
mod resources;
mod usage;
mod workers;
use program::program;
#[cfg(unix)]
mod push;
use serde_json::{json, Value};
use std::{env, process::ExitCode, sync::atomic::AtomicBool};
type Outcome<T> = Result<T, String>;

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
        "guard"=>resources::guard(rest),
        "resources" if rest.is_empty()=>resources::status(),
        "open"|"url"=>launch::command(op=="open",rest),
        "board" => board::run(rest).map(|_|String::new()),
        "pair" | "remote" if rest.is_empty()=> board::run(args).map(|_|String::new()),
        "mcp" if rest.is_empty() => mcp::serve().map(|_|String::new()),
        "--version" | "-V" => Ok(env!("CARGO_PKG_VERSION").into()),
        "--help" | "-h" | "help" => {
            Ok("orchestrino mcp | harnesses | lead [id|host] | preview REQUEST | run REQUEST\n            swarm TASK | arena TASK | team OPTIONS | usage | resources | status | doctor [--compat] | setup | connect\n            board [--runner] [--tailscale] | pair | remote\n            open | url [--remote] [--usage] | guard COMMAND (Linux)".into())
        }
        "usage" if rest.is_empty() => Ok(usage::snapshot()),
        "usage" if rest==["--json"]=>Ok(usage::overview().to_string()),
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
        "setup"|"doctor"|"connect"=>onboarding::command(op,rest,&cancel),
        "status" if rest.is_empty()=>handle("orchestrino_status",&json!({}),&cancel),
        _ => Err("Unknown command. Run orchestrino --help.".into()),
    }
}
fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    #[cfg(target_os = "linux")]
    if let Err(error) = resources::configure(&args) {
        eprintln!("{error}");
        return ExitCode::FAILURE;
    }
    if !matches!(
        args.first().map(String::as_str),
        Some("setup" | "connect" | "mcp")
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
