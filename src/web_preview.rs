//! Live read-only Quick Look for an explicitly selected link. A dedicated
//! InPrivate WebView2 controller is a native child, not a Tauri webview.
//! It has no IPC, app scripts, permissions or host objects. The main view
//! retains focus and sends only bounded scroll deltas, never a URL or script.
use crate::{
    model::Kind,
    panel::Bounds,
    platform::{self, Rect},
    runtime::Runtime,
};
use anyhow::{ensure, Result};
use serde::Deserialize;
use std::{cell::RefCell, ptr};
use tauri::{Emitter, Manager, WebviewWindow};
use url::{Host, Url};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows_api::{
    core::{w, Interface, BOOL, HSTRING, PWSTR},
    Win32::Foundation::{HWND as NativeHwnd, RECT},
};
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

#[derive(Deserialize)]
pub struct Request {
    id: String,
    token: String,
    pub bounds: Rect,
}
struct Page {
    token: String,
    host: isize,
    bounds: Bounds,
    controller: Option<ICoreWebView2Controller>,
    visible: bool,
}
thread_local! {
    // WebView2 controllers are apartment bound and must never cross threads.
    static OPEN: RefCell<Option<Page>> = const {RefCell::new(None)};
}
impl Drop for Page {
    fn drop(&mut self) {
        unsafe {
            if let Some(controller) = self.controller.take() {
                let _ = controller.SetIsVisible(false);
                let _ = controller.Close();
            }
            DestroyWindow(self.host as HWND);
        }
    }
}
impl Page {
    fn position(&mut self, b: Bounds) -> Result<()> {
        self.bounds = b;
        let width = b.width();
        let height = b.height();
        ensure!(width > 10 && height > 10, "网页区域太小");
        unsafe {
            let shown = if self.visible {
                SWP_SHOWWINDOW
            } else {
                SWP_HIDEWINDOW
            };
            ensure!(
                SetWindowPos(
                    self.host as HWND,
                    HWND_TOP,
                    b.left,
                    b.top,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_NOOWNERZORDER | shown
                ) != 0,
                "无法放置网页"
            );
            platform::apply_region(
                self.host,
                1.,
                &[Rect {
                    x: 0.,
                    y: 0.,
                    width: width as f64,
                    height: height as f64,
                    radius: 12.,
                }],
            )?;
            if let Some(ctrl) = &self.controller {
                ctrl.SetBounds(RECT {
                    left: 0,
                    top: 0,
                    right: width,
                    bottom: height,
                })?;
                ctrl.NotifyParentWindowPositionChanged()?;
            }
        }
        Ok(())
    }
}

fn allowed(uri: &str) -> bool {
    let Ok(url) = Url::parse(uri) else {
        return false;
    };
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return false;
    }
    match url.host() {
        Some(Host::Domain(host)) => {
            let name = host.trim_end_matches('.');
            name.contains('.')
                && ![
                    ".localhost",
                    ".local",
                    ".internal",
                    ".home.arpa",
                    ".lan",
                    ".localdomain",
                ]
                .iter()
                .any(|suffix| name.ends_with(suffix))
        }
        Some(Host::Ipv4(a)) => crate::links::public(a.into()),
        Some(Host::Ipv6(a)) => crate::links::public(a.into()),
        None => false,
    }
}
fn link(runtime: &Runtime, request: &Request) -> Option<Url> {
    let s = runtime.session();
    if s.closed_at.is_some() || !s.db.config.started || !s.db.config.prefs.web_quick_look {
        return None;
    }
    let row = s.db.get(&request.id).ok()?;
    if row.kind != Kind::Link || s.db.config.locked(&row.board) || !allowed(row.text.trim()) {
        return None;
    }
    Url::parse(row.text.trim()).ok()
}
fn status(window: &WebviewWindow, token: &str, phase: &str) {
    let _ = window.emit_to(
        "main",
        "web-page",
        serde_json::json!({"token":token,"phase":phase}),
    );
}
fn current(token: &str) -> bool {
    OPEN.with_borrow(|page| page.as_ref().is_some_and(|p| p.token == token))
}
fn close_on_ui() {
    let previous = OPEN.with_borrow_mut(Option::take);
    drop(previous);
}
pub fn close(app: &tauri::AppHandle) {
    let _ = app.run_on_main_thread(close_on_ui);
}
pub fn sync(
    window: &WebviewWindow,
    request: Option<Request>,
    bounds: Option<Bounds>,
) -> Result<()> {
    let Some(req) = request else {
        close(window.app_handle());
        return Ok(());
    };
    ensure!(
        req.token.len() <= 96 && !req.token.is_empty(),
        "无效的网页请求"
    );
    let runtime = window.state::<Runtime>();
    let Some((url, bounds)) = link(&runtime, &req).zip(bounds) else {
        close(window.app_handle());
        status(window, &req.token, "blocked");
        return Ok(());
    };
    let panel = window.clone();
    let parent = runtime.panel;
    window.with_webview(move |native| {
        let token = req.token;
        if panel.state::<Runtime>().session().closed_at.is_some() {
            close_on_ui();
            return;
        }
        let result = (|| -> Result<()> {
            if current(&token) {
                return OPEN.with_borrow_mut(|page| page.as_mut().unwrap().position(bounds));
            }
            close_on_ui();
            let env = native.environment();
            start(&panel, &env, token.clone(), parent, bounds, url)
        })();
        if result.is_err() {
            close_on_ui();
            status(&panel, &token, "failed");
        }
    })?;
    Ok(())
}
fn start(
    panel: &WebviewWindow,
    env: &ICoreWebView2Environment,
    token: String,
    parent: isize,
    bounds: Bounds,
    url: Url,
) -> Result<()> {
    let api: ICoreWebView2Environment10 = env.cast()?;
    let options = unsafe { api.CreateCoreWebView2ControllerOptions()? };
    unsafe {
        options.SetProfileName(w!("RustPasteQuickLook"))?;
        options.SetIsInPrivateModeEnabled(true)?;
    }
    let host = unsafe {
        CreateWindowExW(
            WS_EX_NOACTIVATE,
            windows_sys::core::w!("STATIC"),
            ptr::null(),
            WS_CHILD | WS_DISABLED | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            bounds.left,
            bounds.top,
            bounds.width(),
            bounds.height(),
            parent as HWND,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null(),
        )
    };
    ensure!(!host.is_null(), "无法创建独立网页");
    let mut page = Page {
        token: token.clone(),
        host: host as isize,
        bounds,
        controller: None,
        visible: false,
    };
    page.position(bounds)?;
    OPEN.with_borrow_mut(|slot| *slot = Some(page));
    let window = panel.clone();
    let environment = env.clone();
    let callback = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
        move |result, controller| {
            let Some(ctrl) = controller else {
                if current(&token) {
                    status(&window, &token, "failed");
                }
                return Ok(());
            };
            if !current(&token) {
                unsafe {
                    let _ = ctrl.Close();
                }
                return Ok(());
            }
            let built = (|| -> Result<()> {
                result?;
                let view = unsafe { ctrl.CoreWebView2()? };
                configure(&environment, &ctrl, &view, &window, &token)?;
                OPEN.with_borrow_mut(|slot| {
                    let page = slot.as_mut().unwrap();
                    page.controller = Some(ctrl.clone());
                    page.position(page.bounds)
                })?;
                unsafe {
                    ctrl.SetIsVisible(true)?;
                    view.Navigate(&HSTRING::from(url.as_str()))?;
                }
                Ok(())
            })();
            if built.is_err() {
                status(&window, &token, "failed");
            }
            Ok(())
        },
    ));
    unsafe {
        api.CreateCoreWebView2ControllerWithOptions(NativeHwnd(host), &options, &callback)?;
    }
    Ok(())
}
fn reveal(panel: &WebviewWindow, token: &str) {
    let ok = OPEN.with_borrow_mut(|slot| {
        let Some(page) = slot.as_mut().filter(|page| page.token == token) else {
            return false;
        };
        if page.visible {
            return false;
        }
        page.visible = true;
        page.position(page.bounds).is_ok()
    });
    if ok {
        status(panel, token, "ready")
    }
}
fn configure(
    env: &ICoreWebView2Environment,
    ctrl: &ICoreWebView2Controller,
    view: &ICoreWebView2,
    window: &WebviewWindow,
    token: &str,
) -> Result<()> {
    let mut event = 0;
    unsafe {
        let settings = view.Settings()?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        settings.SetIsZoomControlEnabled(false)?;
        settings.SetIsBuiltInErrorPageEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings3>()?
            .SetAreBrowserAcceleratorKeysEnabled(false)?;
        let privacy = settings.cast::<ICoreWebView2Settings4>()?;
        privacy.SetIsGeneralAutofillEnabled(false)?;
        privacy.SetIsPasswordAutosaveEnabled(false)?;
        ctrl.cast::<ICoreWebView2Controller4>()?
            .SetAllowExternalDrop(false)?;
        view.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;
        // Websites can render with their own CSS and JS. Keep the viewer
        // inert: no popups, downloads, permission, external-app or auth prompts.
        view.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(a) = args {
                    a.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut event,
        )?;
        view.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(a) = args {
                    a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
                Ok(())
            })),
            &mut event,
        )?;
        view.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                if let Some(a) = args {
                    a.SetCancel(true)?;
                    a.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut event,
        )?;
        view.cast::<ICoreWebView2_5>()?
            .add_ClientCertificateRequested(
                &ClientCertificateRequestedEventHandler::create(Box::new(|_, args| {
                    if let Some(a) = args {
                        a.SetCancel(true)?;
                        a.SetHandled(true)?;
                    }
                    Ok(())
                })),
                &mut event,
            )?;
        view.cast::<ICoreWebView2_10>()?
            .add_BasicAuthenticationRequested(
                &BasicAuthenticationRequestedEventHandler::create(Box::new(|_, args| {
                    if let Some(a) = args {
                        a.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut event,
            )?;
        if let Ok(web) = view.cast::<ICoreWebView2_14>() {
            web.add_ServerCertificateErrorDetected(
                &ServerCertificateErrorDetectedEventHandler::create(Box::new(|_, args| {
                    if let Some(a) = args {
                        a.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL)?;
                    }
                    Ok(())
                })),
                &mut event,
            )?;
        }
        if let Ok(web) = view.cast::<ICoreWebView2_18>() {
            web.add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    if let Some(a) = args {
                        a.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut event,
            )?;
        }
        let nav = NavigationStartingEventHandler::create(Box::new(|_, args| {
            if let Some(a) = args {
                let mut uri = PWSTR::null();
                a.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                if !allowed(&uri) {
                    a.SetCancel(true)?;
                }
            }
            Ok(())
        }));
        view.add_NavigationStarting(&nav, &mut event)?;
        view.add_FrameNavigationStarting(&nav, &mut event)?;
        // Never let even a subresource address an app origin or literal local host.
        let environment = env.clone();
        view.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        view.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(a) = args {
                    let mut uri = PWSTR::null();
                    a.Request()?.Uri(&mut uri)?;
                    let uri = take_pwstr(uri);
                    if !allowed(&uri) && !uri.starts_with("data:") && !uri.starts_with("blob:") {
                        let blocked = environment.CreateWebResourceResponse(
                            None,
                            403,
                            w!("Blocked"),
                            w!(""),
                        )?;
                        a.SetResponse(&blocked)?;
                    }
                }
                Ok(())
            })),
            &mut event,
        )?;
        let (w, t) = (window.clone(), token.to_owned());
        view.cast::<ICoreWebView2_2>()?.add_DOMContentLoaded(
            &DOMContentLoadedEventHandler::create(Box::new(move |_, _| {
                reveal(&w, &t);
                Ok(())
            })),
            &mut event,
        )?;
        let (w, t) = (window.clone(), token.to_owned());
        view.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if !current(&t) {
                    return Ok(());
                }
                let mut success = BOOL::default();
                if let Some(a) = args {
                    a.IsSuccess(&mut success)?;
                }
                if success.as_bool() {
                    reveal(&w, &t);
                } else {
                    status(&w, &t, "failed");
                }
                Ok(())
            })),
            &mut event,
        )?;
        let (w, t) = (window.clone(), token.to_owned());
        view.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, _| {
                if current(&t) {
                    status(&w, &t, "failed");
                }
                Ok(())
            })),
            &mut event,
        )?;
    }
    Ok(())
}

#[tauri::command]
pub fn scroll_web_page(window: WebviewWindow, token: String, delta: i32) {
    if window.label() != "main" {
        return;
    }
    let _ = window.run_on_main_thread(move || {
        let controller = OPEN.with_borrow(|slot| {
            slot.as_ref()
                .filter(|p| p.visible && p.token == token)
                .and_then(|p| p.controller.clone())
        });
        let Some(ctrl) = controller else { return };
        // The script is fixed except for a saturated integer. Nothing is read
        // back from the page and no webpage can invoke the command itself.
        let pixels = delta.clamp(-1800, 1800);
        let script = HSTRING::from(format!(
            "window.scrollBy({{top:{pixels},behavior:'instant'}})"
        ));
        unsafe {
            if let Ok(view) = ctrl.CoreWebView2() {
                let _ = view.ExecuteScript(&script, None);
            }
        }
    });
}

#[cfg(feature = "ui-verification")]
pub fn qa_controller() -> Option<ICoreWebView2Controller> {
    OPEN.with_borrow(|slot| slot.as_ref().and_then(|p| p.controller.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_normal_web_locations_are_loadable() {
        for target in [
            "https://github.com/icimence/RustPaste/releases",
            "https://example.org/abc?x=hello",
            "http://www.example.org/",
        ] {
            assert!(allowed(target), "{target}")
        }
        for target in [
            "data:text/html,hello",
            "file:///C:/test",
            "javascript:alert(1)",
            "mailto:user@example.org",
            "https://tauri.localhost/test",
            "https://ipc.localhost./",
            "https://localhost",
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://192.168.0.1/",
            "https://login@github.com/",
            "https://example.net:8443/",
            "https://intranet",
            "https://private.local/",
            "https://user:pass@example.org/",
        ] {
            assert!(!allowed(target), "{target}");
        }
    }
}
