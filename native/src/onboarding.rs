//! First-run previews only inspect known clients. An actual review or login
//! always requires a separate user action.
mod compat;
use crate::{
    engine, journal, models, process, program, request,
    workers::{self, BUILTINS},
    Outcome,
};
use serde_json::json;
use std::{
    env,
    io::{self, IsTerminal, Write},
    process::Command,
    sync::atomic::AtomicBool,
    thread,
    time::{Duration, Instant},
};
fn interactive() -> bool {
    io::stdin().is_terminal() && io::stdout().is_terminal()
}
fn ask(msg: &str) -> Outcome<String> {
    print!("{msg} ");
    io::stdout()
        .flush()
        .map_err(|_| "Cannot display question.")?;
    let mut line = String::new();
    io::stdin()
        .read_line(&mut line)
        .map_err(|_| "Input unavailable.")?;
    Ok(line.trim().into())
}
fn doctor(cancel: &AtomicBool) -> Outcome<Vec<String>> {
    let home = env::home_dir().ok_or("No home.")?;
    let app = home.join(".local/share/orchestrino/app");
    let mut lines = vec![];
    let check = |cmd: &mut Command| {
        process::run(
            cmd.current_dir(&home),
            &[],
            Instant::now() + Duration::from_secs(5),
            cancel,
        )
    };
    if app.join(".files").is_file() {
        lines.push(
            if program("sha256sum")
                .and_then(|p| {
                    check(
                        Command::new(p)
                            .args(["--check", "--status"])
                            .arg(app.join(".files")),
                    )
                })
                .is_ok()
            {
                "Installed files verified."
            } else {
                "Cannot verify installed files. Review local edits before repair."
            }
            .into(),
        );
    } else {
        lines.push("No managed installation found. Portable builds can run directly.".into())
    }
    for id in ["claude", "codex"] {
        if let Ok(path) = program(id) {
            let result =
                check(Command::new(path).args(["mcp", "get", "orchestrino"])).unwrap_or_default();
            let text = String::from_utf8_lossy(&result);
            let registered = [
                app.join("orchestrino"),
                env::current_exe().map_err(|_| "Missing executable.")?,
            ]
            .iter()
            .any(|p| text.contains(p.to_string_lossy().as_ref()));
            lines.push(if registered {
                format!("{id} · host registered")
            } else {
                format!("{id} · check registration with {id} mcp get orchestrino")
            })
        }
    }
    if program("opencode").is_ok() {
        let config = env::var_os("OPENCODE_CONFIG_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                env::var_os("XDG_CONFIG_HOME")
                    .map(std::path::PathBuf::from)
                    .unwrap_or(home.join(".config"))
                    .join("opencode")
            });
        lines.push(
            if config.join("plugins/lead.js").is_file() {
                "OpenCode lead plugin found. Check /leads."
            } else {
                "Optional OpenCode plugin · bash setup.sh --opencode"
            }
            .into(),
        )
    }
    Ok(lines)
}
fn connect(mut input: String) -> Outcome<String> {
    if input.is_empty() {
        let menu = BUILTINS
            .iter()
            .enumerate()
            .map(|(i, (id, name, bin, ..))| {
                format!(
                    "{}. {name} · {}",
                    i + 1,
                    if program(bin).is_ok() {
                        format!("orchestrino connect {id}")
                    } else {
                        format!("install {bin} first")
                    }
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        if !interactive() {
            return Ok(menu);
        }
        println!("{menu}");
        input = ask("Choose a number or press Enter to skip.")?;
        if input.is_empty() {
            return Ok(input);
        }
    }
    let alias = request::alias(&input);
    let &(_, name, bin, plan, login) = BUILTINS
        .iter()
        .enumerate()
        .find(|(i, (id, _, bin, ..))| alias == *id || alias == *bin || alias == (i + 1).to_string())
        .map(|(_, c)| c)
        .ok_or("Unknown client. Run orchestrino connect to see the list.")?;
    program(bin)?;
    let info = format!("{name} · {plan}\nSign in through {login}");
    if !interactive() {
        return Ok(info);
    }
    println!("{info}");
    if !matches!(
        ask("Launch sign-in? [y/N]")?.to_lowercase().as_str(),
        "y" | "yes"
    ) {
        return Ok("Skipped.".into());
    }
    let mut parts = login.split_whitespace();
    let command = program(parts.next().unwrap())?;
    if Command::new(command)
        .args(parts)
        .current_dir(env::home_dir().ok_or("No home.")?)
        .status()
        .is_ok_and(|s| s.success())
    {
        Ok("Run orchestrino doctor to check the connection.".into())
    } else {
        Err("Sign-in did not finish.".into())
    }
}
fn preview(i: usize) -> String {
    let (_, name, _, plan, _) = BUILTINS[i];
    format!("Preview · one {name} worker · {plan}\n{}\nOnly this example is sent. No project files or chat history. No worker has run.\nA review uses plan allowance. No API-key fallback. Provider overages may apply.",request::SAMPLE)
}
pub fn command(op: &str, args: &[String], cancel: &AtomicBool) -> Outcome<String> {
    if op == "doctor" && args == ["--compat"] {
        return compat::inspect(cancel);
    }
    if op == "connect" {
        return connect(args.join(" "));
    }
    let json = op == "setup" && args == ["--json"];
    if !args.is_empty() && !json {
        return Err(format!("Try orchestrino {op} without options."));
    }
    let mut lines = if op == "doctor" {
        doctor(cancel)?
    } else {
        vec!["Orchestrino · first review".into()]
    };
    let tmp =
        tempfile::tempdir_in(journal::folder("briefs")?).map_err(|_| "Cannot check workers.")?;
    let dir = tmp.path();
    let end = Instant::now() + Duration::from_secs(15);
    let mut ready = vec![];
    let mut blocked = vec![];
    thread::scope(|scope| {
        let jobs = BUILTINS
            .iter()
            .enumerate()
            .filter(|(_, (_, _, bin, ..))| program(bin).is_ok())
            .map(|(i, &(id, ..))| (i, scope.spawn(move || workers::check(id, dir, end, cancel))))
            .collect::<Vec<_>>();
        for (i, job) in jobs {
            match job
                .join()
                .unwrap_or_else(|_| Err("Check unavailable.".into()))
            {
                Ok(()) => ready.push(i),
                Err(e) => blocked.push(format!("{} · {e}", BUILTINS[i].1)),
            }
        }
    });
    if program("opencode").is_ok() {
        models::release(dir)
    }
    if ready.is_empty() || op == "doctor" {
        lines.extend(blocked)
    }
    let Some(&first) = ready.first() else {
        lines.push("No verified worker yet. No model calls.\nNext · run orchestrino connect, then orchestrino doctor.".into());
        let message = lines.join("\n");
        return Ok(if json {
            json!({"message":message}).to_string()
        } else {
            message
        });
    };
    let label = BUILTINS[first].1;
    if json {
        return Ok(
            json!({"worker":label,"request":request::sample(label),"message":preview(first)})
                .to_string(),
        );
    }
    let names = ready.iter().map(|&i| BUILTINS[i].1).collect::<Vec<_>>();
    lines.push(format!("Ready · {}", names.join(", ")));
    if names.contains(&"OpenCode") && names.contains(&"Antigravity") {
        lines.push("OpenCode and Antigravity may share a Google allowance.".into())
    }
    let info = lines.join("\n");
    if op == "doctor" {
        return Ok(format!(
            "{info}\nNext · orchestrino setup for a guided preview."
        ));
    }
    if op == "walkthrough" {
        return Ok(format!(
            "{info}\n{}\nOnly after explicit approval, run this sample once.\n{}",
            preview(first),
            request::sample(label)
        ));
    }
    if !interactive() {
        return Ok(format!(
            "{info}\n{}\nOpen a terminal and run orchestrino setup to continue.",
            preview(first)
        ));
    }
    println!("{info}");
    let skipped = "No worker called. Resume with orchestrino setup.";
    let mut choice = first;
    if names.len() > 1 {
        for (i, name) in names.iter().enumerate() {
            println!("{}. {name}", i + 1)
        }
        let answer = ask("Reviewer number [1] or q to skip")?;
        if answer.eq_ignore_ascii_case("q") {
            return Ok(skipped.into());
        }
        if !answer.is_empty() {
            choice = *answer
                .parse::<usize>()
                .ok()
                .and_then(|n| n.checked_sub(1))
                .and_then(|n| ready.get(n))
                .ok_or("Choose a listed number.")?
        }
    }
    println!("{}", preview(choice));
    if ask("Type run to send the sample or press Enter to finish.")? != "run" {
        return Ok(skipped.into());
    }
    engine::route(
        "orchestrino_run",
        &json!({"request":request::sample(BUILTINS[choice].1),"label":"First review · booking time"}),
        cancel,
    )
}
