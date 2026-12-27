//! The production command table and window lifecycle are shared with the
//! opt-in Windows desktop integration executable.
use crate::{
    commands,
    runtime::{self, Runtime},
};
use std::sync::atomic::Ordering;
use tauri::{Manager, WindowEvent};
pub fn builder() -> tauri::Builder<tauri::Wry> {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::snapshot,
            commands::browse,
            commands::cards,
            commands::detail,
            commands::file_view,
            commands::read_link,
            crate::web_preview::scroll_web_page,
            commands::picture,
            commands::change,
            commands::choose,
            commands::hide,
            commands::quit,
            commands::startup_error,
            commands::ready,
            commands::frame,
            commands::present,
            commands::preferences,
            commands::pause,
            commands::recognize,
            commands::verify,
            commands::lock_all,
            commands::open_item,
            commands::save_item,
            commands::drag_files,
            commands::pick_app,
            commands::stack_snapshot,
            commands::stack_action,
            commands::stack_image,
            crate::updates::update_status,
            crate::updates::update_action,
            commands::move_stack,
            crate::backup::backup_action
        ])
        .on_window_event(on_window_event)
}

pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let Some(runtime) = window.try_state::<Runtime>() else {
        return;
    };
    if window.label() == "main" {
        match event {
            WindowEvent::Focused(false)
                if runtime.held.load(Ordering::Acquire) == 0 && !runtime.panel_active() =>
            {
                let _ = runtime::hide_panel(window.app_handle());
            }
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = runtime::hide_panel(window.app_handle());
            }
            _ => {}
        }
    } else if window.label() == "stack" && matches!(event, WindowEvent::Destroyed) {
        let _ = runtime.listener.stack_keys(false);
        runtime.session().stack = Default::default();
    }
}
