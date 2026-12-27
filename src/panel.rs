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
impl Crop {
    fn single(&self) -> bool {
        self.shapes.iter().any(|(shape, _)| *shape == self.bounds)
    }
    fn region(&self, hwnd: isize) -> Result<()> {
        let shapes: Vec<_> = self
            .shapes
            .iter()
            .map(|&(shape, radius)| {
                let r = shape.local(self.bounds);
                Rect {
                    x: r.left as f64,
                    y: r.top as f64,
                    width: r.width() as f64,
                    height: r.height() as f64,
                    radius: radius as f64,
                }
            })
            .collect();
        platform::apply_region(hwnd, 1., &shapes)
    }
}
impl Work {
    fn viewport(self, window: &WebviewWindow, bounds: Bounds) -> Result<()> {
        let view: &Webview = window.as_ref();
        view.set_bounds(tauri::Rect {
            position: PhysicalPosition::new(-bounds.left, -bounds.top).into(),
            size: PhysicalSize::new(self.width as u32, self.height as u32).into(),
        })?;
        Ok(())
    }
    fn monitor(window: &WebviewWindow, target: Option<Target>) -> Result<Self> {
        let cursor = window.cursor_position()?;
        let (x, y) = target
            .and_then(Target::monitor_point)
            .unwrap_or((cursor.x, cursor.y));
        let monitor = window
            .monitor_from_point(x, y)?
            .or(window.primary_monitor()?)
            .ok_or_else(|| anyhow::anyhow!("无法定位显示器工作区"))?;
        Ok(Self::from_monitor(&monitor))
    }
    fn from_monitor(monitor: &tauri::Monitor) -> Self {
        let area = monitor.work_area();
        Self {
            left: area.position.x,
            top: area.position.y,
            width: area.size.width as i32,
            height: area.size.height as i32,
            scale: monitor.scale_factor(),
        }
    }
    fn stack(self, origin: PhysicalPosition<i32>, rows: usize) -> Bounds {
        // The user can drag the stack close to an edge before adding items.
        // Keep its absolute position if possible and grow upwards as needed.
        let axis = |start: i32, extent: i32, at: i32, desired: f64| {
            let inset = (12.0 * self.scale).round() as i32;
            let margin = inset.min((extent - 1).max(0) / 2);
            let length = ((desired * self.scale).round() as i32).min(extent - 2 * margin);
            let first = at.clamp(start + margin, start + extent - margin - length);
            (first, first + length)
        };
        let (left, right) = axis(self.left, self.width, origin.x, 282.);
        let height = (64. + rows.min(7) as f64 * 73.).max(142.);
        let (top, bottom) = axis(self.top, self.height, origin.y, height);
        Bounds {
            left,
            top,
            right,
            bottom,
        }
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
        // The dock itself already covers menus painted wholly inside it.
        // Do not invalidate the native region when an inner highlight moves.
        let shapes = if let Some(&outer) = shapes.iter().find(|(r, _)| *r == bounds) {
            vec![outer]
        } else {
            shapes
        };
        Ok(Crop { bounds, shapes })
    }
}
#[derive(Default)]
pub struct Layout {
    work: Option<Work>,
    crop: Option<Crop>,
    glass: bool,
    backdrop: Option<crate::glass::Backdrop>,
    stack_backdrop: Option<crate::glass::Backdrop>,
    serial: u32,
    pending: bool,
    offset: i32,
}
impl Layout {
    pub fn attach_stack(&mut self, window: &WebviewWindow) {
        self.stack_backdrop = self
            .backdrop
            .as_ref()
            .and_then(|main| crate::glass::Backdrop::attach(window, Some(main)).ok());
        if self.stack_backdrop.is_none() {
            platform::glass(window);
        }
    }
    pub fn fit_stack(&mut self, window: &WebviewWindow, rows: usize) -> Result<()> {
        let monitor = window
            .current_monitor()?
            .or(window.primary_monitor()?)
            .ok_or_else(|| anyhow::anyhow!("无法定位粘贴栈工作区"))?;
        let work = Work::from_monitor(&monitor);
        ensure!(
            work.width > 0 && work.height > 0 && work.scale > 0.,
            "无效的粘贴栈工作区"
        );
        let b = work.stack(window.outer_position()?, rows);
        let hwnd = window.hwnd()?.0;
        let ok = unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                b.left,
                b.top,
                b.width(),
                b.height(),
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        // Composition can become unavailable during a graphics driver reset.
        // A cosmetic failure must never prevent access to the active queue.
        if self.stack_backdrop.as_ref().is_some_and(|layer| {
            layer
                .place(b.local(b), (28. * work.scale).round() as i32)
                .and_then(|_| layer.opacity(1.))
                .is_err()
        }) {
            self.stack_backdrop = None;
            platform::glass(window);
        }
        platform::apply_region(
            hwnd as isize,
            work.scale,
            &[Rect {
                x: 0.,
                y: 0.,
                width: b.width() as f64 / work.scale,
                height: b.height() as f64 / work.scale,
                radius: 28.,
            }],
        )
    }

    /// A visible HWND is needed for reliable WebView2 frame callbacks. Keep
    /// its region empty and its material off until the first committed frame.
    pub fn prepare(
        &mut self,
        window: &WebviewWindow,
        target: Option<Target>,
        size: u32,
    ) -> Result<u32> {
        crate::glass::opacity(window, 0)?;
        platform::empty_region(window.hwnd()?.0 as isize)?;
        if let Some(layer) = &self.backdrop {
            let _ = layer.opacity(0.);
        } else if self.glass {
            crate::glass::set(window, false);
            self.glass = false;
        }
        self.serial = self.serial.wrapping_add(1).max(1);
        self.pending = true;
        self.place(window, target, size)?;
        Ok(self.serial)
    }
    pub fn before_paint(&self, window: &WebviewWindow) -> Result<()> {
        if let (Some(work), Some(crop)) = (self.work, &self.crop) {
            work.viewport(window, crop.bounds)?;
        }
        Ok(())
    }
    // No WM_SIZE, independent CSS transforms or repeated material changes here.
    // The whole composed HWND fades and travels within the bottom inset.
    pub fn present(&mut self, window: &WebviewWindow, ticket: u32, fraction: f64) -> Result<bool> {
        if ticket == 0 || ticket != self.serial || !fraction.is_finite() {
            return Ok(false);
        }
        let (Some(work), Some(crop)) = (self.work, &self.crop) else {
            return Ok(false);
        };
        let b = crop.bounds;
        let dock = crop.single()
            && b.width() > work.width * 4 / 5
            && b.bottom >= work.height - (work.scale * 12.) as i32;
        let fraction = if dock { fraction.clamp(0., 1.) } else { 1. };
        let lift = (work.height - b.bottom).clamp(0, (work.scale * 10.).round() as i32);
        let offset = ((1. - fraction) * lift as f64).round() as i32;
        let hwnd = window.hwnd()?.0 as HWND;
        if offset != self.offset {
            let ok = unsafe {
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    work.left + b.left,
                    work.top + b.top + offset,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
                )
            };
            if ok == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
        }
        if self.pending {
            crop.region(hwnd as isize)?;
        }
        crate::glass::opacity(window, (fraction * 255.).round() as u8)?;
        // A composition effect may be visible even when the client is still
        // at zero alpha. Attach it only after the first content-bearing frame.
        if let Some(layer) = &self.backdrop {
            let _ = layer.opacity(fraction);
        } else if fraction >= 0.35 && crop.single() && !self.glass {
            self.glass = platform::glass(window);
        }
        self.offset = offset;
        self.pending = false;
        Ok(dock)
    }
    pub fn place(
        &mut self,
        window: &WebviewWindow,
        target: Option<Target>,
        size: u32,
    ) -> Result<bool> {
        if self.work.is_none() {
            // With Tauri's child-webview runtime the layout viewport has a
            // single owner. Disable proportional resizing before the first
            // host resize; otherwise a popup recursively moves its own anchor.
            let view: &Webview = window.as_ref();
            view.set_auto_resize(false)?;
            platform::desktop_input(window)?;
            crate::glass::borderless(window)?;
            self.backdrop = crate::glass::Backdrop::attach(window, None).ok();
            self.glass = self.backdrop.is_some();
        }
        let work = Work::monitor(window, target)?;
        ensure!(
            work.width > 0 && work.height > 0 && (0.5..=10.).contains(&work.scale),
            "无效的显示器工作区"
        );
        // Even before first paint and immediately after a hotkey, only the
        // bottom dock may be visible. Never show an unshaped desktop window.
        if self.work != Some(work) || self.offset != 0 {
            self.crop = None;
        }
        self.work = Some(work);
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
                // A stale measurement must never resize its source. The next
                // monitor-sized frame arrives through the normal resize event.
                return Ok(false);
            }
        }
        let crop = work.crop(rects)?;
        if self.crop.as_ref() == Some(&crop) {
            return Ok(true);
        }
        let hwnd = window.hwnd()?.0 as HWND;
        let bounds = crop.bounds;
        let single = crop.single() && !self.pending;
        // DWM backdrop materials can cover the entire outer rectangle even
        // with SetWindowRgn. Turn the material off BEFORE enlarging for portals.
        if self.backdrop.is_none() && self.glass && !single {
            crate::glass::set(window, false);
            self.glass = false;
        }
        let moved = self.offset != 0 || self.crop.as_ref().is_none_or(|prev| prev.bounds != bounds);
        self.offset = 0;
        if moved {
            let ok = unsafe {
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    work.left + bounds.left,
                    work.top + bounds.top,
                    bounds.width(),
                    bounds.height(),
                    SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE,
                )
            };
            if ok == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
        }
        if let (Some(layer), Some((r, radius))) = (
            &self.backdrop,
            crop.shapes.iter().max_by_key(|(r, _)| r.width()),
        ) {
            if layer.place(r.local(bounds), *radius).is_err() {
                self.backdrop = None;
                self.glass = false;
            }
        }
        if single && !self.glass {
            self.glass = platform::glass(window);
        }
        if self.pending {
            platform::empty_region(hwnd as isize)?;
        } else {
            crop.region(hwnd as isize)?;
        }
        if moved {
            // The viewport retains the monitor's size and moves oppositely
            // to the host, so the dock stays fixed in screen coordinates.
            work.viewport(window, bounds)?;
        }
        self.crop = Some(crop);
        Ok(true)
    }
    #[cfg(feature = "ui-verification")]
    pub fn brush_geometry(&self, stack: bool) -> Option<[f32; 6]> {
        let layer = if stack {
            &self.stack_backdrop
        } else {
            &self.backdrop
        };
        layer.as_ref()?.geometry().ok()
    }
    pub fn has_backdrop(&self) -> bool {
        self.backdrop.is_some()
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
    fn growing_stack_respects_taskbar_and_negative_monitor_origins() {
        for (width, height, scale) in [
            (3840, 2088, 1.5),
            (1280, 680, 1.25),
            (900, 600, 1.),
            (1920, 1080, 2.),
            (400, 300, 1.),
        ] {
            let work = Work {
                left: -width,
                top: -height,
                width,
                height,
                scale,
            };
            for rows in [0, 1, 2, 7, 8, 100] {
                let b = work.stack(PhysicalPosition::new(-250, -128), rows);
                assert!(b.left > -width && b.top > -height && b.right < 0 && b.bottom < 0);
                assert!(b.width() > 0 && b.height() > 0);
                assert_eq!(work.stack(PhysicalPosition::new(b.left, b.top), rows), b);
            }
        }
    }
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
            ..Default::default()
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
