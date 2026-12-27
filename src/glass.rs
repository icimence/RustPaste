//! Windows composition for the bounded, transparent panel. This is deliberately
//! independent of DWMWA_SYSTEMBACKDROP_TYPE: the automatic transient material
//! has an opaque fallback across the whole bounding box on some Windows builds.
mod backdrop;
pub(crate) use backdrop::Backdrop;
use std::sync::OnceLock;
use tauri::WebviewWindow;
use windows_sys::{
    core::w,
    Win32::{
        Foundation::HWND,
        Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED},
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::*,
        },
    },
};

const WCA_ACCENT_POLICY: i32 = 19;
const ACCENT_DISABLED: u32 = 0;
const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;
// An alpha of zero disables this type of acrylic. Use one unit of alpha
// here; only the matching rounded CSS surface supplies the visible tint.
const ACRYLIC_ABGR: u32 = 0x01ff_ffff;
#[repr(C)]
struct Accent {
    state: u32,
    flags: u32,
    tint: u32,
    animation: u32,
}
#[repr(C)]
struct Attribute {
    attribute: i32,
    data: *mut Accent,
    size: usize,
}
type Apply = unsafe extern "system" fn(HWND, *mut Attribute) -> i32;
fn composition_api() -> Option<Apply> {
    static APPLY: OnceLock<Option<Apply>> = OnceLock::new();
    *APPLY.get_or_init(|| unsafe {
        // Use the already-loaded system module. If the optional composition
        // API is unavailable the app can still use a plain translucent pane.
        let module = GetModuleHandleW(w!("user32.dll"));
        if module.is_null() {
            return None;
        }
        let address = GetProcAddress(module, c"SetWindowCompositionAttribute".as_ptr().cast())?;
        Some(std::mem::transmute::<
            unsafe extern "system" fn() -> isize,
            Apply,
        >(address))
    })
}
pub fn set(window: &WebviewWindow, enabled: bool) -> bool {
    let Some(apply) = composition_api() else {
        return false;
    };
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let mut accent = Accent {
        state: if enabled {
            ACCENT_ENABLE_ACRYLICBLURBEHIND
        } else {
            ACCENT_DISABLED
        },
        flags: 0,
        tint: if enabled { ACRYLIC_ABGR } else { 0 },
        animation: 0,
    };
    let mut data = Attribute {
        attribute: WCA_ACCENT_POLICY,
        data: &mut accent,
        size: std::mem::size_of::<Accent>(),
    };
    // Both structures live for the entire synchronous user32 call.
    unsafe { apply(hwnd.0, &mut data) != 0 }
}
// Keep the custom panel borderless *through* focus changes. Tao recomputes
// its window styles on show/hide, including caption bits on some Windows builds.
const SUBCLASS: usize = 0x5250;
fn strip(which: i32, style: u32) -> u32 {
    match which {
        GWL_STYLE => {
            (style & !(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX))
                | WS_POPUP
        }
        GWL_EXSTYLE => {
            (style
                & !(WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_DLGMODALFRAME | WS_EX_STATICEDGE))
                | WS_EX_LAYERED
        }
        _ => style,
    }
}
unsafe extern "system" fn chrome(
    hwnd: HWND,
    msg: u32,
    wp: usize,
    lp: isize,
    id: usize,
    _: usize,
) -> isize {
    match msg {
        WM_STYLECHANGING if lp != 0 => {
            let style = &mut *(lp as *mut STYLESTRUCT);
            style.styleNew = strip(wp as i32, style.styleNew);
        }
        // Deliver activation to Tao normally. -1 tells DefWindowProc not
        // to draw the standard inactive title bar over our transparent frame.
        WM_NCACTIVATE => return DefSubclassProc(hwnd, msg, wp, -1),
        WM_NCPAINT => return 0,
        WM_ERASEBKGND => return 1,
        WM_NCDESTROY => {
            RemoveWindowSubclass(hwnd, Some(chrome), id);
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}
pub fn opacity(window: &WebviewWindow, alpha: u8) -> anyhow::Result<()> {
    let hwnd = window.hwnd()?.0;
    if unsafe { SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
/// Install once, on the creating thread, while the panel is hidden.
pub fn borderless(window: &WebviewWindow) -> anyhow::Result<()> {
    let hwnd = window.hwnd()?.0;
    unsafe {
        // Do not layer the shell's restore transition over our own fade.
        // This is scoped to this one HWND, never to the user's OS settings.
        let disabled = 1i32;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED as u32,
            (&disabled as *const i32).cast(),
            std::mem::size_of_val(&disabled) as u32,
        );
        if SetWindowSubclass(hwnd, Some(chrome), SUBCLASS, 0) == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        for attr in [GWL_STYLE, GWL_EXSTYLE] {
            let old = GetWindowLongW(hwnd, attr) as u32;
            let next = strip(attr, old);
            if old != next {
                SetWindowLongW(hwnd, attr, next as i32);
            }
        }
        if SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_NOZORDER
                | SWP_NOACTIVATE
                | SWP_NOSIZE
                | SWP_NOMOVE
                | SWP_NOOWNERZORDER
                | SWP_FRAMECHANGED,
        ) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    opacity(window, 255)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn activation_cannot_restore_decorations_or_drop_transparency() {
        let frame = WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
        let edges = WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_DLGMODALFRAME | WS_EX_STATICEDGE;
        for state in [0, WS_VISIBLE, WS_DISABLED, WS_VISIBLE | WS_CLIPCHILDREN] {
            let style = strip(GWL_STYLE, state | frame);
            assert_eq!(style, WS_POPUP | state);
            assert_eq!(strip(GWL_STYLE, style), style);
        }
        let ex = strip(GWL_EXSTYLE, WS_EX_TOPMOST | WS_EX_TOOLWINDOW | edges);
        assert_eq!(ex, WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED);
        assert_eq!(strip(GWL_EXSTYLE, ex), ex);
    }
}
