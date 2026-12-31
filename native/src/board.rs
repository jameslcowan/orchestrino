//! Loopback-only hosting uses Unix storage permissions. Paired clients need only a browser.
#[cfg(unix)]
mod alerts;
#[cfg(unix)]
mod host;
#[cfg(unix)]
mod http;
#[cfg(unix)]
mod jobs;
#[cfg(unix)]
mod reports;
#[cfg(unix)]
mod store;
#[cfg(unix)]
pub use host::{run, url};

#[cfg(not(unix))]
pub fn run(_: &[String]) -> Result<(), String> {
    url(false).map(|_| ())
}

#[cfg(not(unix))]
pub fn url(_: bool) -> Result<String, String> {
    Err(
        "Board storage requires Unix permissions. Use a paired browser with your Linux host."
            .into(),
    )
}
