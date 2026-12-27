use crate::media;
use anyhow::{anyhow, ensure, Context, Result};
use serde::Deserialize;
use std::os::windows::ffi::OsStrExt;
use tauri::WebviewWindow;
use windows_api::{
    core::{factory, HSTRING},
    Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Security::Credentials::UI::{
        UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
    },
    Storage::Streams::DataWriter,
    Win32::{
        Foundation::HWND as NativeHwnd,
        System::WinRT::{
            IUserConsentVerifierInterop, RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED,
        },
    },
};
use windows_future::IAsyncOperation;
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, HWND},
        Graphics::Gdi::*,
        System::Registry::*,
        UI::WindowsAndMessaging::*,
    },
};

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}
pub fn apply_region(hwnd: isize, scale: f64, rects: &[Rect]) -> Result<()> {
    ensure!(
        (1..=10).contains(&rects.len()) && (0.5..=10.).contains(&scale),
        "无效的窗口布局"
    );
    let px = |n: f64| (n.clamp(-50_000., 50_000.) * scale).round() as i32;
    // Crop the actual native window, not just the WebView, so uncovered parts
    // of other apps receive their mouse events even while a popover is open.
    unsafe {
        let group = CreateRectRgn(0, 0, 0, 0);
        ensure!(!group.is_null(), "无法创建窗口区域");
        for r in rects {
            let diameter = px(2. * r.radius.clamp(0., 90.));
            let region = CreateRoundRectRgn(
                px(r.x),
                px(r.y),
                px(r.x + r.width) + 1,
                px(r.y + r.height) + 1,
                diameter,
                diameter,
            );
            if region.is_null() {
                DeleteObject(group);
                return Err(anyhow!("无法创建圆角区域"));
            }
            let joined = CombineRgn(group, group, region, RGN_OR);
            DeleteObject(region);
            if joined == 0 {
                DeleteObject(group);
                return Err(anyhow!("无法合成窗口区域"));
            }
        }
        // On success ownership of the union passes to Windows.
        if SetWindowRgn(hwnd as HWND, group, 1) == 0 {
            DeleteObject(group);
            return Err(std::io::Error::last_os_error().into());
        }
    }
    Ok(())
}
pub fn empty_region(hwnd: isize) -> Result<()> {
    unsafe {
        let r = CreateRectRgn(0, 0, 0, 0);
        ensure!(!r.is_null(), "无法初始化窗口裁剪");
        if SetWindowRgn(hwnd as HWND, r, 0) == 0 {
            DeleteObject(r);
            return Err(std::io::Error::last_os_error().into());
        }
    }
    Ok(())
}
pub fn glass(window: &WebviewWindow) -> bool {
    crate::glass::set(window, true)
}
/// Reserve browser shortcuts such as Find and Reload for RustPaste. Normal
/// editing commands are still handled by the focused text control.
pub fn desktop_input(window: &WebviewWindow) -> Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Settings3, ICoreWebView2Settings5,
    };
    use windows_api::core::Interface;
    if window.label() == "main" {
        crate::accelerators::attach(window)?;
    }
    window.with_webview(|host| unsafe {
        let Ok(settings) = host.controller().CoreWebView2().and_then(|v| v.Settings()) else {
            return;
        };
        if let Ok(accelerators) = settings.cast::<ICoreWebView2Settings3>() {
            let _ = accelerators.SetAreBrowserAcceleratorKeysEnabled(false);
        }
        let _ = settings.SetIsZoomControlEnabled(false);
        if let Ok(zoom) = settings.cast::<ICoreWebView2Settings5>() {
            let _ = zoom.SetIsPinchZoomEnabled(false);
        }
    })?;
    Ok(())
}
pub fn privacy(window: &WebviewWindow, allow_capture: bool) -> Result<()> {
    let affinity = if allow_capture {
        WDA_NONE
    } else {
        WDA_EXCLUDEFROMCAPTURE
    };
    let handle = window.hwnd()?.0;
    let ok = unsafe { SetWindowDisplayAffinity(handle, affinity) };
    ensure!(allow_capture || ok != 0, "此设备无法启用屏幕捕获保护");
    Ok(())
}
fn sign_in_command(exe: &std::path::Path) -> Vec<u16> {
    "\"".encode_utf16()
        .chain(exe.as_os_str().encode_wide())
        .chain("\" --background\0".encode_utf16())
        .collect()
}
// Only called when the user explicitly changes the launch-at-sign-in switch.
pub fn launch_at_sign_in(enabled: bool) -> Result<()> {
    const PATH: *const u16 = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    const NAME: *const u16 = w!("RustPaste");
    let result = if enabled {
        let exe = std::env::current_exe()?;
        let value = sign_in_command(&exe);
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                PATH,
                NAME,
                REG_SZ,
                value.as_ptr().cast(),
                size_of_val(value.as_slice()) as u32,
            )
        }
    } else {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, PATH, NAME) }
    };
    ensure!(
        result == ERROR_SUCCESS || (!enabled && result == ERROR_FILE_NOT_FOUND),
        "无法更改登录时启动选项"
    );
    Ok(())
}

pub(crate) struct Apartment;
impl Apartment {
    pub(crate) fn start() -> Result<Self> {
        unsafe {
            RoInitialize(RO_INIT_MULTITHREADED)?;
        }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            RoUninitialize();
        }
    }
}
// Run these on a worker thread. Neither a system confirmation prompt nor OCR
// should occupy the app event loop or hold the database mutex.
fn hello_supported(_apartment: &Apartment) -> Result<bool> {
    Ok(UserConsentVerifier::CheckAvailabilityAsync()?.get()?
        == UserConsentVerifierAvailability::Available)
}
#[cfg(feature = "ui-verification")]
pub fn hello_available() -> Result<bool> {
    hello_supported(&Apartment::start()?)
}
pub fn verify(parent: isize) -> Result<bool> {
    let apartment = Apartment::start()?;
    ensure!(
        hello_supported(&apartment)?,
        "此设备尚未配置 Windows Hello，无法验证身份"
    );
    let verifier: IUserConsentVerifierInterop = factory::<UserConsentVerifier, _>()?;
    let op: IAsyncOperation<UserConsentVerificationResult> = unsafe {
        verifier.RequestVerificationForWindowAsync(
            NativeHwnd(parent as _),
            &HSTRING::from("RustPaste · 验证身份以访问锁定的收藏板"),
        )?
    };
    Ok(op.get()? == UserConsentVerificationResult::Verified)
}
pub fn ocr(bytes: &[u8]) -> Result<String> {
    let _apartment = Apartment::start()?;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .context("请在 Windows 中安装可用的 OCR 语言包")?;
    let limit = OcrEngine::MaxImageDimension()?.min(4096);
    let image = media::decode(bytes, false)?;
    let image = if image.width() > limit || image.height() > limit {
        image.thumbnail(limit, limit)
    } else {
        image
    };
    let gray = image.into_luma8();
    let writer = DataWriter::new()?;
    writer.WriteBytes(gray.as_raw())?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &writer.DetachBuffer()?,
        BitmapPixelFormat::Gray8,
        gray.width() as i32,
        gray.height() as i32,
    )?;
    let result = engine.RecognizeAsync(&bitmap)?.get()?;
    let lines = result.Lines()?;
    let mut text = Vec::new();
    for i in 0..lines.Size()? {
        text.push(lines.GetAt(i)?.Text()?.to_string());
    }
    Ok(text.join("\r\n"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn sign_in_is_quoted_accepts_unicode_and_starts_in_background() {
        let path = std::path::Path::new(r"C:\应用 程序\RustPaste.exe");
        let command = super::sign_in_command(path);
        assert_eq!(
            String::from_utf16(&command).unwrap(),
            format!("\"{}\" --background\0", path.display())
        );
    }
}
