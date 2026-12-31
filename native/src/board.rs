//! The public endpoint is always loopback. Unix ownership of the existing
//! SQLite store is a hard requirement, including when the runner is disabled.
#[cfg(unix)]
mod host;
#[cfg(unix)]
pub use host::run;

#[cfg(not(unix))]
pub fn run(_: &[String]) -> Result<(), String> {
    Err(
        "Board storage requires Unix permissions. Use a paired browser with your Linux host."
            .into(),
    )
}
