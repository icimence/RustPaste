//! Visible, independent Win32 edit controls for testing a real clipboard
//! round trip. No automatic input or clipboard activity on startup.
#![windows_subsystem = "windows"]
use rustpaste::{clipboard::Output, media};
use std::ptr::{null, null_mut};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Controls::EM_SETSEL,
            Input::KeyboardAndMouse::{SetFocus, VK_ESCAPE},
            WindowsAndMessaging::*,
        },
    },
};
const TARGET: i32 = 130;
unsafe fn child(
    parent: HWND,
    kind: *const u16,
    text: *const u16,
    id: i32,
    style: u32,
    rect: [i32; 4],
) {
    CreateWindowExW(
        0,
        kind,
        text,
        style | WS_CHILD | WS_VISIBLE,
        rect[0],
        rect[1],
        rect[2],
        rect[3],
        parent,
        id as isize as HMENU,
        GetModuleHandleW(null()),
        null(),
    );
}
unsafe extern "system" fn proc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_SETFOCUS => {
            // A raw Win32 frame, unlike a document editor or a dialog,
            // otherwise leaves focus on its non-editable top-level window.
            let edit = GetDlgItem(h, TARGET);
            if !edit.is_null() {
                SetFocus(edit);
            }
            0
        }
        WM_CREATE => {
            child(
                h,
                w!("STATIC"),
                w!("RustPaste | Native Windows clipboard test"),
                100,
                0,
                [24, 14, 630, 28],
            );
            let source = WS_BORDER | ES_READONLY as u32;
            for (i, s) in [w!("Alpha 123 你好"), w!("Beta 456 日本語"), w!("#3F71DE")]
                .iter()
                .enumerate()
            {
                let y = 47 + 40 * i as i32;
                child(h, w!("EDIT"), *s, 110 + i as i32, source, [24, y, 435, 30]);
                child(
                    h,
                    w!("BUTTON"),
                    w!("Copy"),
                    101 + i as i32,
                    0,
                    [476, y, 144, 30],
                );
            }
            child(
                h,
                w!("BUTTON"),
                w!("Copy image"),
                104,
                0,
                [24, 172, 180, 32],
            );
            child(
                h,
                w!("BUTTON"),
                w!("Copy rich text"),
                105,
                0,
                [215, 172, 180, 32],
            );
            child(
                h,
                w!("BUTTON"),
                w!("Copy other text"),
                106,
                0,
                [406, 172, 214, 32],
            );
            child(
                h,
                w!("STATIC"),
                w!("Paste destination"),
                125,
                0,
                [24, 224, 530, 28],
            );
            child(
                h,
                w!("EDIT"),
                w!(""),
                TARGET,
                WS_BORDER | WS_VSCROLL | ES_MULTILINE as u32 | ES_AUTOVSCROLL as u32,
                [24, 252, 596, 133],
            );
            child(
                h,
                w!("BUTTON"),
                w!("New empty field"),
                107,
                0,
                [24, 398, 235, 32],
            );
            child(h, w!("BUTTON"), w!("Close"), 108, 0, [469, 398, 151, 32]);
            0
        }
        WM_COMMAND => {
            let id = (wp & 0xffff) as i32;
            if wp >> 16 != BN_CLICKED as usize || !(101..=108).contains(&id) {
                return DefWindowProcW(h, msg, wp, lp);
            }
            let edit = GetDlgItem(h, TARGET);
            match id {
                101..=103 => {
                    let src = GetDlgItem(h, 110 + id - 101);
                    SendMessageW(src, EM_SETSEL, 0, -1);
                    SendMessageW(src, WM_COPY, 0, 0);
                }
                104 => {
                    let mut image = image::RgbImage::new(2048, 1024);
                    for (x, y, pixel) in image.enumerate_pixels_mut() {
                        *pixel = image::Rgb([(x / 8) as u8, 180, (y / 4) as u8]);
                    }
                    let _ = media::png(&image::DynamicImage::ImageRgb8(image))
                        .and_then(Output::image)
                        .and_then(|out| out.write(h as isize));
                }
                105 => {
                    let _ = Output::rich(
                        "Gamma 789",
                        rustpaste::clipboard::html_format("<b>Gamma 789</b>"),
                        br"{\rtf1\ansi\b Gamma 789}".to_vec(),
                    )
                    .and_then(|out| out.write(h as isize));
                }
                106 => {
                    let _ = Output::text("Delta 012").and_then(|out| out.write(h as isize));
                }
                107 => {
                    SetWindowTextW(edit, w!(""));
                }
                108 => {
                    DestroyWindow(h);
                    return 0;
                }
                _ => {}
            }
            SetFocus(edit);
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(h, msg, wp, lp),
    }
}
fn main() {
    unsafe {
        let instance = GetModuleHandleW(null());
        let name = w!("RustPaste.Test.Document");
        let wc = WNDCLASSW {
            hInstance: instance,
            lpszClassName: name,
            lpfnWndProc: Some(proc),
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            hbrBackground: 16usize as _,
            ..Default::default()
        };
        if RegisterClassW(&wc) == 0 {
            return;
        }
        let h = CreateWindowExW(
            0,
            name,
            w!("RustPaste - temporary document"),
            WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
            112,
            82,
            665,
            496,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if h.is_null() {
            return;
        }
        SetFocus(GetDlgItem(h, TARGET));
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            if msg.message == WM_KEYDOWN && msg.wParam == VK_ESCAPE as usize {
                DestroyWindow(h);
                continue;
            }
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
