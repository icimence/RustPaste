//! Post-publication check of the public HTTPS feed. This standalone diagnostic
//! does not instantiate the clipboard runtime or execute downloaded code.
use anyhow::{ensure, Context, Result};
use rustpaste::updates::{feed, verify, Package};
use std::{fs, path::Path, time::Duration};
use tauri::{async_runtime::block_on, AppHandle};

async fn inspect(app: &AppHandle, channel: Package, dist: &Path) -> Result<()> {
    let expected = env!("CARGO_PKG_VERSION");
    // Only the diagnostic asks the updater to return the *current* release.
    // No install command is registered in this executable.
    let current = app.package_info().version.to_string();
    let client = feed(app, channel);
    let client = if current == expected {
        ensure!(
            feed(app, channel).build()?.check().await?.is_none(),
            "A current client would be offered another installation"
        );
        println!(
            "Current {current} client skipped a duplicate update for {}",
            channel.filename()
        );
        client.version_comparator(|local, remote| local == remote.version)
    } else {
        // When testing the upgrade path use the unmodified shipping rules.
        client
    };
    let mut update = client
        .build()?
        .check()
        .await?
        .context("This checkout does not match the latest public release")?;
    ensure!(
        update.version == expected && update.current_version == current,
        "Version mismatch"
    );
    ensure!(
        update.download_url.as_str() == channel.release_url(expected),
        "Unexpected download URL"
    );
    update.timeout = Some(Duration::from_secs(150));
    let bytes = update.download(|_, _| {}, || {}).await?;
    verify(channel, expected, &update.signature, &bytes)?;
    ensure!(
        bytes == fs::read(dist.join(channel.filename()))?,
        "Different release bytes"
    );
    println!(
        "GitHub: client {current} received {} {expected} ({} bytes), matching local release",
        channel.filename(),
        bytes.len()
    );
    Ok(())
}
fn main() -> Result<()> {
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let prior = std::env::args().nth(2);
    if let Some(ref v) = prior {
        let from = semver::Version::parse(v)?;
        ensure!(
            from < context.package_info().version,
            "Specify an older client version"
        );
        context.package_info_mut().version = from;
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)?;
    let dist = std::env::args_os().nth(1).unwrap_or_else(|| "dist".into());
    block_on(async {
        let handle = app.handle();
        if prior.is_none() {
            ensure!(
                feed(handle, Package::Installer)
                    .build()?
                    .check()
                    .await?
                    .is_none(),
                "Current clients should not be asked to install the same version"
            );
            println!("GitHub: current stable version correctly returns no update");
        }
        for package in [Package::Installer, Package::Portable] {
            inspect(handle, package, Path::new(&dist)).await?;
        }
        Ok(())
    })
}
