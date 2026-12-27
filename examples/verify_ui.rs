//! Real WebView2/Tauri integration test. This binary deliberately does not
//! register commands that send input, write the clipboard, or modify settings.
#[path = "verify_ui/inspect.rs"]
mod inspect;
use rustpaste::{commands, runtime::Runtime};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use windows_sys::Win32::Graphics::Gdi::*;

static PASS: AtomicBool = AtomicBool::new(false);

struct Fixture(std::path::PathBuf);

#[tauri::command]
fn restart(app: AppHandle) -> Result<(), String> {
    let path = app.state::<Fixture>();
    let db = rustpaste::storage::Storage::open(&path.0)
        .and_then(rustpaste::history::Library::new)
        .map_err(|e| e.to_string())?;
    app.state::<Runtime>().session().db = db;
    Ok(())
}

// Query availability without requesting a PIN, biometric or user interaction.
#[tauri::command]
async fn hello_check() -> Result<bool, String> {
    rustpaste::platform::hello_available().map_err(|e| e.to_string())
}

#[tauri::command]
async fn ocr_check(png: Vec<u8>) -> String {
    match rustpaste::platform::ocr(&png) {
        Ok(text) if text.replace(' ', "").contains("2875") => "passed".into(),
        Ok(_) => "did not recognize the test string".into(),
        Err(e) => format!("unavailable ({e})"),
    }
}
#[tauri::command]
fn ready(window: WebviewWindow) -> Result<(), String> {
    let script = if std::env::args().any(|s| s == "--stack-cycle") {
        include_str!("../tests/stack-cycle.browser.js")
    } else if std::env::args().any(|s| s == "--focus-cycle") {
        include_str!("../tests/focus-cycle.browser.js")
    } else if std::env::args().any(|s| s == "--first-run") {
        include_str!("../tests/first-run.browser.js")
    } else if std::env::args().any(|s| s == "--preview-stability") {
        include_str!("../tests/preview-stability.browser.js")
    } else if std::env::args().any(|s| s == "--surfaces") {
        include_str!("../tests/surfaces.browser.js")
    } else if std::env::args().any(|s| s == "--web-page") {
        include_str!("../tests/web-page.browser.js")
    } else {
        include_str!("../tests/native.browser.js")
    };
    window.eval(script).map_err(|e| e.to_string())
}
#[tauri::command]
fn finish(app: AppHandle, ok: bool, report: String) {
    let window = app.get_webview_window("main").unwrap();
    let rect = window.inner_size().unwrap();
    let h = window.hwnd().unwrap().0;
    let clipped = unsafe {
        let region = CreateRectRgn(0, 0, 0, 0);
        let kind = GetWindowRgn(h, region);
        let inside = PtInRegion(region, rect.width as i32 / 2, rect.height as i32 - 64) != 0;
        let outside = PtInRegion(region, 2, 2) == 0;
        DeleteObject(region);
        kind > 0 && inside && outside
    };
    let hidden = !window.is_visible().unwrap_or(true);
    let area = window.current_monitor().unwrap().unwrap().work_area().size;
    let bounded = rect.height < area.height && rect.width < area.width;
    let success = ok && clipped && hidden && bounded;
    println!(
        "WebView2 {report} | region={clipped} | hidden={hidden} | native {}x{} on {}x{}",
        rect.width, rect.height, area.width, area.height
    );
    PASS.store(success, Ordering::Release);
    app.exit(if success { 0 } else { 1 });
}
fn main() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("fixture.sqlite3");
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows[0].data_directory = Some(dir.path().join("web"));
    context.config_mut().identifier = "dev.rustpaste.tests".into();
    let app = tauri::Builder::default()
        .on_window_event(|window, event| {
            if std::env::args().any(|s| s == "--focus-cycle") {
                rustpaste::desktop::on_window_event(window, event)
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::snapshot,
            commands::browse,
            commands::cards,
            commands::detail,
            commands::picture,
            inspect::frame,
            commands::present,
            commands::change,
            commands::startup_error,
            commands::preferences,
            rustpaste::updates::update_status,
            rustpaste::web_preview::scroll_web_page,
            inspect::native_layout,
            inspect::report_probe,
            inspect::test_cycle,
            inspect::test_toggle,
            inspect::test_stack,
            commands::stack_snapshot,
            commands::hide,
            commands::pause,
            commands::lock_all,
            inspect::test_capture,
            ocr_check,
            hello_check,
            restart,
            ready,
            finish
        ])
        .setup(move |app| {
            Runtime::isolated(
                app.handle(),
                &path,
                std::env::args().any(|s| s == "--first-run"),
            )?;
            app.manage(Fixture(path));
            println!(
                "Rounded native brush: {}",
                app.state::<Runtime>().frames.lock().unwrap().has_backdrop()
            );
            inspect::watch(&app.get_webview_window("main").unwrap())?;
            if std::env::args().any(|s| s == "--stack-cycle") {
                inspect::prepare_stack(app.handle())?;
            }
            let web_page = std::env::args().any(|s| s == "--web-page");
            if std::env::args().any(|s| s == "--surfaces") {
                app.state::<Runtime>().session().db.config.paused_until = 0;
            }
            if web_page {
                use rustpaste::model::{Capture, Item, Kind};
                let rt = app.state::<Runtime>();
                let mut session = rt.session();
                let mut item = Item::new(
                    Kind::Link,
                    "https://github.com/icimence/RustPaste/releases".to_string(),
                );
                item.app = "tests".into();
                item.time += 100;
                let source = session.db.config.apps["tests"].clone();
                session.db.config.paused_until = 0;
                session.db.record(Capture {
                    item,
                    source,
                    ..Default::default()
                })?;
                session.db.config.paused_until = -1;
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(90));
                eprintln!("WebView2 test exceeded its time limit");
                handle.exit(1);
            });
            Ok(())
        })
        .build(context)?;
    let code = app.run_return(|_, _| {});
    anyhow::ensure!(
        code == 0 && PASS.load(Ordering::Acquire),
        "WebView2 integration test failed"
    );
    Ok(())
}
