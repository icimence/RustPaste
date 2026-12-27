use crate::{
    clipboard,
    history::{Library, Patch},
    links,
    model::{now, Kind, Prefs},
    platform,
    stack::Stack,
    storage::Storage,
    transfer::{Selection, Transfers},
    windows::{Event, Listener, Status, Target},
};
use anyhow::{anyhow, ensure, Result};
use std::{
    collections::BTreeSet,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Receiver},
        Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE,
};

pub struct Session {
    pub db: Library,
    pub stack: Stack,
    pub status: Status,
    pub since: u32,
    pub target: Option<Target>,
    pub captured_target: Option<Target>,
    pub acrylic: bool,
    pub closed_at: Option<Instant>,
    pub error: String,
    pub auth_epoch: u64,
}
impl Session {
    pub fn reset_baseline(&mut self) {
        self.since = clipboard::sequence();
    }
    pub fn prune_stack(&mut self) {
        self.stack.prune(&self.db);
    }
}
pub struct Runtime {
    inner: Mutex<Session>,
    pub listener: Listener,
    pub panel: isize,
    pub transfers: Transfers,
    pub background: bool,
    pub held: AtomicUsize,
    pub busy: AtomicBool,
    pub frames: Mutex<crate::panel::Layout>,
    pub lookup: mpsc::SyncSender<String>,
    pub backing_up: AtomicBool,
}
impl Runtime {
    // The actual keyboard focus belongs to the WebView2 child. The top-level
    // foreground window stays the same while focus moves between its children.
    pub fn panel_active(&self) -> bool {
        unsafe { GetForegroundWindow() as isize == self.panel }
    }
    pub fn session(&self) -> MutexGuard<'_, Session> {
        self.inner.lock().unwrap_or_else(|err| err.into_inner())
    }
    pub fn hold(&self) -> Guard<'_> {
        self.held.fetch_add(1, Ordering::AcqRel);
        Guard(&self.held)
    }
    pub fn exclusive(&self) -> Result<Busy<'_>> {
        ensure!(
            !self.busy.swap(true, Ordering::AcqRel),
            "上一次粘贴尚未完成"
        );
        Ok(Busy(&self.busy))
    }
    pub fn start(app: &AppHandle, root: &Path, background: bool) -> Result<()> {
        let panel = main_panel(app)?;
        let db = Library::new(Storage::open(&root.join("history.sqlite3"))?)?;
        let prefs = &db.config.prefs;
        let mut frames = crate::panel::Layout::default();
        let acrylic = frames.place(&panel, None, prefs.size)?;
        let error = platform::privacy(&panel, prefs.screen)
            .err()
            .map(|e| e.to_string())
            .unwrap_or_default();
        let (listener, status, events) = Listener::start(prefs)?;
        let (lookup, requests) = mpsc::sync_channel(16);
        let started = db.config.started;
        let inner = Session {
            db,
            status,
            since: if started { clipboard::sequence() } else { 0 },
            stack: Stack::default(),
            target: None,
            captured_target: None,
            acrylic,
            closed_at: None,
            error,
            auth_epoch: 0,
        };
        app.manage(Self {
            panel: panel.hwnd()?.0 as isize,
            listener,
            inner: Mutex::new(inner),
            background: background && started,
            transfers: Transfers::default(),
            held: AtomicUsize::new(0),
            busy: AtomicBool::new(false),
            frames: Mutex::new(frames),
            lookup,
            backing_up: AtomicBool::new(false),
        });
        let (wake, signals) = mpsc::sync_channel::<()>(1);
        let (send, clips) = mpsc::sync_channel::<(clipboard::Incoming, u32)>(3);
        let handle = app.clone();
        thread::Builder::new()
            .name("paste-clipboard".into())
            .spawn(move || {
                while signals.recv().is_ok() {
                    let runtime = handle.state::<Self>();
                    let (since, prefs) = {
                        let s = runtime.session();
                        if !s.db.config.active() {
                            continue;
                        }
                        (s.since, s.db.config.prefs.clone())
                    };
                    let Some(raw) = clipboard::read_update(runtime.panel, since, &prefs) else {
                        continue;
                    };
                    let mut s = runtime.session();
                    if s.since != since || !s.db.config.active() {
                        continue;
                    }
                    s.since = raw.sequence;
                    let epoch = s.auth_epoch as u32;
                    drop(s);
                    if send.send((raw, epoch)).is_err() {
                        break;
                    }
                }
            })?;
        let handle = app.clone();
        thread::Builder::new()
            .name("paste-decode".into())
            .spawn(move || {
                for (raw, epoch) in clips {
                    if let Err(e) = ingest(&handle, raw, epoch) {
                        remember(&handle, &e.to_string());
                    }
                }
            })?;
        let handle = app.clone();
        thread::Builder::new()
            .name("paste-previews".into())
            .spawn(move || {
                for id in requests {
                    // Previews are optional. Failure leaves the text or original image usable.
                    let _ = enrich(&handle, &id);
                }
            })?;
        let handle = app.clone();
        thread::Builder::new()
            .name("paste-events".into())
            .spawn(move || {
                dispatch(handle, events, wake);
            })?;
        Ok(())
    }
}
pub struct Guard<'a>(&'a AtomicUsize);
impl Drop for Guard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}
pub struct Busy<'a>(pub(crate) &'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub fn main_panel(app: &AppHandle) -> Result<WebviewWindow> {
    app.get_webview_window("main")
        .ok_or_else(|| anyhow!("面板已关闭"))
}
pub fn remember(app: &AppHandle, message: &str) {
    let runtime = app.state::<Runtime>();
    runtime.session().error = message.chars().take(220).collect();
    let _ = app.emit("alert", message);
}
pub fn show_panel(app: &AppHandle, target: Option<Target>) -> Result<()> {
    let runtime = app.state::<Runtime>();
    let panel = main_panel(app)?;
    let size = {
        let mut s = runtime.session();
        s.target = target;
        if target.is_some() {
            s.captured_target = target;
        }
        s.closed_at = None;
        s.db.config.prefs.size
    };
    // Within the main window Ctrl+V belongs to the search field or editor.
    runtime.listener.stack_keys(false)?;
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let runtime = handle.state::<Runtime>();
        let reveal = || -> Result<()> {
            if runtime.session().closed_at.is_some() {
                return Ok(());
            }
            let ticket = runtime
                .frames
                .lock()
                .unwrap()
                .prepare(&panel, target, size)?;
            panel.show()?;
            panel.set_focus()?;
            runtime.frames.lock().unwrap().before_paint(&panel)?;
            // The size-independent WebView no longer inherits WM_SETFOCUS.
            let view: &tauri::Webview = panel.as_ref();
            view.set_focus()?;
            panel.emit_to("main", "opened", ticket)?;
            Ok(())
        };
        if let Err(error) = reveal() {
            // A failed reveal must not leave an invisible foreground window.
            let _ = hide_panel(&handle);
            remember(&handle, &error.to_string());
        }
    })?;
    Ok(())
}
pub fn hide_panel(app: &AppHandle) -> Result<()> {
    let Some(runtime) = app.try_state::<Runtime>() else {
        return Ok(());
    };
    let panel = main_panel(app)?;
    {
        let mut s = runtime.session();
        if s.closed_at.is_some() {
            return Ok(());
        }
        s.target = None;
        s.closed_at = Some(Instant::now());
    }
    crate::web_preview::close(app);
    panel.hide()?;
    panel.emit_to("main", "closed", ())?;
    if !runtime.busy.load(Ordering::Acquire) && runtime.session().stack.active() {
        sync_stack(app)?;
    }
    Ok(())
}
fn ingest(app: &AppHandle, raw: clipboard::Incoming, epoch: u32) -> Result<()> {
    let runtime = app.state::<Runtime>();
    let source = runtime
        .session()
        .db
        .config
        .apps
        .get(&raw.program.key)
        .cloned();
    let capture = raw.decode(source)?;
    let mut s = runtime.session();
    if !s.db.config.active()
        || s.auth_epoch as u32 != epoch
        || s.db.config.prefs.ignores(&capture.item.app)
    {
        return Ok(());
    }
    let enrich = match capture.item.kind {
        Kind::Image => s.db.config.prefs.ocr,
        Kind::Link => s.db.config.prefs.previews,
        _ => false,
    };
    let id = s.db.record(capture)?;
    let play_copy = s.db.config.prefs.sound && s.db.config.prefs.capture_sound;
    if enrich {
        let _ = runtime.lookup.try_send(id.clone());
    }
    let stack = s.stack.active();
    if stack {
        s.stack.add(vec![id]);
    }
    drop(s);
    if play_copy {
        app.emit_to("main", "captured", ())?;
    }
    app.emit_to("main", "changed", ())?;
    if stack {
        sync_stack(app)?;
    }
    Ok(())
}
fn enrich(app: &AppHandle, id: &str) -> Result<()> {
    let runtime = app.state::<Runtime>();
    let (original, png) = {
        let s = runtime.session();
        let item = s.db.get(id)?;
        if !s.db.config.active() || s.db.config.locked(&item.board) {
            return Ok(());
        }
        match item.kind {
            Kind::Image if s.db.config.prefs.ocr && item.ocr.is_empty() => {
                (item.clone(), s.db.store.part(&item.payload, "png")?)
            }
            Kind::Link if s.db.config.prefs.previews && !item.has_image => {
                (item.clone(), Vec::new())
            }
            _ => return Ok(()),
        }
    };
    let (caption, thumb, ocr) = if original.kind == Kind::Image {
        (String::new(), Vec::new(), platform::ocr(&png)?)
    } else {
        let (title, thumb) = links::metadata(&original.text)?;
        (title, thumb, String::new())
    };
    let mut s = runtime.session();
    let mut item = s.db.get(id)?.clone();
    if item.digest != original.digest || !s.db.config.active() || s.db.config.locked(&item.board) {
        return Ok(());
    }
    let mut p = Patch::default();
    if item.kind == Kind::Image && s.db.config.prefs.ocr {
        item.ocr = ocr;
        p.put(item, None);
    } else if item.kind == Kind::Link && s.db.config.prefs.previews {
        item.caption = caption;
        let mut data = s.db.store.payload(&item.payload)?;
        if !thumb.is_empty() {
            data.thumb = thumb;
            item.has_image = true;
        }
        p.put(item, Some(data));
    } else {
        return Ok(());
    }
    s.db.commit(p, false)?;
    drop(s);
    app.emit_to("main", "changed", ())?;
    Ok(())
}
pub fn lock_all(app: &AppHandle) {
    crate::web_preview::close(app);
    let runtime = app.state::<Runtime>();
    let mut s = runtime.session();
    s.auth_epoch += 1;
    s.db.lock_all();
    s.prune_stack();
    drop(s);
    let _ = app.emit_to("main", "action", "locked");
    let _ = sync_stack(app);
}
pub fn update_prefs(app: &AppHandle, prefs: Prefs, start: bool, record: bool) -> Result<()> {
    prefs.validate()?;
    let runtime = app.state::<Runtime>();
    let panel = main_panel(app)?;
    let old = runtime.session().db.config.prefs.clone();
    let changed = old.shortcut != prefs.shortcut
        || old.stack_key != prefs.stack_key
        || old.prev_board != prefs.prev_board
        || old.next_board != prefs.next_board;
    let status = if changed {
        Some(runtime.listener.configure(&prefs)?)
    } else {
        None
    };
    let result = (|| -> Result<()> {
        if old.screen != prefs.screen {
            platform::privacy(&panel, prefs.screen)?;
            if let Some(stack) = app.get_webview_window("stack") {
                platform::privacy(&stack, prefs.screen)?;
            }
        }
        if old.startup != prefs.startup {
            platform::launch_at_sign_in(prefs.startup)?;
        }
        let mut s = runtime.session();
        if start && !s.db.config.started {
            ensure!(!record || s.status.listener, "系统剪贴板监听不可用");
            let mut cfg = s.db.config.clone();
            cfg.prefs = prefs.clone();
            cfg.initialize();
            if !record {
                cfg.paused_until = -1;
            }
            s.db.configure(cfg)?;
        } else {
            s.db.set_prefs(prefs.clone())?;
        }
        if let Some(status) = status {
            s.status = status;
        }
        if start
            || old.confidential != prefs.confidential
            || old.transient != prefs.transient
            || old.ignored != prefs.ignored
        {
            s.auth_epoch += 1;
            s.reset_baseline();
        }
        s.prune_stack();
        Ok(())
    })();
    if result.is_err() {
        if changed {
            let _ = runtime.listener.configure(&old);
        }
        if old.screen != prefs.screen {
            let _ = platform::privacy(&panel, old.screen);
            if let Some(stack) = app.get_webview_window("stack") {
                let _ = platform::privacy(&stack, old.screen);
            }
        }
        if old.startup != prefs.startup {
            let _ = platform::launch_at_sign_in(old.startup);
        }
    }
    result?;
    if old.updates != prefs.updates {
        crate::updates::policy_changed(app);
    }
    if !prefs.web_quick_look && old.web_quick_look {
        crate::web_preview::close(app);
    }
    sync_stack(app)
}
pub fn pause(app: &AppHandle, minutes: i64) -> Result<()> {
    ensure!((-1..=1440).contains(&minutes), "暂停时间无效");
    let runtime = app.state::<Runtime>();
    let mut s = runtime.session();
    ensure!(s.db.config.started, "请先开启剪贴板记录");
    let mut cfg = s.db.config.clone();
    cfg.paused_until = if minutes > 0 {
        now() + minutes * 60_000
    } else {
        minutes
    };
    s.db.configure(cfg)?;
    s.auth_epoch += 1;
    s.reset_baseline();
    drop(s);
    app.emit_to("main", "changed", ())?;
    Ok(())
}

pub fn recent_devices(s: &Session) -> Vec<String> {
    let mut devices: BTreeSet<String> =
        s.db.items
            .values()
            .filter(|item| !s.db.config.locked(&item.board))
            .map(|item| item.device.clone())
            .collect();
    devices.insert(s.db.config.prefs.device.clone());
    devices.into_iter().collect()
}

pub fn stack_window(app: &AppHandle) -> Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window("stack") {
        return Ok(window);
    }
    let window =
        WebviewWindowBuilder::new(app, "stack", WebviewUrl::App("index.html?stack=1".into()))
            .title("RustPaste · Stack")
            .initialization_script("window.RUSTPASTE_STACK=true")
            .inner_size(282., 145.)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focused(false)
            .focusable(false)
            .disable_drag_drop_handler()
            .visible(false)
            .build()?;
    crate::glass::borderless(&window)?;
    platform::desktop_input(&window)?;
    app.state::<Runtime>()
        .frames
        .lock()
        .unwrap()
        .attach_stack(&window);
    let point = window.cursor_position()?;
    if let Some(monitor) = window.monitor_from_point(point.x, point.y)? {
        let work = monitor.work_area();
        let scale = monitor.scale_factor();
        window.set_position(tauri::PhysicalPosition::new(
            work.position.x + (work.size.width as i32 - (310. * scale) as i32).max(0),
            work.position.y + (work.size.height as i32 / 6).max(10),
        ))?;
    }
    Ok(window)
}
pub fn sync_stack(app: &AppHandle) -> Result<()> {
    let runtime = app.state::<Runtime>();
    let enable = {
        let s = runtime.session();
        s.closed_at.is_some() && s.stack.active() && !s.stack.is_empty() && s.db.config.prefs.direct
    };
    let registered = runtime.listener.stack_keys(enable)?;
    runtime.session().stack.hotkey = registered && enable;
    // Creating a WebView is a main-thread operation on Windows. This function
    // may also be called by the clipboard worker as items arrive.
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| -> Result<()> {
            // Check the current queue on the UI thread. A queued resize can
            // arrive after the final Ctrl+V, and must never reopen an empty pane.
            let (active, screen, rows) = {
                let rt = handle.state::<Runtime>();
                let s = rt.session();
                (s.stack.active(), s.db.config.prefs.screen, s.stack.len())
            };
            if !active {
                if let Some(window) = handle.get_webview_window("stack") {
                    // We show with SW_SHOWNOACTIVATE. Tao's cached visible
                    // flag stays false, so window.hide() can be a no-op.
                    unsafe {
                        ShowWindow(window.hwnd()?.0, SW_HIDE);
                    }
                    handle.emit_to("stack", "stack-changed", ())?;
                }
                return Ok(());
            }
            let window = stack_window(&handle)?;
            platform::privacy(&window, screen)?;
            handle
                .state::<Runtime>()
                .frames
                .lock()
                .unwrap()
                .fit_stack(&window, rows)?;
            if !window.is_visible()? {
                unsafe {
                    ShowWindow(window.hwnd()?.0, SW_SHOWNOACTIVATE);
                }
            }
            handle.emit_to("stack", "stack-changed", ())?;
            Ok(())
        })();
        if let Err(e) = result {
            let runtime = handle.state::<Runtime>();
            let _ = runtime.listener.stack_keys(false);
            remember(&handle, &e.to_string());
        }
    })?;
    Ok(())
}
pub fn deliver(
    app: &AppHandle,
    ids: &[String],
    paste: bool,
    plain: bool,
    file: bool,
) -> Result<&'static str> {
    let runtime = app.state::<Runtime>();
    let _busy = runtime.exclusive()?;
    let (selected, target, plain) = {
        let s = runtime.session();
        (
            Selection::load(&s.db, ids)?,
            s.target.filter(|_| paste && s.db.config.prefs.direct),
            plain || (paste && s.db.config.prefs.plain),
        )
    };
    let output = selected.output(plain, file, &runtime.transfers)?;
    let seq = output.write(runtime.panel)?;
    let Some(target) = target else {
        return Ok("copied");
    };
    if !target.restore(runtime.panel) {
        return Ok("manual");
    }
    hide_panel(app)?;
    let sent = target.paste(seq);
    if runtime.session().stack.active() {
        sync_stack(app)?;
    }
    if !sent {
        let unchanged = clipboard::sequence() == seq;
        remember(
            app,
            if unchanged {
                "无法自动粘贴，内容仍在剪贴板，可按 Ctrl + V。"
            } else {
                "剪贴板已发生变化，取消自动粘贴。"
            },
        );
        return Ok(if unchanged { "manual" } else { "changed" });
    }
    Ok("sent")
}
pub fn paste_stack(
    app: &AppHandle,
    target: Option<Target>,
    key: Option<String>,
    all: bool,
) -> Result<()> {
    let runtime = app.state::<Runtime>();
    runtime.listener.stack_keys(false)?;
    let result = (|| -> Result<()> {
        let _busy = runtime.exclusive()?;
        let (keys, items, plain, direct) = {
            let s = runtime.session();
            let (keys, ids) = s.stack.transfer(key.as_deref(), all)?;
            (
                keys,
                Selection::load(&s.db, &ids)?,
                s.stack.plain() || s.db.config.prefs.plain,
                s.db.config.prefs.direct,
            )
        };
        let output = items.output(plain, false, &runtime.transfers)?;
        let seq = output.write(runtime.panel)?;
        let sent = direct && target.is_some_and(|to| to.restore(runtime.panel) && to.paste(seq));
        if !sent && direct {
            anyhow::bail!("未能回到原窗口。已复制，粘贴栈内容保留。");
        }
        if !sent {
            let _ = app.emit_to("stack", "alert", "已复制");
        }
        runtime.session().stack.consume(&keys);
        Ok(())
    })();
    // Always restore the temporary registration on failure; remove it as soon
    // as the queue is empty. Never intercept Ctrl+V in ordinary history mode.
    let refreshed = sync_stack(app);
    result.and(refreshed)
}
fn start_stack(app: &AppHandle, target: Option<Target>) -> Result<()> {
    let runtime = app.state::<Runtime>();
    let mut s = runtime.session();
    if !s.db.config.started || (target.is_none() && s.closed_at.is_none()) {
        let first_run = !s.db.config.started;
        drop(s);
        if first_run {
            show_panel(app, None)?;
            return Ok(());
        }
        app.emit_to("main", "action", "stack")?;
        return Ok(());
    }
    ensure!(s.db.config.active(), "记录已暂停，请先恢复");
    s.stack.add(Vec::new());
    s.captured_target = target;
    drop(s);
    sync_stack(app)?;
    if let Some(to) = target {
        to.copy_selection();
    }
    Ok(())
}
pub fn toggle(app: &AppHandle, target: Option<Target>) -> Result<()> {
    let runtime = app.state::<Runtime>();
    if runtime.panel_active() && runtime.session().closed_at.is_none() {
        hide_panel(app)
    } else {
        show_panel(app, target)
    }
}
fn dispatch(app: AppHandle, events: Receiver<Event>, wake: mpsc::SyncSender<()>) {
    let mut timer = Instant::now();
    let mut maintenance = Instant::now();
    loop {
        let result = match events.recv_timeout(Duration::from_secs(1)) {
            Ok(Event::Toggle(target)) => toggle(&app, target),
            Ok(Event::Reopen) => show_panel(&app, None),
            Ok(Event::Stack(target)) => start_stack(&app, target),
            Ok(Event::Paste(target, all)) => paste_stack(&app, target, None, all),
            Ok(Event::Lock) => {
                lock_all(&app);
                let _ = hide_panel(&app);
                Ok(())
            }
            Ok(Event::Updated) => {
                let _ = wake.try_send(());
                Ok(())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(()),
        };
        if let Err(e) = result {
            remember(&app, &e.to_string());
        }
        if timer.elapsed() >= Duration::from_secs(1) {
            timer = Instant::now();
            let runtime = app.state::<Runtime>();
            let s = runtime.session();
            let relock = s.db.unlocked
                && s.closed_at
                    .is_some_and(|t| t.elapsed() >= Duration::from_secs(180));
            let resume = s.db.config.paused_until > 0 && s.db.config.paused_until <= now();
            drop(s);
            if relock {
                lock_all(&app);
            }
            if resume {
                let _ = pause(&app, 0);
            }
            crate::updates::tick(&app);
            if maintenance.elapsed() >= Duration::from_secs(60) {
                maintenance = Instant::now();
                let mut s = runtime.session();
                let _ = s.db.expire(now());
                s.prune_stack();
                let stack = s.stack.active();
                drop(s);
                if stack {
                    let _ = sync_stack(&app);
                }
                let _ = app.emit_to("main", "changed", ());
            }
        }
    }
}

#[cfg(feature = "ui-verification")]
impl Runtime {
    /// The separate UI test executable has no global shortcuts, clipboard
    /// listener, preview requests, real profile database or visible window.
    pub fn isolated(app: &AppHandle, path: &Path, fresh: bool) -> Result<()> {
        let panel = main_panel(app)?;
        let mut db = Library::new(Storage::open(path)?)?;
        if !fresh {
            db.config.initialize();
            db.config
                .boards
                .push(crate::model::Board::new("QA", "#0088ff"));
            for n in (0..46).rev() {
                let mut item = crate::model::Item::new(Kind::Text, format!("用例 {n} 🦀"));
                item.time -= (n + 1) * 1000;
                item.app = "tests".into();
                db.record(crate::model::Capture {
                    item,
                    source: crate::model::Source {
                        label: "Test".into(),
                        color: "#0088ff".into(),
                        icon: String::new(),
                    },
                    ..Default::default()
                })?;
            }
            let image = image::DynamicImage::new_rgb8(120, 60);
            let (mut item, data) = crate::media::picture(&image)?;
            item.app = "tests".into();
            db.record(crate::model::Capture {
                item,
                data,
                source: db.config.apps["tests"].clone(),
            })?;
            db.config.paused_until = -1;
            db.configure(db.config.clone())?;
        }
        let mut db = Library::new(Storage::open(path)?)?;
        db.config.prefs.sound = false;
        let mut frames = crate::panel::Layout::default();
        let acrylic = frames.place(&panel, None, 0)?;
        let mut isolated = Self::offline(db, panel.hwnd()?.0 as isize, acrylic);
        isolated.frames = Mutex::new(frames);
        app.manage(isolated);
        Ok(())
    }
}

#[cfg(any(test, feature = "ui-verification"))]
impl Runtime {
    pub(crate) fn offline(db: Library, panel: isize, acrylic: bool) -> Self {
        let inner = Session {
            db,
            stack: Stack::default(),
            status: Status {
                listener: true,
                shortcut: true,
                stack: true,
            },
            since: 0,
            target: None,
            captured_target: None,
            acrylic,
            closed_at: None,
            error: String::new(),
            auth_epoch: 0,
        };
        Self {
            panel,
            listener: Listener::isolated(),
            inner: Mutex::new(inner),
            background: true,
            transfers: Transfers::default(),
            held: AtomicUsize::new(0),
            busy: AtomicBool::new(false),
            frames: Mutex::default(),
            lookup: mpsc::sync_channel(1).0,
            backing_up: AtomicBool::new(false),
        }
    }
}
