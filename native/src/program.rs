//! Resolve only installed clients. Never search the repository or a relative
//! PATH entry. Prefer the native executable shipped by npm over its JS shim.
use crate::Outcome;
use std::{
    env, fs,
    path::{Path, PathBuf},
};

fn executable(path: &Path) -> bool {
    let Ok(meta) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    meta.is_file()
}
fn bundled(name: &str, shim: &Path) -> Option<PathBuf> {
    if !matches!(name, "codex" | "copilot") {
        return None;
    }
    let os = match env::consts::OS {
        "linux" => "linux",
        "windows" => "win32",
        "macos" => "darwin",
        _ => return None,
    };
    let arch = match env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return None,
    };
    let target = match os {
        "linux" => "unknown-linux-musl",
        "win32" => "pc-windows-msvc",
        _ => "apple-darwin",
    };
    let kind = if name == "codex" {
        "@openai/codex"
    } else {
        "@github/copilot"
    };
    let real = fs::canonicalize(shim).ok()?;
    let package = if real.ends_with("bin/codex.js") {
        real.parent()?.parent()?.to_owned()
    } else if real.ends_with("npm-loader.js") {
        real.parent()?.to_owned()
    } else if cfg!(windows) && real.extension()?.eq_ignore_ascii_case("cmd") {
        real.parent()?.join("node_modules").join(kind)
    } else {
        return None;
    };
    if !package.ends_with(kind) {
        return None;
    }
    let mut suffix = PathBuf::new();
    if name == "codex" {
        suffix.push(format!("vendor/{}-{target}/bin", env::consts::ARCH))
    }
    suffix.push(format!("{name}{}", env::consts::EXE_SUFFIX));
    for modules in [
        package.join("node_modules"),
        package.parent()?.parent()?.to_owned(),
    ] {
        let binary = modules.join(format!("{kind}-{os}-{arch}")).join(&suffix);
        if executable(&binary) {
            return Some(binary);
        }
    }
    None
}

pub fn program(name: &str) -> Outcome<PathBuf> {
    if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("Invalid client name.".into());
    }
    let mut dirs: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|d| d.is_absolute())
        .collect();
    if let Some(home) = env::home_dir() {
        dirs.extend([".local/bin", ".grok/bin"].map(|d| home.join(d)));
    }
    for dir in dirs {
        let raw = dir.join(format!("{name}{}", env::consts::EXE_SUFFIX));
        if executable(&raw) {
            return Ok(bundled(name, &raw).unwrap_or(raw));
        }
        #[cfg(windows)]
        if let Some(exe) = bundled(name, &dir.join(format!("{name}.cmd"))) {
            return Ok(exe);
        }
    }
    Err(format!("Install {name} on PATH and sign in."))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_paths() {
        for name in ["./codex", "../bin/foo", "C:\\evil", ""] {
            assert!(program(name).is_err());
        }
    }
}
