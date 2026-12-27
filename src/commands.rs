use crate::{
    history::{Patch, Results},
    media,
    model::{Action, Capture, ChangeResult, Item, Kind, Prefs, Query},
    platform::{self, Rect},
    runtime::{self, Runtime},
    stack::{StackAction, StackView},
    transfer::{self, Selection},
    windows::Target,
};
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::MutexGuard,
};
use tauri::{AppHandle, State, WebviewWindow};

pub type Reply<T> = std::result::Result<T, String>;
pub fn message(error: anyhow::Error) -> String {
    error.to_string()
}

#[tauri::command]
pub fn snapshot(runtime: State<Runtime>) -> Value {
    let rounded_glass = runtime.frames.lock().unwrap().has_backdrop();
    let mut s = runtime.session();
    let db = &s.db;
    let visible: BTreeSet<&str> = db
        .items
        .values()
        .filter(|it| !db.config.locked(&it.board) || db.unlocked)
        .map(|it| it.app.as_str())
        .collect();
    let apps: BTreeMap<_, _> = db
        .config
        .apps
        .iter()
        .filter(|(name, _)| visible.contains(name.as_str()))
        .collect();
    let mut data = json!({
        "version":env!("CARGO_PKG_VERSION"),"needsSetup":!db.config.started,"apps":apps,"prefs":db.config.prefs,"boards":db.config.boards,
        "recording":db.config.active(),"pausedUntil":db.config.paused_until,
        "total":db.items.values().filter(|item|item.history && !db.config.locked(&item.board)).count(),
        "devices":runtime::recent_devices(&s),"undo":db.can_undo(),"target":s.target.map(|target|target.label()).unwrap_or_default(),
        "shortcut":s.status.shortcut,"stackShortcut":s.status.stack,"listener":s.status.listener,
        "unlocked":db.unlocked,"acrylic":s.acrylic,"roundedGlass":rounded_glass
    });
    data["error"] = Value::String(std::mem::take(&mut s.error));
    data
}
#[tauri::command]
pub fn browse(runtime: State<Runtime>, q: Query) -> Reply<Results> {
    runtime.session().db.browse(&q).map_err(message)
}
#[tauri::command]
pub fn cards(runtime: State<Runtime>, ids: Vec<String>) -> Reply<Vec<Item>> {
    let s = runtime.session();
    ids.iter()
        .take(256)
        .map(|id| s.db.get(id).map(|it| it.card(false)).map_err(message))
        .collect()
}
#[tauri::command]
pub fn detail(runtime: State<Runtime>, id: String) -> Reply<Item> {
    runtime
        .session()
        .db
        .get(&id)
        .map(|i| i.card(true))
        .map_err(message)
}
#[tauri::command]
pub async fn read_link(runtime: State<'_, Runtime>, id: String) -> Reply<crate::links::Article> {
    let item = runtime.session().db.get(&id).map_err(message)?.clone();
    if item.kind != Kind::Link {
        return Err("请选择链接".into());
    }
    // Only user-triggered. A separate blocking task keeps outbound requests
    // off both the WebView and Tauri's async executor.
    let result = tauri::async_runtime::spawn_blocking(move || crate::links::read(&item.text))
        .await
        .map_err(|_| "无法读取网页".to_owned())?
        .map_err(|_| "网页暂时无法读取，请在浏览器打开".to_owned())?;
    runtime.session().db.get(&id).map_err(message)?;
    Ok(result)
}
#[tauri::command]
pub async fn file_view(
    runtime: State<'_, Runtime>,
    id: String,
    page: u32,
) -> Reply<Option<crate::fileview::View>> {
    let item = runtime.session().db.get(&id).map_err(message)?.clone();
    let result = crate::fileview::read(&item, page).map_err(message)?;
    // A request can finish after a privacy lock or an erase.
    runtime.session().db.get(&id).map_err(message)?;
    Ok(result)
}
#[tauri::command]
pub async fn picture(
    runtime: State<'_, Runtime>,
    id: String,
    full: bool,
) -> Reply<tauri::ipc::Response> {
    let s = runtime.session();
    let item = s.db.get(&id).map_err(message)?;
    let kind = if full && item.kind == Kind::Image {
        "png"
    } else {
        "thumb"
    };
    let data = s.db.store.part(&item.payload, kind).map_err(message)?;
    Ok(tauri::ipc::Response::new(data))
}
#[tauri::command]
pub async fn change(
    app: AppHandle,
    runtime: State<'_, Runtime>,
    action: Action,
) -> Reply<ChangeResult> {
    let erase = action.op == "erase";
    // Large image transforms must not block search or the next dock frame.
    let rotation = if action.op == "rotate" {
        let (original, png) = {
            let s = runtime.session();
            let item = s.db.get(&action.id).map_err(message)?;
            if item.kind != Kind::Image {
                return Err("请选择图像".into());
            }
            (
                item.digest.clone(),
                s.db.store.part(&item.payload, "png").map_err(message)?,
            )
        };
        let pixels = tauri::async_runtime::spawn_blocking(move || {
            media::picture(&media::decode(&png, false)?.rotate90())
        })
        .await
        .map_err(|_| "图像处理已中断".to_owned())?
        .map_err(message)?;
        Some((original, pixels))
    } else {
        None
    };
    let mut s = runtime.session();
    let result = if let Some((original, (rotated, data))) = rotation {
        let mut item = s.db.get(&action.id).map_err(message)?.clone();
        if item.kind != Kind::Image || item.digest != original {
            return Err("图像已经改变，请重试".into());
        }
        item.ocr.clear();
        item.width = rotated.width;
        item.height = rotated.height;
        item.digest = rotated.digest;
        item.modified = rotated.modified;
        let mut p = Patch::default();
        p.put(item, Some(data));
        s.db.commit(p, true).map_err(message)?;
        if s.db.config.prefs.ocr {
            let _ = runtime.lookup.try_send(action.id.clone());
        }
        ChangeResult {
            focus: action.id,
            ..Default::default()
        }
    } else {
        s.db.change(action).map_err(message)?
    };
    if !result.focus.is_empty()
        && s.db.config.prefs.previews
        && s.db.get(&result.focus).is_ok_and(|i| i.kind == Kind::Link)
    {
        let _ = runtime.lookup.try_send(result.focus.clone());
    }
    if erase {
        s.auth_epoch += 1;
        s.reset_baseline();
    }
    let stack = s.stack.active();
    s.prune_stack();
    drop(s);
    if stack {
        runtime::sync_stack(&app).map_err(message)?;
    }
    Ok(result)
}
#[tauri::command]
pub async fn choose(
    app: AppHandle,
    ids: Vec<String>,
    paste: bool,
    plain: bool,
    as_file: bool,
) -> Reply<&'static str> {
    runtime::deliver(&app, &ids, paste, plain, as_file).map_err(message)
}
#[tauri::command]
pub fn hide(app: AppHandle) -> Reply<()> {
    runtime::hide_panel(&app).map_err(message)
}
#[tauri::command]
pub fn quit(app: AppHandle) {
    app.exit(0);
}
#[tauri::command]
pub fn startup_error(app: AppHandle) {
    if let Some(tray) = app.tray_by_id("tray") {
        let _ = tray.set_tooltip(Some("RustPaste · 启动失败，请重启"));
    }
}
#[tauri::command]
pub fn ready(app: AppHandle, runtime: State<Runtime>) -> Reply<()> {
    if runtime.background {
        runtime.session().closed_at = Some(std::time::Instant::now());
        return Ok(());
    }
    runtime::show_panel(&app, None).map_err(message)
}
#[tauri::command]
pub fn present(
    runtime: State<Runtime>,
    window: WebviewWindow,
    ticket: u32,
    fraction: f64,
) -> Reply<bool> {
    if window.label() != "main" || runtime.session().closed_at.is_some() {
        return Ok(false);
    }
    let result = runtime
        .frames
        .lock()
        .unwrap()
        .present(&window, ticket, fraction)
        .map_err(message)?;
    Ok(result)
}
#[tauri::command]
pub fn frame(
    runtime: State<Runtime>,
    window: WebviewWindow,
    rects: Vec<Rect>,
    viewport: Option<crate::panel::Viewport>,
    web: Option<crate::web_preview::Request>,
) -> Reply<bool> {
    if window.label() != "main" {
        return Ok(false);
    }
    let (ok, bounds) = {
        let mut layout = runtime.frames.lock().unwrap();
        let applied = layout.fit(&window, &rects, viewport).map_err(message)?;
        (
            applied,
            web.as_ref().and_then(|page| layout.guest(&page.bounds)),
        )
    };
    if ok {
        crate::web_preview::sync(&window, web, bounds).map_err(message)?;
    }
    Ok(ok)
}
#[tauri::command]
pub async fn preferences(
    app: AppHandle,
    prefs: Prefs,
    start: bool,
    record: Option<bool>,
) -> Reply<()> {
    runtime::update_prefs(&app, prefs, start, record.unwrap_or(false)).map_err(message)
}
#[tauri::command]
pub fn pause(app: AppHandle, minutes: i64) -> Reply<()> {
    runtime::pause(&app, minutes).map_err(message)
}
#[tauri::command]
pub async fn recognize(runtime: State<'_, Runtime>, id: String) -> Reply<String> {
    let (bytes, digest) = {
        let s = runtime.session();
        let item = s.db.get(&id).map_err(message)?;
        if !item.ocr.is_empty() {
            return Ok(item.ocr.clone());
        }
        (
            s.db.store.part(&item.payload, "png").map_err(message)?,
            item.digest.clone(),
        )
    };
    let text = platform::ocr(&bytes).map_err(message)?;
    let mut s = runtime.session();
    let mut item = s.db.get(&id).map_err(message)?.clone();
    if item.digest != digest {
        return Err("图像已经改变，请重试".into());
    }
    item.ocr = text.clone();
    let mut p = Patch::default();
    p.put(item, None);
    s.db.commit(p, false).map_err(message)?;
    Ok(text)
}
#[tauri::command]
pub fn lock_all(app: AppHandle) {
    runtime::lock_all(&app);
}
#[tauri::command]
pub async fn verify(
    app: AppHandle,
    runtime: State<'_, Runtime>,
    board: String,
    locked: Option<bool>,
) -> Reply<bool> {
    let _guard = runtime.hold();
    let epoch = runtime.session().auth_epoch;
    if !platform::verify(runtime.panel).map_err(message)? {
        return Ok(false);
    }
    let mut s = runtime.session();
    if s.auth_epoch != epoch {
        return Err("验证已失效，请重试".into());
    }
    if s.db.config.board(&board).is_none() {
        return Err("未找到收藏板".into());
    }
    let was_unlocked = s.db.unlocked;
    s.db.unlocked = true;
    if let Some(value) = locked {
        if let Err(e) = s.db.set_board_lock(&board, value) {
            s.db.unlocked = was_unlocked;
            return Err(message(e));
        }
        s.prune_stack();
    }
    drop(s);
    runtime::sync_stack(&app).map_err(message)?;
    Ok(true)
}
#[tauri::command]
pub fn open_item(runtime: State<Runtime>, id: String) -> Reply<()> {
    let item = runtime.session().db.get(&id).map_err(message)?.clone();
    transfer::open(&item, runtime.panel).map_err(message)
}
#[tauri::command]
pub async fn save_item(
    runtime: State<'_, Runtime>,
    window: WebviewWindow,
    id: String,
) -> Reply<bool> {
    let _hold = runtime.hold();
    let (item, data) = {
        let s = runtime.session();
        let item = s.db.get(&id).map_err(message)?.clone();
        if s.db.config.locked(&item.board) {
            return Err("锁定记录不可导出".into());
        }
        let data = if item.kind == Kind::Image {
            s.db.store.part(&item.payload, "png").map_err(message)?
        } else {
            vec![]
        };
        (item, data)
    };
    let name = if item.kind == Kind::Image {
        "RustPaste.png"
    } else {
        "RustPaste.txt"
    };
    let Some(path) = rfd::FileDialog::new()
        .set_parent(&window)
        .set_file_name(name)
        .save_file()
    else {
        return Ok(false);
    };
    transfer::export(&item, data, path).map_err(message)?;
    Ok(true)
}
#[tauri::command]
pub fn drag_files(runtime: State<Runtime>, window: WebviewWindow, ids: Vec<String>) -> Reply<bool> {
    let selected = Selection::load(&runtime.session().db, &ids).map_err(message)?;
    let paths = selected.paths(&runtime.transfers).map_err(message)?;
    let _hold = runtime.hold();
    transfer::drag(window.hwnd().map_err(|e| e.to_string())?.0 as isize, &paths).map_err(message)
}
#[tauri::command]
pub async fn pick_app(runtime: State<'_, Runtime>, window: WebviewWindow) -> Reply<Option<String>> {
    let _hold = runtime.hold();
    let file = rfd::FileDialog::new()
        .set_parent(&window)
        .add_filter("Windows", &["exe"])
        .pick_file();
    Ok(file
        .as_ref()
        .and_then(|v| v.file_name())
        .map(|s| s.to_string_lossy().to_lowercase()))
}
#[tauri::command]
pub fn stack_snapshot(runtime: State<Runtime>) -> StackView {
    let s = runtime.session();
    s.stack.view(&s.db)
}
#[tauri::command]
pub fn move_stack(window: WebviewWindow) -> Reply<()> {
    if window.label() == "stack" {
        window.start_dragging().map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn update_stack(mut s: MutexGuard<crate::runtime::Session>, mut action: StackAction) -> Result<()> {
    ensure!(s.db.config.started, "请先完成首次设置");
    if action.op == "add" {
        for id in &action.ids {
            let item = s.db.get(id)?;
            ensure!(!s.db.config.locked(&item.board), "锁定的记录不能加入粘贴栈");
        }
        if !action.text.is_empty() {
            let source =
                s.db.config
                    .apps
                    .get("rustpaste")
                    .cloned()
                    .unwrap_or_default();
            let mut item = Item::new(Kind::from_text(&action.text), action.text);
            item.app = "rustpaste".into();
            let id = s.db.record(Capture {
                item,
                source,
                ..Default::default()
            })?;
            action.ids.push(id);
            action.text = String::new();
        }
        if s.target.is_some() {
            s.captured_target = s.target;
        }
    }
    s.stack.edit(action)
}
#[tauri::command]
pub async fn stack_image(
    app: AppHandle,
    runtime: State<'_, Runtime>,
    request: tauri::ipc::Request<'_>,
) -> Reply<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("需要图像数据".into());
    };
    let pixels = media::decode(bytes, false).map_err(message)?;
    let (mut item, data) = media::picture(&pixels).map_err(message)?;
    let mut s = runtime.session();
    if !s.stack.active() {
        return Err("粘贴栈已关闭".into());
    }
    item.app = "rustpaste".into();
    let source =
        s.db.config
            .apps
            .get("rustpaste")
            .cloned()
            .unwrap_or_default();
    let id =
        s.db.record(Capture { item, data, source })
            .map_err(message)?;
    if s.db.config.prefs.ocr {
        let _ = runtime.lookup.try_send(id.clone());
    }
    s.stack.add(vec![id]);
    drop(s);
    runtime::sync_stack(&app).map_err(message)
}
#[tauri::command]
pub async fn stack_action(
    app: AppHandle,
    runtime: State<'_, Runtime>,
    action: StackAction,
) -> Reply<()> {
    if action.op == "paste" || action.op == "all" {
        let target = Target::current().or_else(|| runtime.session().captured_target);
        let key = (!action.key.is_empty()).then_some(action.key);
        return runtime::paste_stack(&app, target, key, action.op == "all").map_err(message);
    }
    let added = action.op == "add";
    update_stack(runtime.session(), action).map_err(message)?;
    if added {
        let _ = runtime::hide_panel(&app);
    }
    runtime::sync_stack(&app).map_err(message)?;
    Ok(())
}
