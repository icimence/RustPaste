//! Resolve the clipboard owner's process without opening its windows or reading
//! window titles. Only a short application name and a rendered icon are stored.
use crate::{media, model::Source};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, RgbaImage};
use std::{path::Path, ptr};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND},
    Graphics::Gdi::*,
    System::Threading::*,
    UI::WindowsAndMessaging::*,
};

#[derive(Default, Clone)]
pub struct Program {
    pub key: String,
    path: String,
}
impl Program {
    pub fn of_window(handle: isize) -> Self {
        if handle == 0 {
            return Self::default();
        }
        unsafe {
            let mut pid = 0;
            if GetWindowThreadProcessId(handle as HWND, &mut pid) == 0 {
                return Self::default();
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return Self::default();
            }
            let mut path = vec![0u16; 32768];
            let mut len = path.len() as u32;
            let success = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                path.as_mut_ptr(),
                &mut len,
            );
            CloseHandle(process);
            if success == 0 || len == 0 {
                return Self::default();
            }
            let path = String::from_utf16_lossy(&path[..len as usize]);
            let key = Path::new(&path)
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            Self { key, path }
        }
    }
    pub fn label(&self) -> String {
        let known = match self.key.as_str() {
            "msedge.exe" => "Microsoft Edge",
            "chrome.exe" => "Google Chrome",
            "firefox.exe" => "Firefox",
            "code.exe" => "Visual Studio Code",
            "notepad.exe" => "Notepad",
            "explorer.exe" => "Explorer",
            "applicationframehost.exe" => "Windows",
            "winword.exe" => "Word",
            "excel.exe" => "Excel",
            "powerpnt.exe" => "PowerPoint",
            "outlook.exe" => "Outlook",
            "olk.exe" => "Outlook",
            "snippingtool.exe" | "screenclippinghost.exe" => "Snipping Tool",
            "photos.exe" | "microsoft.photos.exe" => "Photos",
            "weixin.exe" | "wechat.exe" => "WeChat",
            "msedgewebview2.exe" => "WebView2",
            "" => "Windows",
            "rustpaste.exe" => "RustPaste",
            _ => {
                return Path::new(&self.path)
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            }
        };
        known.into()
    }
    pub fn source(&self) -> Source {
        let image = extract_icon(Path::new(&self.path));
        let color = image.as_ref().and_then(palette).unwrap_or_else(|| {
            let n = self
                .key
                .bytes()
                .fold(0usize, |a, b| a.wrapping_mul(31).wrapping_add(b as usize));
            [
                "#0088ff", "#ff8d19", "#34c759", "#5856d6", "#ff383c", "#00a7bf", "#cb30df",
            ][n % 7]
        });
        let icon = image
            .and_then(|i| media::png(&DynamicImage::ImageRgba8(i)).ok())
            .map(|data| format!("data:image/png;base64,{}", STANDARD.encode(data)))
            .unwrap_or_default();
        Source {
            label: self.label(),
            icon,
            color: color.into(),
        }
    }
}
// Map dominant saturated pixels to the same bright family of card header colors
// used by pinboards. Low-alpha borders and white glyphs shouldn't dominate.
fn palette(icon: &RgbaImage) -> Option<&'static str> {
    let colors = [
        "#ff383c", "#ff8d19", "#f8b900", "#34c759", "#00a7bf", "#0088ff", "#5856d6", "#cb30df",
        "#ff2d55",
    ];
    let mut votes = [0u64; 9];
    for p in icon.pixels().filter(|p| p[3] > 150) {
        let [r, g, b, _] = p.0.map(f32::from);
        let hi = r.max(g).max(b);
        let delta = hi - r.min(g).min(b);
        if hi < 75. || delta < 45. {
            continue;
        }
        let hue = 60.
            * if hi == r {
                ((g - b) / delta).rem_euclid(6.)
            } else if hi == g {
                (b - r) / delta + 2.
            } else {
                (r - g) / delta + 4.
            };
        let slot = match hue as u16 {
            0..=14 | 348..=360 => 0,
            15..=39 => 1,
            40..=68 => 2,
            69..=160 => 3,
            161..=192 => 4,
            193..=230 => 5,
            231..=271 => 6,
            272..=321 => 7,
            _ => 8,
        };
        votes[slot] += (delta * hi) as u64;
    }
    let (i, n) = votes.iter().enumerate().max_by_key(|&(_, n)| n)?;
    (*n > 0).then_some(colors[i])
}
fn extract_icon(path: &Path) -> Option<RgbaImage> {
    if !media::is_local(path) {
        return None;
    }
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    use std::os::windows::ffi::OsStrExt;
    const SIDE: i32 = 96;
    unsafe {
        let mut icon = ptr::null_mut();
        let count = PrivateExtractIconsW(
            wide.as_ptr(),
            0,
            SIDE,
            SIDE,
            &mut icon,
            ptr::null_mut(),
            1,
            0,
        );
        if count != 1 || icon.is_null() {
            return None;
        }
        let dc = CreateCompatibleDC(ptr::null_mut());
        if dc.is_null() {
            DestroyIcon(icon);
            return None;
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: SIDE,
                biHeight: -SIDE,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = ptr::null_mut();
        let bmp = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, ptr::null_mut(), 0);
        let mut result = None;
        if !bmp.is_null() && !bits.is_null() {
            let len = (SIDE * SIDE * 4) as usize;
            ptr::write_bytes(bits.cast::<u8>(), 0, len);
            let old = SelectObject(dc, bmp);
            if !old.is_null()
                && DrawIconEx(dc, 0, 0, icon, SIDE, SIDE, 0, ptr::null_mut(), DI_NORMAL) != 0
            {
                GdiFlush();
                let mut data = std::slice::from_raw_parts(bits.cast::<u8>(), len).to_vec();
                for pixel in data.chunks_exact_mut(4) {
                    pixel.swap(0, 2);
                    let a = pixel[3] as u32;
                    if a > 0 && a < 255 {
                        for ch in &mut pixel[..3] {
                            *ch = (*ch as u32 * 255 / a).min(255) as u8;
                        }
                    }
                }
                if data.chunks_exact(4).any(|p| p[3] > 0) {
                    result = RgbaImage::from_raw(SIDE as u32, SIDE as u32, data);
                }
            }
            if !old.is_null() {
                SelectObject(dc, old);
            }
        }
        if !bmp.is_null() {
            DeleteObject(bmp);
        }
        DeleteDC(dc);
        DestroyIcon(icon);
        result
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ignores_white_and_translucent_pixels() {
        let mut icon = RgbaImage::from_pixel(10, 10, image::Rgba([240, 240, 240, 255]));
        icon.put_pixel(2, 3, image::Rgba([15, 140, 255, 255]));
        icon.put_pixel(6, 8, image::Rgba([255, 0, 0, 90]));
        assert_eq!(palette(&icon), Some("#0088ff"));
    }
}
