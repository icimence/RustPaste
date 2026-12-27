//! Forward only the panel's own accelerator keys. WebView2 can consume a
//! browser shortcut (e.g. Ctrl+2) before the page gets its keydown, even if
//! its built-in accelerator actions are disabled. No global hook is used.
use serde::Serialize;
use tauri::{async_runtime, Emitter, Manager, WebviewWindow};
use webview2_com::{AcceleratorKeyPressedEventHandler, Microsoft::Web::WebView2::Win32::*};
use windows_sys::Win32::UI::{
    Input::KeyboardAndMouse::*, WindowsAndMessaging::GetForegroundWindow,
};

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shortcut {
    code: &'static str,
    ctrl_key: bool,
    alt_key: bool,
    shift_key: bool,
}
fn shortcut(key: VIRTUAL_KEY, ctrl: bool, alt: bool, shift: bool) -> Option<Shortcut> {
    const DIGITS: [&str; 9] = [
        "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9",
    ];
    let code = match key {
        VK_1..=VK_9 if ctrl || alt => DIGITS[(key - VK_1) as usize],
        VK_NUMPAD1..=VK_NUMPAD9 if ctrl || alt => DIGITS[(key - VK_NUMPAD1) as usize],
        _ if !ctrl || alt => return None,
        VK_E => "KeyE",
        VK_D => "KeyD",
        VK_F => "KeyF",
        VK_G => "KeyG",
        VK_L if shift => "KeyL",
        VK_N => "KeyN",
        VK_O => "KeyO",
        VK_Q => "KeyQ",
        VK_R => "KeyR",
        VK_S => "KeyS",
        VK_T => "KeyT",
        VK_OEM_COMMA => "Comma",
        // Native copy, cut, paste, selection, undo and IME input stay with
        // the focused control. The stack hotkey is managed independently.
        _ => return None,
    };
    Some(Shortcut {
        code,
        ctrl_key: ctrl,
        alt_key: alt,
        shift_key: shift,
    })
}

pub(crate) fn attach(window: &WebviewWindow) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0 as isize;
    let handle = window.app_handle().clone();
    let (send, mut receive) = async_runtime::channel::<Shortcut>(16);
    // WebView2 blocks synchronous browser calls during AcceleratorKeyPressed.
    // Process the owned commands in order after returning from that callback.
    async_runtime::spawn(async move {
        while let Some(command) = receive.recv().await {
            if unsafe { GetForegroundWindow() } as isize == hwnd {
                let _ = handle.emit_to("main", "panel-shortcut", command);
            }
        }
    });
    window.with_webview(move |host| unsafe {
        let listener = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut event = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
            args.KeyEventKind(&mut event)?;
            if !matches!(
                event,
                COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
            ) || GetForegroundWindow() as isize != hwnd
            {
                return Ok(());
            }
            let mut key = 0;
            args.VirtualKey(&mut key)?;
            let down = |vk: VIRTUAL_KEY| GetKeyState(i32::from(vk)) < 0;
            let Some(command) = shortcut(
                key as VIRTUAL_KEY,
                down(VK_CONTROL),
                down(VK_MENU),
                down(VK_SHIFT),
            ) else {
                return Ok(());
            };
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            args.PhysicalKeyStatus(&mut status)?;
            args.SetHandled(true)?;
            if !status.WasKeyDown.as_bool() {
                let _ = send.try_send(command);
            }
            Ok(())
        }));
        let mut token = 0;
        // If registration fails, the original DOM keydown path remains live.
        let _ = host
            .controller()
            .add_AcceleratorKeyPressed(&listener, &mut token);
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn covers_number_row_and_numpad_preserving_modifiers() {
        for i in 0..9 {
            let shortcut = shortcut(VK_1 + i, true, false, true).unwrap();
            assert_eq!(shortcut.code, format!("Digit{}", i + 1));
            assert!(shortcut.ctrl_key && shortcut.shift_key && !shortcut.alt_key);
            assert_eq!(
                super::shortcut(VK_NUMPAD1 + i, false, true, false)
                    .unwrap()
                    .code,
                shortcut.code
            );
        }
    }
    #[test]
    fn native_text_commands_and_unmodified_printable_keys_pass_through() {
        for key in [
            VK_C, VK_X, VK_V, VK_Z, VK_A, VK_SPACE, VK_LEFT, VK_BACK, VK_RETURN, VK_0,
        ] {
            assert!(shortcut(key, true, false, false).is_none());
        }
        for key in VK_0..=VK_Z {
            assert!(shortcut(key, false, false, false).is_none());
        }
        assert!(shortcut(VK_V, true, true, false).is_none());
        assert!(shortcut(VK_L, true, false, false).is_none());
        assert_eq!(shortcut(VK_L, true, false, true).unwrap().code, "KeyL");
    }
}
