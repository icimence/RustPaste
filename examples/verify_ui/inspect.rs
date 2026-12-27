//! Optional WebView2 integration diagnostics. These APIs are only included
//! with the ui-verification feature and never register in the desktop binary.
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{Emitter, Manager, WebviewWindow};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
static RESIZES: AtomicU32 = AtomicU32::new(0);
static FRAMES: AtomicU32 = AtomicU32::new(0);
static REJECTED: AtomicU32 = AtomicU32::new(0);
#[tauri::command]
pub fn frame(
    runtime: tauri::State<rustpaste::runtime::Runtime>,
    window: WebviewWindow,
    rects: Vec<rustpaste::platform::Rect>,
    viewport: Option<rustpaste::panel::Viewport>,
    web: Option<rustpaste::web_preview::Request>,
) -> std::result::Result<bool, String> {
    FRAMES.fetch_add(1, Ordering::Relaxed);
    let result = rustpaste::commands::frame(runtime, window, rects, viewport, web);
    if !matches!(result, Ok(true)) {
        REJECTED.fetch_add(1, Ordering::Relaxed);
    }
    result
}
static MOVES: AtomicU32 = AtomicU32::new(0);
unsafe extern "system" fn window_probe(
    h: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wp: usize,
    lp: isize,
    id: usize,
    _: usize,
) -> isize {
    match msg {
        WM_SIZE => {
            RESIZES.fetch_add(1, Ordering::Relaxed);
        }
        WM_MOVE => {
            MOVES.fetch_add(1, Ordering::Relaxed);
        }
        WM_NCDESTROY => {
            RemoveWindowSubclass(h, Some(window_probe), id);
        }
        _ => {}
    }
    DefSubclassProc(h, msg, wp, lp)
}
pub fn watch(window: &WebviewWindow) -> Result<()> {
    ensure!(
        unsafe { SetWindowSubclass(window.hwnd()?.0, Some(window_probe), 0x4153, 0) } != 0,
        "cannot instrument the test window"
    );
    Ok(())
}
#[tauri::command]
pub fn report_probe(report: String) {
    println!("Lifecycle {report}");
}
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

// Keep the secondary window cloaked for the whole test, including setup.
pub fn prepare_stack(app: &tauri::AppHandle) -> Result<()> {
    let stack = rustpaste::runtime::stack_window(app)?;
    let hwnd = stack.hwnd()?.0;
    let enabled = 1i32;
    let result = unsafe {
        DwmSetWindowAttribute(hwnd, DWMWA_CLOAK as u32, (&enabled as *const i32).cast(), 4)
    };
    ensure!(
        result >= 0 && dwm_number(hwnd, DWMWA_CLOAKED) > 0,
        "Cannot cloak test stack"
    );
    // Start near the bottom as if the user had moved a short queue there.
    if let Some(m) = stack.current_monitor()? {
        let area = m.work_area();
        stack.set_position(tauri::PhysicalPosition::new(
            area.position.x + 16,
            area.position.y + area.size.height as i32 - (185.0 * m.scale_factor()).round() as i32,
        ))?;
    }
    Ok(())
}
#[tauri::command]
pub fn test_stack(app: tauri::AppHandle, rows: Option<i32>) -> std::result::Result<Value, String> {
    let probe = || -> Result<Value> {
        ensure!(
            std::env::args().any(|s| s == "--stack-cycle"),
            "Stack test is opt-in"
        );
        let stack = app
            .get_webview_window("stack")
            .ok_or_else(|| anyhow::anyhow!("No stack"))?;
        let hwnd = stack.hwnd()?.0;
        ensure!(dwm_number(hwnd, DWMWA_CLOAKED) > 0, "Uncloaked stack");
        if let Some(rows) = rows {
            let rt = app.state::<rustpaste::runtime::Runtime>();
            let mut s = rt.session();
            s.stack = Default::default();
            if rows >= 0 {
                let ids = s.db.items.keys().take(rows as usize).cloned().collect();
                s.stack.add(ids);
            }
            drop(s);
            rustpaste::runtime::sync_stack(&app)?;
        }
        let mut result = inspect(&stack)?;
        let web: &tauri::Webview = stack.as_ref();
        let viewport = web.bounds()?.size.to_logical::<f64>(stack.scale_factor()?);
        result["visible"] = json!(unsafe { IsWindowVisible(hwnd) } != 0);
        result["webWidth"] = json!(viewport.width);
        result["webHeight"] = json!(viewport.height);
        Ok(result)
    };
    probe().map_err(|e| e.to_string())
}

// Exercise the same focus changes as a hotkey without registering one.
#[tauri::command]
pub fn test_toggle(app: tauri::AppHandle) -> std::result::Result<(), String> {
    if !std::env::args().any(|s| s == "--focus-cycle") {
        return Err("Visible focus check is opt-in".into());
    }
    rustpaste::runtime::toggle(&app, None).map_err(|e| e.to_string())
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
    let brush = window
        .state::<rustpaste::runtime::Runtime>()
        .frames
        .lock()
        .unwrap()
        .brush_geometry(window.label() == "stack");
    let mut alpha = 0u8;
    let mut flags = 0;
    let mut key = 0;
    unsafe { GetLayeredWindowAttributes(hwnd, &mut key, &mut alpha, &mut flags) };
    let mut result = json!({
        "left":(actual.left-work.position.x) as f64/scale,
        "top":(actual.top-work.position.y) as f64/scale,
        "width":(actual.right-actual.left) as f64/scale,
        "height":(actual.bottom-actual.top) as f64/scale,
        "workHeight":work.size.height as f64/scale,"workWidth":work.size.width as f64/scale,
        "gap":gap,"region":role,"scale":scale,
        "mainVisible":window.is_visible()?,
        "foreground":unsafe{GetForegroundWindow()} == hwnd,
        "alpha":alpha,
        "brush":brush,
        "frames":FRAMES.load(Ordering::Relaxed),"stale":REJECTED.load(Ordering::Relaxed),
        "resizeCount":RESIZES.load(Ordering::Relaxed),"moveCount":MOVES.load(Ordering::Relaxed),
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
