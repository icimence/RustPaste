//! An isolated, manually driven compositor test. F8 repeats the open path.
//! Escape closes the entire test. No clipboard, global shortcuts, or real data.
#![windows_subsystem = "windows"]
#[path = "observe_motion/bands.rs"]
mod bands;
use rustpaste::{
    commands,
    runtime::{self, Runtime},
};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};

#[tauri::command]
fn replay(app: AppHandle) {
    let _ = runtime::hide_panel(&app);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(240));
        let _ = runtime::show_panel(&app, None);
    });
}
#[tauri::command]
fn ready(window: WebviewWindow) {
    let _ = window.eval(
        r#"
      document.title="RustPaste · Motion";
      const invokeMotion=window.__TAURI__.core.invoke;
      document.addEventListener("keydown",e=>{
        if(e.key==="Escape"||e.key==="F8"){
          e.preventDefault();e.stopImmediatePropagation();
          invokeMotion(e.key==="Escape"?"quit":"replay");
        }
      },true);
      // Slow the frame clock on this isolated WebView only. The native
      // placement code, UI, and glass follow the regular presentation path.
      const now=performance.now.bind(performance);
      const frame=window.requestAnimationFrame.bind(window);
      const base=now();
      const slow=time=>base+(time-base)*0.065;
      performance.now=()=>slow(now());
      window.requestAnimationFrame=callback=>frame(t=>callback(slow(t)));
    "#,
    );
    replay(window.app_handle().clone());
}
fn main() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("motion.sqlite3");
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows[0].title = "RustPaste · Motion".into();
    context.config_mut().app.windows[0].data_directory = Some(dir.path().join("web"));
    context.config_mut().identifier = "dev.rustpaste.tests".into();
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            commands::snapshot,
            commands::browse,
            commands::cards,
            commands::detail,
            commands::picture,
            commands::frame,
            commands::present,
            commands::startup_error,
            commands::quit,
            rustpaste::updates::update_status,
            replay,
            ready
        ])
        .setup(move |app| {
            Runtime::isolated(app.handle(), &path, false)?;
            bands::bands(&runtime::main_panel(app.handle())?)?;
            let rt = app.state::<Runtime>();
            let mut state = rt.session();
            state
                .db
                .items
                .retain(|_, v| v.text == "用例 0 🦀" || v.text == "用例 1 🦀");
            state.db.config.paused_until = 0;
            drop(state);
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(40));
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)?;
    app.run_return(|_, _| {});
    Ok(())
}
