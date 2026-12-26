//! Offline verification of exactly what the updater consumes on each channel.
//! It never starts an executable or changes an installation.
use anyhow::{ensure, Result};
use rustpaste::updates::{verify, Package};
use std::{fs, path::PathBuf};
use tauri_plugin_updater::RemoteRelease;
fn main() -> Result<()> {
    let path = PathBuf::from(std::env::args_os().nth(1).unwrap_or_else(|| "dist".into()));
    let release: RemoteRelease = serde_json::from_slice(&fs::read(path.join("latest.json"))?)?;
    let version = release.version.to_string();
    ensure!(
        version == env!("CARGO_PKG_VERSION"),
        "Release version mismatch"
    );
    for channel in [Package::Installer, Package::Portable] {
        let url = release.download_url(channel.target())?;
        let signature = release.signature(channel.target())?;
        ensure!(
            url.as_str() == channel.release_url(&version),
            "Incorrect update URL"
        );
        let bytes = fs::read(path.join(channel.filename()))?;
        verify(channel, &version, signature, &bytes)?;
        ensure!(
            verify(channel, "0.0.0", signature, &bytes).is_err(),
            "Unsigned version accepted"
        );
        let other = if channel == Package::Installer {
            Package::Portable
        } else {
            Package::Installer
        };
        ensure!(
            verify(other, &version, signature, &bytes).is_err(),
            "Wrong package accepted"
        );
        let mut damaged = bytes;
        let end = damaged.len() - 1;
        damaged[end] ^= 1;
        ensure!(
            verify(channel, &version, signature, &damaged).is_err(),
            "Damaged file accepted"
        );
        println!(
            "{} {version} signature, role, version and integrity OK",
            channel.filename()
        );
    }
    Ok(())
}
