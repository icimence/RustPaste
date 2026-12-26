//! Layout in monitor coordinates. Only the joined visible surfaces get a
//! top-level HWND. WebView2 keeps a fixed layout viewport inside it, offset
//! by the crop, so opening a popover cannot resize the CSS layout in a loop.
use crate::{
    platform::{self, Rect},
    windows::Target,
};
use anyhow::{ensure, Result};
use serde::Deserialize;
use tauri::{PhysicalPosition, PhysicalSize, Webview, WebviewWindow};
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct Viewport {
    width: f64,
    height: f64,
}
#[derive(Debug, Clone, Copy, PartialEq)]
struct Work {
    left: i32,
    top: i32,
    width: i32,
    height: i32,
    scale: f64,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bounds {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}
impl Bounds {
    pub fn width(self) -> i32 {
        self.right - self.left
    }
    pub fn height(self) -> i32 {
        self.bottom - self.top
    }
    fn join(self, other: Self) -> Self {
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }
    fn local(self, parent: Self) -> Self {
        Self {
            left: self.left - parent.left,
            top: self.top - parent.top,
            right: self.right - parent.left,
            bottom: self.bottom - parent.top,
        }
    }
    fn contains(self, other: Self) -> bool {
        self.left <= other.left
            && self.top <= other.top
            && self.right >= other.right
            && self.bottom >= other.bottom
    }
}
#[derive(Debug, Clone, PartialEq)]
struct Crop {
    bounds: Bounds,
    shapes: Vec<(Bounds, i32)>,
}
impl Work {
    fn monitor(window: &WebviewWindow, target: Option<Target>) -> Result<Self> {
        let cursor = window.cursor_position()?;
        let (x, y) = target
            .and_then(Target::monitor_point)
            .unwrap_or((cursor.x, cursor.y));
        let monitor = window
            .monitor_from_point(x, y)?
            .or(window.primary_monitor()?)
            .ok_or_else(|| anyhow::anyhow!("无法定位显示器工作区"))?;
        let area = monitor.work_area();
        Ok(Self {
            left: area.position.x,
            top: area.position.y,
            width: area.size.width as i32,
            height: area.size.height as i32,
            scale: monitor.scale_factor(),
        })
    }
    fn deck(self, size: u32) -> Rect {
        let w = self.width as f64 / self.scale;
        let h = self.height as f64 / self.scale;
        let side = if size == 0 {
            (w * 0.178).clamp(212., 240.)
        } else {
            size as f64
        };
        let side = side.min(520.).min(h - 104.).min(w - 42.).max(100.).round();
        let inset = if w < 520. { 5. } else { 8. };
        let bar =
            side + (side * 0.28).clamp(48., 74.).round() + (side * 0.1).clamp(14., 34.).round();
        Rect {
            x: inset,
            y: h - inset - bar,
            width: w - 2. * inset,
            height: bar,
            radius: 25.,
        }
    }
    fn pixels(self, r: &Rect) -> Option<Bounds> {
        if ![r.x, r.y, r.width, r.height, r.radius]
            .iter()
            .all(|n| n.is_finite())
        {
            return None;
        }
        let px = |v: f64, limit: i32| (v * self.scale).round().clamp(0., limit as f64) as i32;
        let b = Bounds {
            left: px(r.x, self.width),
            top: px(r.y, self.height),
            right: px(r.x + r.width, self.width),
            bottom: px(r.y + r.height, self.height),
        };
        // No UI surface in this application is an unbounded backdrop.
        (b.width() > 2
            && b.height() > 2
            && !(b.width() >= self.width - 2 && b.height() >= self.height - 2))
            .then_some(b)
    }
    fn crop(self, rects: &[Rect]) -> Result<Crop> {
        ensure!((1..=10).contains(&rects.len()), "无效的面板区域");
        let shapes: Vec<_> = rects
            .iter()
            .filter_map(|r| {
                let bounds = self.pixels(r)?;
                Some((
                    bounds,
                    (r.radius.clamp(0., 90.) * self.scale).round() as i32,
                ))
            })
            .collect();
        let bounds = shapes
            .iter()
            .map(|(b, _)| *b)
            .reduce(Bounds::join)
            .ok_or_else(|| anyhow::anyhow!("面板位于工作区外"))?;
        Ok(Crop { bounds, shapes })
    }
}
#[derive(Default)]
pub struct Layout {
    work: Option<Work>,
    crop: Option<Crop>,
    glass: bool,
}
impl Layout {
    pub fn place(
        &mut self,
        window: &WebviewWindow,
        target: Option<Target>,
        size: u32,
    ) -> Result<bool> {
        let work = Work::monitor(window, target)?;
        ensure!(
            work.width > 0 && work.height > 0 && (0.5..=10.).contains(&work.scale),
            "无效的显示器工作区"
        );
        // Even before first paint and immediately after a hotkey, only the
        // bottom dock may be visible. Never show an unshaped desktop window.
        self.work = Some(work);
        self.crop = None;
        self.fit(window, &[work.deck(size)], None)?;
        Ok(self.glass)
    }
    pub fn fit(
        &mut self,
        window: &WebviewWindow,
        rects: &[Rect],
        viewport: Option<Viewport>,
    ) -> Result<bool> {
        let Some(work) = self.work else {
            return Ok(false);
        };
        if let Some(v) = viewport {
            // Ignore stale frames while moving to a monitor with a different DPI.
            if (v.width * work.scale - work.width as f64).abs() > work.scale + 1.
                || (v.height * work.scale - work.height as f64).abs() > work.scale + 1.
            {
                return Ok(false);
            }
        }
        let crop = work.crop(rects)?;
        if self.crop.as_ref() == Some(&crop) {
            return Ok(true);
        }
        let hwnd = window.hwnd()?.0 as HWND;
        let bounds = crop.bounds;
        let single = crop.shapes.iter().any(|(shape, _)| *shape == bounds);
        // DWM backdrop materials can cover the entire outer rectangle even
        // with SetWindowRgn. Turn the material off BEFORE enlarging for portals.
        if self.glass && !single {
            window_vibrancy::clear_acrylic(window)?;
            self.glass = false;
        }
        let moved = self.crop.as_ref().is_none_or(|prev| prev.bounds != bounds);
        if moved {
            let ok = unsafe {
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    work.left + bounds.left,
                    work.top + bounds.top,
                    bounds.width(),
                    bounds.height(),
                    SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE | SWP_NOCOPYBITS,
                )
            };
            if ok == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
        }
        if single && !self.glass {
            self.glass = platform::glass(window);
        }
        let shapes: Vec<_> = crop
            .shapes
            .iter()
            .map(|&(shape, radius)| {
                let r = shape.local(bounds);
                Rect {
                    x: r.left as f64,
                    y: r.top as f64,
                    width: r.width() as f64,
                    height: r.height() as f64,
                    radius: radius as f64,
                }
            })
            .collect();
        platform::apply_region(hwnd as isize, 1., &shapes)?;
        if moved {
            // WM_SIZE first resizes Wry's child to the parent. Set the fixed
            // viewport after the synchronous Win32 resize, on the UI thread.
            let view: &Webview = window.as_ref();
            view.set_bounds(tauri::Rect {
                position: PhysicalPosition::new(-bounds.left, -bounds.top).into(),
                size: PhysicalSize::new(work.width as u32, work.height as u32).into(),
            })?;
        }
        self.crop = Some(crop);
        Ok(true)
    }
    pub fn guest(&self, surface: &Rect) -> Option<Bounds> {
        let rect = self.work?.pixels(surface)?;
        let crop = self.crop.as_ref()?;
        if !crop.shapes.iter().any(|(b, _)| b.contains(rect)) {
            return None;
        }
        Some(rect.local(crop.bounds))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hotkey_starts_with_a_bounded_dock_at_each_monitor_scale() -> Result<()> {
        for (width, height, scale) in [
            (3840, 2049, 1.5),
            (2560, 1392, 1.),
            (1920, 1032, 1.25),
            (2880, 1728, 2.),
            (1280, 680, 1.),
        ] {
            let w = Work {
                left: -width,
                top: -200,
                width,
                height,
                scale,
            };
            let deck = w.deck(0);
            let b = w.crop(&[deck])?.bounds;
            assert!(b.top > height / 3 && b.bottom < height);
            assert_eq!(height - b.bottom, (scale * 8.).round() as i32);
            assert_eq!(w.left + b.left, -width + (8. * scale).round() as i32);
            assert!(b.width() < width && b.height() < height);
        }
        Ok(())
    }
    #[test]
    fn portals_are_clipped_and_a_fullscreen_overlay_cannot_claim_the_desktop() -> Result<()> {
        let w = Work {
            left: 0,
            top: 0,
            width: 3840,
            height: 2049,
            scale: 1.5,
        };
        let overlay = Rect {
            x: 0.,
            y: 0.,
            width: 2560.,
            height: 1366.,
            radius: 0.,
        };
        assert!(w.crop(std::slice::from_ref(&overlay)).is_err());
        let page = Rect {
            x: 15.,
            y: 320.,
            width: 850.,
            height: 612.,
            radius: 18.,
        };
        let dock = w.deck(0);
        let crop = w.crop(&[overlay, dock, page])?;
        assert_eq!(crop.shapes.len(), 2);
        assert_eq!(crop.bounds.top, 480);
        let layout = Layout {
            work: Some(w),
            crop: Some(crop),
            glass: false,
        };
        let good = Rect {
            x: 30.,
            y: 350.,
            width: 800.,
            height: 550.,
            radius: 0.,
        };
        assert_eq!(layout.guest(&good).unwrap().top, 45);
        assert!(layout.guest(&Rect { x: 1000., ..good }).is_none());
        Ok(())
    }
}
