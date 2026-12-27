//! Opt-in manual desktop integration check. This runs the same router,
//! hotkey listener and transfers as RustPaste, but only a disposable library.
//! Quit the normal app first. This check uses the real Windows clipboard.
#![windows_subsystem = "windows"]
use rustpaste::{desktop, history::Library, runtime::Runtime, storage::Storage, windows::Instance};
use tauri::Manager;
fn main() -> anyhow::Result<()> {
    let Some(_instance) = Instance::acquire()? else {
        return Ok(());
    };
    let dir = tempfile::Builder::new().prefix("RustPaste-qa-").tempdir()?;
    let root = dir.path().to_owned();
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows[0].title = "RustPaste · Isolated library".into();
    context.config_mut().app.windows[0].data_directory = Some(root.join("web"));
    context.config_mut().identifier = "dev.rustpaste.tests".into();
    {
        let mut db = Library::new(Storage::open(&root.join("history.sqlite3"))?)?;
        let mut config = db.config.clone();
        config.initialize();
        config.prefs.sound = false;
        config.prefs.updates = "manual".into();
        db.configure(config)?;
    }
    let app = desktop::builder()
        .setup(move |app| {
            Runtime::start(app.handle(), &root, false)?;
            let runtime = app.state::<Runtime>();
            let status = runtime.session().status;
            if !(status.listener && status.shortcut && status.stack) {
                return Err(
                    std::io::Error::other("Quit the normal app before running this test.").into(),
                );
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(720));
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)?;
    app.run_return(|_, _| {});
    Ok(())
}
