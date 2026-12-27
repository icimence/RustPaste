//! Paint native blur only under the rounded dock. The desktop target sits
//! below the WebView2 children and never extends into the transparent gap.
use crate::panel::Bounds;
use anyhow::{ensure, Result};
use std::sync::Arc;
use windows_api::{
    core::Interface,
    System::{DispatcherQueue, DispatcherQueueController},
    Win32::{
        Foundation::HWND,
        System::WinRT::{
            Composition::ICompositorDesktopInterop, CreateDispatcherQueueController,
            DispatcherQueueOptions, DQTAT_COM_STA, DQTYPE_THREAD_CURRENT,
        },
    },
    UI::Composition::{
        CompositionRoundedRectangleGeometry, Compositor, Desktop::DesktopWindowTarget, SpriteVisual,
    },
};
use windows_numerics::{Vector2, Vector3};
use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_HOSTBACKDROPBRUSH};

pub(crate) struct Backdrop {
    visual: SpriteVisual,
    shape: CompositionRoundedRectangleGeometry,
    target: DesktopWindowTarget,
    device: Arc<Device>,
}

struct Device {
    compositor: Compositor,
    dispatcher: Option<DispatcherQueueController>,
}
impl Drop for Device {
    fn drop(&mut self) {
        let _ = self.compositor.Close();
        // Never close a dispatcher created by Tauri or another UI component.
        if let Some(owned) = self.dispatcher.take() {
            let _ = owned.ShutdownQueueAsync();
        }
    }
}
impl Drop for Backdrop {
    fn drop(&mut self) {
        let _ = self.target.Close();
    }
}
impl Backdrop {
    pub(crate) fn attach(window: &tauri::WebviewWindow, shared: Option<&Self>) -> Result<Self> {
        let hwnd = window.hwnd()?.0;
        let enable = 1i32;
        let result = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_HOSTBACKDROPBRUSH as u32,
                (&enable as *const i32).cast(),
                4,
            )
        };
        ensure!(result >= 0, "Host backdrop brush unavailable");
        let device = if let Some(main) = shared {
            main.device.clone()
        } else {
            let dispatcher = if DispatcherQueue::GetForCurrentThread().is_ok() {
                None
            } else {
                Some(unsafe {
                    CreateDispatcherQueueController(DispatcherQueueOptions {
                        dwSize: size_of::<DispatcherQueueOptions>() as u32,
                        threadType: DQTYPE_THREAD_CURRENT,
                        apartmentType: DQTAT_COM_STA,
                    })?
                })
            };
            Arc::new(Device {
                compositor: Compositor::new()?,
                dispatcher,
            })
        };
        let compositor = &device.compositor;
        let interop = compositor.cast::<ICompositorDesktopInterop>()?;
        let target = unsafe { interop.CreateDesktopWindowTarget(HWND(hwnd), false)? };
        let shape = compositor.CreateRoundedRectangleGeometry()?;
        let clip = compositor.CreateGeometricClipWithGeometry(&shape)?;
        let visual = compositor.CreateSpriteVisual()?;
        visual.SetClip(&clip)?;
        visual.SetBrush(&compositor.CreateHostBackdropBrush()?)?;
        visual.SetOpacity(0.)?;
        target.SetRoot(&visual)?;
        Ok(Self {
            visual,
            shape,
            target,
            device,
        })
    }
    pub(crate) fn place(&self, b: Bounds, radius: i32) -> Result<()> {
        let size = Vector2 {
            X: b.width() as f32,
            Y: b.height() as f32,
        };
        let r = radius as f32;
        self.shape.SetSize(size)?;
        self.shape.SetCornerRadius(Vector2 { X: r, Y: r })?;
        self.visual.SetSize(size)?;
        self.visual.SetOffset(Vector3 {
            X: b.left as f32,
            Y: b.top as f32,
            Z: 0.,
        })?;
        Ok(())
    }
    #[cfg(feature = "ui-verification")]
    pub(crate) fn geometry(&self) -> Result<[f32; 6]> {
        let offset = self.visual.Offset()?;
        let size = self.visual.Size()?;
        let radius = self.shape.CornerRadius()?;
        Ok([
            offset.X,
            offset.Y,
            size.X,
            size.Y,
            radius.X,
            self.visual.Opacity()?,
        ])
    }
    pub(crate) fn opacity(&self, fraction: f64) -> Result<()> {
        self.visual.SetOpacity(fraction as f32)?;
        Ok(())
    }
}
