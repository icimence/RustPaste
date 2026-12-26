//! Optional WebView2 integration diagnostics. These APIs are only included
//! with the ui-verification feature and never register in the desktop binary.
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use tauri::{Emitter, Manager, WebviewWindow};
use webview2_com::{
    take_pwstr, CapturePreviewCompletedHandler, Microsoft::Web::WebView2::Win32::*,
};
use windows_api::{
    core::{BOOL, PWSTR},
    Win32::{
        Foundation::{HGLOBAL, RECT},
        System::Com::{
            StructuredStorage::CreateStreamOnHGlobal, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
        },
    },
};
use windows_sys::Win32::{
    Foundation::RECT as WinRect,
    Graphics::{Dwm::*, Gdi::*},
    UI::WindowsAndMessaging::*,
};

fn dwm_number(hwnd: windows_sys::Win32::Foundation::HWND, attr: i32) -> i32 {
    let mut number = 0i32;
    let result =
        unsafe { DwmGetWindowAttribute(hwnd, attr as u32, (&mut number as *mut i32).cast(), 4) };
    if result < 0 {
        -1
    } else {
        number
    }
}
// Exercise WM_SHOWWINDOW and WM_SIZE without taking foreground focus or
// projecting the fixture onto the user's desktop. Fail closed if unavailable.
#[tauri::command]
pub fn test_cycle(window: WebviewWindow, show: bool) -> std::result::Result<(), String> {
    let action = || -> Result<()> {
        if !show {
            // The fixture showed via Win32 without activating the window.
            // Hide through the same API so Tao's cached hidden flag cannot
            // elide the transition.
            let h = window.hwnd()?.0;
            unsafe {
                ShowWindow(h, SW_HIDE);
            }
            ensure!(unsafe { IsWindowVisible(h) } == 0, "fixture did not hide");
            return Ok(());
        }
        let hwnd = window.hwnd()?.0;
        let enabled = 1i32;
        let result = unsafe {
            DwmSetWindowAttribute(hwnd, DWMWA_CLOAK as u32, (&enabled as *const i32).cast(), 4)
        };
        ensure!(
            result >= 0 && dwm_number(hwnd, DWMWA_CLOAKED) > 0,
            "DWM cannot cloak the test window"
        );
        window.set_focusable(false)?;
        let state = window.state::<rustpaste::runtime::Runtime>();
        let ticket = state.frames.lock().unwrap().prepare(&window, None, 0)?;
        ensure!(
            unsafe {
                SetWindowPos(
                    hwnd,
                    HWND_BOTTOM,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )
            } != 0,
            "test show failed"
        );
        let empty = unsafe {
            let r = CreateRectRgn(0, 0, 0, 0);
            let kind = GetWindowRgn(hwnd, r);
            DeleteObject(r);
            kind == NULLREGION
        };
        ensure!(empty, "premature native backing before first paint");
        // Verify native geometry while the test surface remains cloaked.
        let mut full = WinRect::default();
        ensure!(
            unsafe { GetWindowRect(hwnd, &mut full) } != 0,
            "missing initial rectangle"
        );
        for fraction in [0.0, 0.2, 0.55, 0.85, 1.0] {
            state
                .frames
                .lock()
                .unwrap()
                .present(&window, ticket, fraction)?;
            let mut pos = WinRect::default();
            ensure!(
                unsafe { GetWindowRect(hwnd, &mut pos) } != 0,
                "missing motion rectangle"
            );
            ensure!(
                pos.bottom - pos.top == full.bottom - full.top
                    && pos.left == full.left
                    && pos.right == full.right
                    && pos.bottom
                        <= window.current_monitor()?.unwrap().work_area().position.y
                            + window.current_monitor()?.unwrap().work_area().size.height as i32,
                "native size changed or crossed the taskbar during motion"
            );
            ensure!(
                unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32 & WS_CAPTION == 0,
                "native title bar returned"
            );
        }
        let new_ticket = state.frames.lock().unwrap().prepare(&window, None, 0)?;
        ensure!(
            !state.frames.lock().unwrap().present(&window, ticket, 0.6)?,
            "accepted a stale frame"
        );
        state.frames.lock().unwrap().before_paint(&window)?;
        window.emit_to("main", "opened", new_ticket)?;
        Ok(())
    };
    action().map_err(|e| e.to_string())
}

fn inspect(window: &WebviewWindow) -> Result<Value> {
    let monitor = window.current_monitor()?.unwrap();
    let work = monitor.work_area();
    let mut actual = WinRect::default();
    let hwnd = window.hwnd()?.0;
    let (gap, role) = unsafe {
        ensure!(GetWindowRect(hwnd, &mut actual) != 0, "no window");
        let region = CreateRectRgn(0, 0, 0, 0);
        let kind = GetWindowRgn(hwnd, region);
        let gap = PtInRegion(region, actual.right - actual.left - 40, 40) == 0;
        DeleteObject(region);
        (gap, kind)
    };
    let scale = window.scale_factor()?;
    let mut result = json!({
        "left":(actual.left-work.position.x) as f64/scale,
        "top":(actual.top-work.position.y) as f64/scale,
        "width":(actual.right-actual.left) as f64/scale,
        "height":(actual.bottom-actual.top) as f64/scale,
        "workHeight":work.size.height as f64/scale,"workWidth":work.size.width as f64/scale,
        "gap":gap,"region":role,"scale":scale,
        "mainVisible":window.is_visible()?,
        "caption":unsafe{GetWindowLongW(hwnd,GWL_STYLE)} as u32 & WS_CAPTION !=0,
        "material":dwm_number(hwnd,DWMWA_SYSTEMBACKDROP_TYPE),
        "cloaked":dwm_number(hwnd,DWMWA_CLOAKED),
        "guest":false,
    });
    if let Some(ctrl) = rustpaste::web_preview::qa_controller() {
        let mut b = RECT::default();
        let mut src = PWSTR::null();
        let mut title = PWSTR::null();
        let mut messages = BOOL::default();
        let mut objects = BOOL::default();
        let mut visible = BOOL::default();
        let mut host = windows_api::Win32::Foundation::HWND::default();
        let mut host_rect = WinRect::default();
        unsafe {
            let web = ctrl.CoreWebView2()?;
            ctrl.ParentWindow(&mut host)?;
            ensure!(
                GetWindowRect(host.0, &mut host_rect) != 0,
                "missing child bounds"
            );
            web.Source(&mut src)?;
            web.DocumentTitle(&mut title)?;
            ctrl.Bounds(&mut b)?;
            ctrl.IsVisible(&mut visible)?;
            web.Settings()?.IsWebMessageEnabled(&mut messages)?;
            web.Settings()?.AreHostObjectsAllowed(&mut objects)?;
        }
        let url = take_pwstr(src);
        let title = take_pwstr(title);
        result["guest"] = json!(true);
        result["website"] = json!({
            "isGithub":url.starts_with("https://github.com/icimence/RustPaste/releases"),
            "titleOk":title.contains("RustPaste"),
            "visible":visible.as_bool(),
            "childVisible":unsafe{IsWindowVisible(host.0)}!=0,
            "abovePanel":unsafe{GetWindow(hwnd,GW_CHILD)}==host.0,
            "left":(host_rect.left-work.position.x) as f64/scale,
            "top":(host_rect.top-work.position.y) as f64/scale,
            "webMessages":messages.as_bool(),"hostObjects":objects.as_bool(),
            "width":(b.right-b.left) as f64/scale,"height":(b.bottom-b.top) as f64/scale
        });
    }
    Ok(result)
}
#[tauri::command]
pub fn native_layout(window: WebviewWindow) -> std::result::Result<Value, String> {
    inspect(&window).map_err(|e| e.to_string())
}

fn take_image(bottom: bool) -> Result<()> {
    let ctrl =
        rustpaste::web_preview::qa_controller().ok_or_else(|| anyhow::anyhow!("no web preview"))?;
    unsafe {
        let web = ctrl.CoreWebView2()?;
        let mut src = PWSTR::null();
        web.Source(&mut src)?;
        ensure!(
            take_pwstr(src).starts_with("https://github.com/icimence/RustPaste/releases"),
            "Unexpected page in integration test"
        );
        let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
        let image = stream.clone();
        let handler = CapturePreviewCompletedHandler::create(Box::new(move |done| {
            done?;
            let mut info = STATSTG::default();
            image.Stat(&mut info, STATFLAG_NONAME)?;
            if info.cbSize > 8 * 1024 * 1024 {
                return Ok(());
            }
            let mut buf = vec![0u8; info.cbSize as usize];
            image.Seek(0, STREAM_SEEK_SET, None)?;
            let mut count = 0u32;
            image
                .Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut count))
                .ok()?;
            let output = if bottom {
                "target/screens/web-scrolled.png"
            } else {
                "target/screens/web-live.png"
            };
            if count as usize == buf.len() {
                let _ = std::fs::create_dir_all("target/screens");
                let _ = std::fs::write(output, &buf);
                println!("WebView2 page capture {} bytes", buf.len());
            }
            Ok(())
        }));
        web.CapturePreview(
            COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
            &stream,
            &handler,
        )?;
    }
    Ok(())
}
#[tauri::command]
pub fn test_capture(bottom: bool) -> std::result::Result<(), String> {
    take_image(bottom).map_err(|e| e.to_string())
}
