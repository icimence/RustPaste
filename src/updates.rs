//! Silent, opt-out GitHub release checks. The only externally supplied
//! arguments accepted by the UI commands are check, download and install.
//! A timer can check or stage a signed update, but cannot launch one.
use anyhow::{anyhow, ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{
    async_runtime::{self, JoinHandle},
    utils::{config::BundleType, platform::bundle_type},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_updater::{Update, UpdaterBuilder, UpdaterExt};

use crate::{
    model::{now, DAY},
    runtime::Runtime,
};

const RELEASES: &str = "https://github.com/icimence/RustPaste/releases/download";
const STARTUP_DELAY: Duration = Duration::from_secs(60);
const RETRY: i64 = 6 * 60 * 60 * 1000;
const MAX_DOWNLOAD: usize = 64 * 1024 * 1024;
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Package {
    Installer,
    Portable,
}
impl Package {
    fn current() -> Self {
        if matches!(bundle_type(), Some(BundleType::Nsis)) {
            Self::Installer
        } else {
            Self::Portable
        }
    }
    pub fn filename(self) -> &'static str {
        match self {
            Self::Installer => "RustPaste-Setup-x64.exe",
            Self::Portable => "RustPaste.exe",
        }
    }
    pub fn target(self) -> &'static str {
        match self {
            Self::Installer => "windows-x86_64",
            Self::Portable => "windows-x86_64-portable",
        }
    }
    fn cache_name(self) -> &'static str {
        match self {
            Self::Installer => "installer.pending",
            Self::Portable => "standalone.pending",
        }
    }
    pub fn release_url(self, version: &str) -> String {
        format!("{RELEASES}/v{version}/{}", self.filename())
    }
}
fn newer(current: &Version, version: &Version) -> bool {
    version.pre.is_empty() && version.build.is_empty() && version > current
}
fn decode(s: &str) -> Result<String> {
    Ok(String::from_utf8(STANDARD.decode(s.trim())?)?)
}
pub fn key_from_config() -> Result<String> {
    // Use the same release key for the official Tauri plugin and the staged
    // artifact check. It is public. There is no signing capability in the app.
    let value: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))?;
    value["plugins"]["updater"]["pubkey"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| anyhow!("缺少更新公钥"))
}
fn signature_for(package: Package, version: &str, raw: &str) -> Result<Signature> {
    ensure!(raw.len() <= 8192, "更新签名格式不正确");
    let signature = Signature::decode(&decode(raw)?)?;
    let mut fields = signature.trusted_comment().split('\t');
    ensure!(
        fields.next().is_some_and(|s| s.starts_with("timestamp:"))
            && fields.next() == Some(&format!("file:{}", package.filename()))
            && fields.next() == Some(&format!("version:{version}"))
            && fields.next().is_none(),
        "更新版本或文件名不符"
    );
    Ok(signature)
}
pub fn verify(package: Package, version: &str, raw: &str, bytes: &[u8]) -> Result<()> {
    ensure!(
        bytes.starts_with(b"MZ") && bytes.len() <= MAX_DOWNLOAD,
        "不是有效的 Windows 更新"
    );
    let key = PublicKey::decode(&decode(&key_from_config()?)?)?;
    let sig = signature_for(package, version, raw)?;
    key.verify(bytes, &sig, false)?;
    Ok(())
}
fn validate_candidate(pkg: Package, update: &Update) -> Result<()> {
    let version = Version::parse(&update.version)?;
    ensure!(
        newer(&Version::parse(VERSION)?, &version)
            && update.download_url.as_str() == pkg.release_url(&update.version),
        "请使用来自 RustPaste 正式发布页的更新"
    );
    signature_for(pkg, &update.version, &update.signature)?;
    Ok(())
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    #[default]
    Idle,
    Checking,
    Current,
    Available,
    Downloading,
    Ready,
    Offline,
    Rejected,
    InstallBlocked,
    InstallFailed,
    Installing,
}
impl Phase {
    fn busy(self) -> bool {
        matches!(self, Self::Checking | Self::Downloading | Self::Installing)
    }
    fn staged(self) -> bool {
        matches!(
            self,
            Self::Ready | Self::InstallBlocked | Self::InstallFailed
        )
    }
}
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    phase: Phase,
    version: String,
    checked_at: i64,
    progress: u8,
    portable: bool,
}
#[derive(Default, Clone, Serialize, Deserialize)]
struct Pace {
    checked: i64,
    next: i64,
    failed: bool,
    available: bool,
    build: String,
}
impl Pace {
    fn record(&mut self, time: i64, phase: Phase) {
        self.build = VERSION.into();
        self.checked = time;
        self.failed = matches!(phase, Phase::Offline | Phase::Rejected);
        self.available = matches!(phase, Phase::Available | Phase::Ready);
        self.next = time + if self.failed { RETRY } else { DAY };
    }
    fn due(&self, at: i64, uptime: Duration, policy: &str) -> bool {
        policy != "manual" && uptime >= STARTUP_DELAY && (self.next <= at || self.next > at + DAY)
    }
}
struct Slot {
    view: Status,
    candidate: Option<Update>,
    pace: Pace,
    job: Option<JoinHandle<()>>,
    ticket: u64,
    automatic: bool,
}
pub struct Updates {
    root: PathBuf,
    package: Package,
    launched: Instant,
    slot: Mutex<Slot>,
}
impl Updates {
    pub fn new(root: PathBuf) -> Self {
        let package = Package::current();
        let mut pace: Pace = fs::read(root.join("clock.json"))
            .ok()
            .and_then(|v| serde_json::from_slice(&v).ok())
            .unwrap_or_default();
        if pace.build != VERSION {
            pace = Pace::default();
        }
        // Offer a previously staged update again after a restart. Its file is
        // still verified against the current signed manifest before any use.
        if pace.available {
            pace.next = 0;
        }
        let phase = if pace.failed {
            Phase::Offline
        } else if pace.checked != 0 && !pace.available {
            Phase::Current
        } else {
            Phase::Idle
        };
        let view = Status {
            phase,
            checked_at: pace.checked,
            portable: package == Package::Portable,
            ..Default::default()
        };
        Self {
            root,
            package,
            launched: Instant::now(),
            slot: Mutex::new(Slot {
                view,
                candidate: None,
                pace,
                job: None,
                ticket: 0,
                automatic: false,
            }),
        }
    }
    fn get(&self) -> std::sync::MutexGuard<'_, Slot> {
        self.slot.lock().unwrap_or_else(|p| p.into_inner())
    }
    fn cache(&self) -> PathBuf {
        self.root.join(self.package.cache_name())
    }
    fn should_check(&self, policy: &str) -> bool {
        let s = self.get();
        !s.view.phase.busy()
            && !s.view.phase.staged()
            && s.pace.due(now(), self.launched.elapsed(), policy)
    }
    fn update(&self, app: &AppHandle, ticket: u64, phase: Phase, progress: u8, finished: bool) {
        let (view, pace) = {
            let mut s = self.get();
            if s.ticket != ticket {
                return;
            }
            s.view.phase = phase;
            s.view.progress = progress;
            if finished {
                s.job.take();
                s.automatic = false;
                if !matches!(phase, Phase::InstallFailed | Phase::InstallBlocked) {
                    s.view.checked_at = now();
                    let checked = s.view.checked_at;
                    s.pace.record(checked, phase);
                }
            }
            (s.view.clone(), s.pace.clone())
        };
        if finished {
            if let Ok(data) = serde_json::to_vec(&pace) {
                let _ = atomic(&self.root.join("clock.json"), &data);
            }
        }
        // A dedicated event updates only the About row and the menu dot.
        // In particular this never calls the clipboard's alert or toast path.
        let _ = app.emit_to("main", "update-status", view);
    }
}
fn atomic(path: &Path, data: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or_else(|| anyhow!("更新缓存路径无效"))?;
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}
fn read_verified(path: &Path, pkg: Package, update: &Update) -> Result<Vec<u8>> {
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_file() && meta.len() <= MAX_DOWNLOAD as u64,
        "无效的更新缓存"
    );
    let bytes = fs::read(path)?;
    verify(pkg, &update.version, &update.signature, &bytes)?;
    Ok(bytes)
}
#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Check,
    Download,
    Install,
}

fn begin(app: &AppHandle, action: Action, auto: bool) {
    let Some(service) = app.try_state::<Updates>() else {
        return;
    };
    let mut s = service.get();
    if s.view.phase.busy() {
        return;
    }
    let stage = match action {
        Action::Check if !s.view.phase.staged() => {
            s.candidate = None;
            s.view.version.clear();
            Phase::Checking
        }
        Action::Download if s.candidate.is_some() && s.view.phase == Phase::Available => {
            Phase::Downloading
        }
        Action::Install if s.candidate.is_some() && s.view.phase.staged() => Phase::Installing,
        _ => return,
    };
    s.ticket = s.ticket.wrapping_add(1);
    s.automatic = auto;
    s.view.phase = stage;
    s.view.progress = 0;
    let ticket = s.ticket;
    let handle = app.clone();
    let _ = app.emit_to("main", "update-status", s.view.clone());
    s.job = Some(async_runtime::spawn(async move {
        let service = handle.state::<Updates>();
        let result = match action {
            Action::Check => check(&handle, &service, ticket, auto).await,
            Action::Download => download(&handle, &service, ticket).await,
            Action::Install => install(&handle, &service, ticket).await,
        };
        if let Err(phase) = result {
            service.update(&handle, ticket, phase, 0, true);
        }
    }));
}
/// The shipping client and the read-only release smoke test share this code.
pub fn feed(app: &AppHandle, package: Package) -> UpdaterBuilder {
    let handle = app.clone();
    app.updater_builder()
        .target(package.target())
        .version_comparator(|local, remote| newer(&local, &remote.version))
        .timeout(Duration::from_secs(15))
        .on_before_exit(move || {
            // The plugin calls this before ShellExecute. Its default hook hides
            // all windows and removes the tray even when launch fails.
            if let Some(runtime) = handle.try_state::<Runtime>() {
                runtime.transfers.clear();
            }
        })
        .configure_client(|client| {
            client
                .https_only(true)
                .connect_timeout(Duration::from_secs(8))
        })
}
async fn check(app: &AppHandle, service: &Updates, ticket: u64, auto: bool) -> Result<(), Phase> {
    let package = service.package;
    let client = feed(app, package).build().map_err(|_| Phase::Offline)?;
    let result = client.check().await.map_err(|_| Phase::Offline)?;
    let Some(mut update) = result else {
        service.update(app, ticket, Phase::Current, 0, true);
        return Ok(());
    };
    validate_candidate(package, &update).map_err(|_| Phase::Rejected)?;
    update.timeout = Some(Duration::from_secs(150));
    {
        let mut s = service.get();
        if s.ticket != ticket {
            return Ok(());
        }
        s.view.version = update.version.clone();
        s.candidate = Some(update.clone());
    }
    let file = service.cache();
    let ready =
        async_runtime::spawn_blocking(move || read_verified(&file, package, &update).is_ok())
            .await
            .unwrap_or(false);
    if ready {
        service.update(app, ticket, Phase::Ready, 100, true);
        return Ok(());
    }
    let mode = app
        .state::<Runtime>()
        .session()
        .db
        .config
        .prefs
        .updates
        .clone();
    if auto && mode == "auto" {
        download(app, service, ticket).await
    } else {
        service.update(app, ticket, Phase::Available, 0, true);
        Ok(())
    }
}
async fn download(app: &AppHandle, service: &Updates, ticket: u64) -> Result<(), Phase> {
    let candidate = {
        let s = service.get();
        if s.ticket != ticket {
            return Ok(());
        }
        s.candidate.clone().ok_or(Phase::Offline)?
    };
    validate_candidate(service.package, &candidate).map_err(|_| Phase::Rejected)?;
    service.update(app, ticket, Phase::Downloading, 0, false);
    let mut bytes = 0usize;
    let mut tick = Instant::now();
    let result = candidate
        .download(
            |chunk, total| {
                bytes = bytes.saturating_add(chunk);
                if bytes > MAX_DOWNLOAD || total.unwrap_or(0) > MAX_DOWNLOAD as u64 {
                    let task = {
                        let mut s = service.get();
                        if s.ticket != ticket {
                            return;
                        }
                        s.job.take()
                    };
                    if let Some(job) = task {
                        job.abort();
                    }
                    service.update(app, ticket, Phase::Rejected, 0, true);
                    return;
                }
                if tick.elapsed() >= Duration::from_millis(350) {
                    let progress = total
                        .filter(|v| *v > 0)
                        .map_or(0, |v| ((bytes as u64 * 100 / v).min(99)) as u8);
                    service.update(app, ticket, Phase::Downloading, progress, false);
                    tick = Instant::now();
                }
            },
            || {},
        )
        .await
        .map_err(|e| match e {
            tauri_plugin_updater::Error::Minisign(_)
            | tauri_plugin_updater::Error::Base64(_)
            | tauri_plugin_updater::Error::SignatureUtf8(_) => Phase::Rejected,
            _ => Phase::Offline,
        })?;
    let cache = service.cache();
    let pkg = service.package;
    if service.get().ticket != ticket {
        return Ok(());
    }
    async_runtime::spawn_blocking(move || {
        verify(pkg, &candidate.version, &candidate.signature, &result)
            .map_err(|_| Phase::Rejected)?;
        atomic(&cache, &result).map_err(|_| Phase::Offline)
    })
    .await
    .map_err(|_| Phase::Offline)??;
    service.update(app, ticket, Phase::Ready, 100, true);
    Ok(())
}
// self-replace moves the current executable away before copying a new one.
// Keep a fallback on the same volume so that a full disk or a denied final
// rename won't strand the user.
fn replace_portable(
    exe: &Path,
    bytes: &[u8],
    replace: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<()> {
    let parent = exe.parent().ok_or_else(|| anyhow!("程序路径无效"))?;
    let dir = tempfile::Builder::new()
        .prefix(".rustpaste-")
        .tempdir_in(parent)?;
    let next = dir.path().join("new.exe");
    let fallback = dir.path().join("previous.exe");
    atomic(&next, bytes)?;
    fs::copy(exe, &fallback)?;
    if let Err(error) = replace(&next) {
        if !exe.try_exists().unwrap_or(false) && fs::rename(&fallback, exe).is_err() {
            // Retain the fallback if even restoring the original name failed.
            let _ = dir.keep();
        }
        return Err(error.into());
    }
    Ok(())
}
async fn install(app: &AppHandle, service: &Updates, ticket: u64) -> Result<(), Phase> {
    if cfg!(debug_assertions) {
        return Err(Phase::InstallFailed);
    }
    let candidate = service.get().candidate.clone().ok_or(Phase::Rejected)?;
    validate_candidate(service.package, &candidate).map_err(|_| Phase::Rejected)?;
    let path = service.cache();
    let pkg = service.package;
    let handle = app.clone();
    async_runtime::spawn_blocking(move || -> Result<(), Phase> {
        let bytes = read_verified(&path, pkg, &candidate).map_err(|_| Phase::Rejected)?;
        let service = handle.state::<Updates>();
        if service.get().ticket != ticket {
            return Ok(());
        }
        let runtime = handle.state::<Runtime>();
        let _paste = runtime.exclusive().map_err(|_| Phase::InstallBlocked)?;
        let _backup = crate::backup::start(&runtime).map_err(|_| Phase::InstallBlocked)?;
        if !runtime.session().stack.is_empty() {
            return Err(Phase::InstallBlocked);
        }
        match pkg {
            Package::Installer => candidate.install(bytes).map_err(|_| Phase::InstallFailed),
            Package::Portable => {
                // Always replace from freshly verified bytes in a new file, not
                // from the mutable download path itself.
                let exe = std::env::current_exe().map_err(|_| Phase::InstallFailed)?;
                replace_portable(&exe, &bytes, |path| self_replace::self_replace(path))
                    .map_err(|_| Phase::InstallFailed)?;
                handle.request_restart();
                Ok(())
            }
        }
    })
    .await
    .map_err(|_| Phase::InstallFailed)??;
    Ok(())
}
pub fn tick(app: &AppHandle) {
    // Development and test builds never phone home.
    if cfg!(debug_assertions) {
        return;
    }
    let Some(service) = app.try_state::<Updates>() else {
        return;
    };
    let runtime = app.state::<Runtime>();
    let policy = {
        let s = runtime.session();
        if !s.db.config.started {
            return;
        }
        s.db.config.prefs.updates.clone()
    };
    if service.should_check(&policy) {
        begin(app, Action::Check, true);
    }
}
pub fn policy_changed(app: &AppHandle) {
    let Some(service) = app.try_state::<Updates>() else {
        return;
    };
    let mut s = service.get();
    if s.automatic && s.view.phase.busy() {
        s.ticket = s.ticket.wrapping_add(1);
        if let Some(job) = s.job.take() {
            job.abort();
        }
        s.automatic = false;
        s.view.phase = if s.candidate.is_some() {
            Phase::Available
        } else {
            Phase::Idle
        };
        let _ = app.emit_to("main", "update-status", s.view.clone());
    }
    s.pace.next = 0;
}
#[tauri::command]
pub fn update_status(app: AppHandle) -> Status {
    app.try_state::<Updates>()
        .map(|u| u.get().view.clone())
        .unwrap_or_default()
}
#[tauri::command]
pub fn update_action(app: AppHandle, window: tauri::WebviewWindow, action: Action) {
    if window.label() == "main" && app.state::<Runtime>().session().db.config.started {
        begin(&app, action, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn portable_update_rolls_back_if_the_last_copy_fails() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let exe = tmp.path().join("my app.exe");
        fs::write(&exe, b"previous")?;
        let failed = replace_portable(&exe, b"next", |source| {
            assert_eq!(fs::read(source)?, b"next");
            fs::remove_file(&exe)?;
            Err(std::io::Error::other("disk full"))
        });
        assert!(failed.is_err());
        assert_eq!(fs::read(&exe)?, b"previous");
        assert_eq!(fs::read_dir(tmp.path())?.count(), 1);
        replace_portable(&exe, b"next", |source| fs::copy(source, &exe).map(|_| ()))?;
        assert_eq!(fs::read(&exe)?, b"next");
        assert_eq!(fs::read_dir(tmp.path())?.count(), 1);
        Ok(())
    }
    #[test]
    fn startup_silence_and_manual_policy() {
        let pace = Pace::default();
        assert!(!pace.due(100, Duration::from_secs(59), "auto"));
        assert!(pace.due(100, Duration::from_secs(61), "auto"));
        assert!(!pace.due(100, Duration::from_secs(7200), "manual"));
    }
    #[test]
    fn successful_checks_wait_a_day_and_failed_checks_back_off() {
        let mut pace = Pace::default();
        let uptime = Duration::from_secs(600);
        let t = now();
        pace.record(t, Phase::Current);
        assert!(!pace.due(t + DAY - 1, uptime, "auto"));
        assert!(pace.due(t + DAY, uptime, "notify"));
        pace.record(t, Phase::Offline);
        assert!(!pace.due(t + RETRY - 1, uptime, "auto"));
        assert!(pace.due(t + RETRY, uptime, "auto"));
        assert!(!pace.due(t + DAY, uptime, "manual"));
    }
    #[test]
    fn skips_same_older_build_and_prerelease_versions() {
        let v = Version::parse("1.9.1").unwrap();
        for other in ["1.0.0", "1.9.1", "2.0.0-alpha.1", "1.9.1+build5"] {
            assert!(!newer(&v, &Version::parse(other).unwrap()));
        }
        assert!(newer(&v, &Version::parse("1.10.0").unwrap()));
    }
    #[test]
    fn endpoint_and_both_artifacts_are_pinned_to_the_public_project() -> Result<()> {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))?;
        assert_eq!(
            config["plugins"]["updater"]["endpoints"][0],
            "https://github.com/icimence/RustPaste/releases/latest/download/latest.json"
        );
        PublicKey::decode(&decode(&key_from_config()?)?)?;
        for pkg in [Package::Portable, Package::Installer] {
            assert!(pkg
                .release_url("1.0.0")
                .starts_with("https://github.com/icimence/RustPaste/releases/download/v1.0.0/"));
            assert!(verify(pkg, "1.0.0", "", b"MZ").is_err());
        }
        Ok(())
    }
    #[test]
    fn clock_survives_a_restart_and_corrupt_state_is_optional() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let mut pace = Pace::default();
        pace.record(now(), Phase::Current);
        let path = tmp.path().join("clock.json");
        atomic(&path, &serde_json::to_vec(&pace)?)?;
        let loaded = Updates::new(tmp.path().into());
        assert_eq!(loaded.get().view.phase, Phase::Current);
        assert!(!loaded.should_check("auto"));
        atomic(&path, b"not JSON")?;
        let loaded = Updates::new(tmp.path().into());
        assert_eq!(loaded.get().view.phase, Phase::Idle);
        Ok(())
    }
}
