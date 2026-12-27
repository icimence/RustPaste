#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rustpaste::{
    runtime::{self, Runtime},
    windows::Instance,
};
use tauri::{
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent,
};

fn tray_action(app: &AppHandle, id: &str) {
    let result = match id {
        "exit" => {
            app.exit(0);
            return;
        }
        "resume" => runtime::pause(app, 0),
        "pause15" => runtime::pause(app, 15),
        "pause30" => runtime::pause(app, 30),
        "pause60" => runtime::pause(app, 60),
        "pause" => runtime::pause(app, -1),
        "lock" => {
            runtime::lock_all(app);
            return;
        }
        action => runtime::show_panel(app, None).and_then(|_| {
            if action != "show" {
                app.emit_to("main", "action", action)?;
            }
            Ok(())
        }),
    };
    if let Err(e) = result {
        runtime::remember(app, &e.to_string());
    }
}
fn run() -> anyhow::Result<()> {
    let Some(_instance) = Instance::acquire()? else {
        return Ok(());
    };
    let background = std::env::args_os().any(|arg| arg == "--background");
    let mut instance = Some(_instance);
    let app = rustpaste::desktop::builder()
        .setup(move |app| {
            let root = app.path().app_local_data_dir()?;
            app.manage(rustpaste::updates::Updates::new(root.join("updates")));
            Runtime::start(app.handle(), &root, background)?;
            let menu = MenuBuilder::new(app)
                .text("show", "打开 RustPaste")
                .text("new", "新建文本")
                .text("stack", "打开粘贴栈")
                .separator()
                .text("resume", "恢复记录")
                .text("pause15", "暂停 15 分钟")
                .text("pause30", "暂停 30 分钟")
                .text("pause60", "暂停 1 小时")
                .text("pause", "暂停至手动恢复")
                .separator()
                .text("lock", "立即锁定收藏板")
                .text("settings", "设置…")
                .text("exit", "退出 RustPaste")
                .build()?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("RustPaste")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| tray_action(app, event.id.as_ref()))
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        tray_action(tray.app_handle(), "show");
                    }
                })
                .build(app)?;
            Ok(())
        })
        .build(tauri::generate_context!())?;
    app.run(move |handle, event| {
        if let RunEvent::Exit = event {
            let runtime = handle.state::<Runtime>();
            let _ = runtime.listener.stack_keys(false);
            runtime.transfers.clear();
            drop(instance.take());
        }
    });
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("{e:#}");
        rfd::MessageDialog::new()
            .set_title("RustPaste")
            .set_description(format!("无法启动 RustPaste\n{e}"))
            .set_level(rfd::MessageLevel::Error)
            .show();
    }
}
