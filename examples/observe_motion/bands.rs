//! Known color bands behind the test window make a flat fill distinguishable
//! from a translucent pane and a live blur. No screen pixels are read.
use std::ptr;
use tauri::WebviewWindow;
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::*,
        UI::WindowsAndMessaging::*,
    },
};

const NAME: *const u16 = w!("RustPaste.MaterialBands");
unsafe extern "system" fn paint(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg != WM_PAINT {
        return DefWindowProcW(hwnd, msg, wp, lp);
    }
    let mut ps = PAINTSTRUCT::default();
    let hdc = BeginPaint(hwnd, &mut ps);
    let mut client = RECT::default();
    GetClientRect(hwnd, &mut client);
    let colors = [
        0x4d39ed, 0x34adff, 0xc2b327, 0xf46a28, 0xd541ab, 0x202020, 0xfafafa,
    ];
    for (index, color) in colors.iter().enumerate() {
        let left = client.right * index as i32 / colors.len() as i32;
        let right = client.right * (index + 1) as i32 / colors.len() as i32;
        let brush = CreateSolidBrush(*color);
        FillRect(
            hdc,
            &RECT {
                left,
                top: 0,
                right,
                bottom: client.bottom,
            },
            brush,
        );
        DeleteObject(brush);
        let brush = CreateSolidBrush(0xffffff);
        for i in (12..client.bottom).step_by(26) {
            FillRect(
                hdc,
                &RECT {
                    left: left + 20,
                    top: i,
                    right: right - 20,
                    bottom: i + 3,
                },
                brush,
            );
        }
        DeleteObject(brush);
    }
    EndPaint(hwnd, &ps);
    0
}
pub fn bands(panel: &WebviewWindow) -> anyhow::Result<()> {
    let monitor = panel.current_monitor()?.unwrap();
    let work = monitor.work_area();
    let width = work.size.width as i32;
    let height = ((660. * monitor.scale_factor()) as i32).min(work.size.height as i32);
    unsafe {
        let class = WNDCLASSW {
            lpfnWndProc: Some(paint),
            lpszClassName: NAME,
            ..Default::default()
        };
        RegisterClassW(&class);
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            NAME,
            w!("Glass test pattern"),
            WS_POPUP,
            work.position.x,
            work.position.y + work.size.height as i32 - height,
            width,
            height,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null(),
        );
        anyhow::ensure!(!hwnd.is_null(), "test pattern failed");
        SetWindowPos(
            hwnd,
            panel.hwnd()?.0,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW | SWP_NOACTIVATE,
        );
    }
    Ok(())
}
