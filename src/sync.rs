//! No hosted service. Each device owns one authenticated snapshot inside a
//! folder the user chose. Writers never replace another device's file.
use crate::{
    archive::{self, Archive, Index, Invite, Secret, INVITE},
    commands::{message, Reply},
    history::{Library, Patch},
    model::{new_id, now, Connection, Item, Kind, Payload},
    runtime::{Busy, Runtime},
};
use anyhow::{anyhow, bail, ensure, Result};
use serde::Deserialize;
use std::{
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use zeroize::Zeroizing;

fn delete_mark(removed: &mut std::collections::BTreeMap<String, i64>, id: &str, time: i64) {
    removed
        .entry(id.into())
        .and_modify(|v| *v = (*v).max(time))
        .or_insert(time);
}
fn latest_changed(local: Option<&Item>, remote: &Item) -> bool {
    local.is_none_or(|it| remote.modified > it.modified)
}
fn transfer_patch(
    db: &Library,
    file: &mut Archive,
    secret: &Secret,
    scope: Option<&Connection>,
) -> Result<(Patch, usize)> {
    let mut cfg = db.config.clone();
    let mut patch = Patch::default();
    let mut removed = scope.map(|c| c.removed.clone()).unwrap_or_default();
    let mut changed = 0;
    if let Some(c) = scope {
        ensure!(
            file.index.boards.iter().all(|board| c.includes(board)),
            "同步范围与收藏板不一致"
        );
        ensure!(
            file.index.entries.values().all(|it| if c.board.is_empty() {
                true
            } else {
                it.board == c.board && !it.history
            }),
            "共享内容越界"
        );
        for (id, time) in &file.index.removed {
            delete_mark(&mut removed, id, *time);
        }
        if let Some(link) = cfg.connections.iter_mut().find(|v| v.id == c.id) {
            link.removed = removed.clone();
        }
        for (id, ts) in &removed {
            if let Some(row) = db
                .items
                .get(id)
                .filter(|r| c.contains(r, &db.config) && r.modified <= *ts)
            {
                if !c.board.is_empty() && row.history {
                    let mut item = (**row).clone();
                    item.board.clear();
                    item.modified = *ts;
                    patch.put(item, None);
                } else {
                    patch.edits.insert(id.clone(), None);
                }
                changed += 1;
            }
        }
        cfg.boards
            .retain(|b| !c.includes(b) || !removed.get(&b.id).is_some_and(|t| *t >= b.modified));
    }
    let mut allowed = BTreeSet::new();
    for board in &file.index.boards {
        if removed.get(&board.id).is_some_and(|t| *t >= board.modified) {
            continue;
        }
        if let Some(current) = cfg.boards.iter_mut().find(|b| b.id == board.id) {
            if current.locked || current.shared != board.shared {
                continue;
            }
            if scope.is_some() && current.modified < board.modified {
                *current = board.clone();
                changed += 1;
            }
        } else {
            cfg.boards.push(board.clone());
            changed += 1;
        }
        allowed.insert(board.id.clone());
    }
    let mut incoming = vec![];
    for (id, row) in &file.index.entries {
        if removed.get(id).is_some_and(|t| *t >= row.modified) {
            continue;
        }
        if !row.board.is_empty() && !allowed.contains(&row.board) {
            continue;
        }
        let old = db.items.get(id).map(|it| it.as_ref());
        if let Some(existing) = old {
            // Backup restore is additive. A sync peer cannot replace a local
            // locked item or make a record cross the sharing boundary.
            let Some(c) = scope else {
                continue;
            };
            if !c.contains(existing, &db.config) || !latest_changed(old, row) {
                continue;
            }
        }
        if !row.board.is_empty() && cfg.board(&row.board).is_none() {
            continue;
        }
        let mut item = (**row).clone();
        item.local_file = false;
        if scope.is_some_and(|c| !c.board.is_empty()) {
            item.history = old.is_some_and(|v| v.history);
        }
        // Peers can supply an app label and an image, never a path to execute.
        if let Some(src) = file.index.apps.get(&item.app) {
            cfg.apps
                .entry(item.app.clone())
                .or_insert_with(|| src.clone());
        }
        incoming.push(item);
    }
    let mut versions = HashMap::<String, String>::new();
    for mut item in incoming {
        let old_version = item.payload.clone();
        if old_version.is_empty() {
            ensure!(item.kind != Kind::Image, "快照缺少图像数据");
            patch.put(item, None);
        } else if let Some(id) = versions.get(&old_version) {
            item.payload = id.clone();
            patch.put(item, None);
        } else {
            let data = file.payload(secret, &old_version)?;
            ensure!(
                item.kind != Kind::Image || !data.png.is_empty(),
                "图像数据为空"
            );
            let id = item.id.clone();
            patch.put(item, Some(data));
            if let Some(Some(row)) = patch.edits.get(&id) {
                versions.insert(old_version, row.payload.clone());
            }
        }
        changed += 1;
    }
    // A board can have been deleted before all of its entries disappear on a
    // slow peer. Preserve any independent local history, but no dangling IDs.
    if let Some(connection) = scope {
        for r in db.items.values().filter(|r| {
            connection.contains(r, &db.config)
                && !r.board.is_empty()
                && cfg.board(&r.board).is_none()
        }) {
            if !patch.edits.contains_key(&r.id) {
                let mut row = (**r).clone();
                row.board.clear();
                patch.put(row, None);
            }
        }
    }
    patch.config = Some(cfg);
    Ok((patch, changed))
}
fn merge(
    db: &mut Library,
    file: &mut Archive,
    secret: &Secret,
    channel: Option<&str>,
) -> Result<usize> {
    let scope = channel
        .map(|id| {
            db.config
                .connections
                .iter()
                .find(|c| c.id == id)
                .ok_or_else(|| anyhow!("同步已停止"))
        })
        .transpose()?;
    let (patch, changed) = transfer_patch(db, file, secret, scope)?;
    let records = patch.edits.len();
    if changed > 0
        || scope.is_some_and(|c| {
            patch
                .config
                .as_ref()
                .and_then(|cfg| cfg.connections.iter().find(|n| n.id == c.id))
                .is_some_and(|n| n.removed != c.removed)
        })
    {
        db.commit(patch, false)?;
        db.forget_undo();
    }
    Ok(if channel.is_none() { records } else { changed })
}
fn files_for(folder: &Path, id: &str, invite: &Invite) -> Result<Vec<(String, PathBuf)>> {
    let mut files = Vec::new();
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let path = entry.path();
        if !entry.file_type()?.is_file()
            || path.extension().and_then(|s| s.to_str()) != Some("rpsdata")
        {
            continue;
        }
        let Some(peer) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !archive::valid_id(peer) || peer == id || (!invite.writable && peer != invite.owner) {
            continue;
        }
        files.push((peer.to_owned(), path));
        ensure!(files.len() <= 64, "此同步目录的设备数量超过上限");
    }
    files.sort();
    Ok(files)
}
fn peer_file(c: &Connection, device: &str) -> PathBuf {
    Path::new(&c.path).join(format!("{device}.rpsdata"))
}
fn label(c: &Connection, device: &str) -> String {
    format!("sync/{}/{device}", c.id)
}
fn validate_invite(connection: &Connection, invite: &Invite) -> Result<()> {
    ensure!(
        connection.id == invite.channel
            && connection.board == invite.board
            && connection.writable == invite.writable,
        "连接信息已更改，请重新连接"
    );
    Ok(())
}
fn publish(
    channel: &Connection,
    secret: &Secret,
    device: &str,
    index: &Index,
    get: impl FnMut(&str) -> Result<Payload>,
) -> Result<String> {
    if !channel.writable && !channel.owner {
        return Ok(String::new());
    }
    let fingerprint = index.fingerprint()?;
    let file = peer_file(channel, device);
    if channel.published != fingerprint || !file.is_file() {
        archive::write_archive(&file, secret, &label(channel, device), index, get)?;
    }
    Ok(fingerprint)
}
fn connection_for(db: &Library, id: &str) -> Result<Connection> {
    db.config
        .connections
        .iter()
        .find(|c| c.id == id)
        .cloned()
        .ok_or_else(|| anyhow!("同步未连接"))
}
fn cycle(runtime: &Runtime, id: &str) -> Result<usize> {
    let (channel, device) = {
        let s = runtime.session();
        (connection_for(&s.db, id)?, s.db.config.device_id.clone())
    };
    let path = Path::new(&channel.path);
    let secret = Secret::from_config(&channel.secret)?;
    let invite = archive::read_invite(&path.join(INVITE), &secret)?;
    validate_invite(&channel, &invite)?;
    let mut count = 0;
    for (peer, p) in files_for(path, &device, &invite)? {
        let mut file = Archive::read(&p, &secret, &label(&channel, &peer))?;
        count += merge(&mut runtime.session().db, &mut file, &secret, Some(id))?;
    }
    let (index, channel) = {
        let mut s = runtime.session();
        s.db.expire(now())?;
        s.prune_stack();
        let current = connection_for(&s.db, id)?;
        (Index::collect(&s.db, Some(&current)), current)
    };
    let hash = publish(&channel, &secret, &device, &index, |version| {
        runtime.session().db.store.payload(version)
    })?;
    let mut s = runtime.session();
    let mut cfg = s.db.config.clone();
    if let Some(saved) = cfg.connections.iter_mut().find(|c| c.id == id) {
        saved.last_sync = now();
        saved.published = hash;
        s.db.configure(cfg)?;
    }
    Ok(count)
}
fn make_channel(
    runtime: &Runtime,
    parent: &Path,
    board: &str,
    password: &str,
    editable: bool,
) -> Result<String> {
    let secret = Secret::fresh(password)?;
    let (channel, device, invite, idx) = {
        let s = runtime.session();
        ensure!(
            !s.db.config.connections.iter().any(|c| c.board == board),
            "此列表已经连接"
        );
        let id = new_id();
        let folder = parent.join(format!("RustPaste-{}", &id[..8]));
        let channel = Connection {
            id: id.clone(),
            path: folder.to_string_lossy().into_owned(),
            board: board.into(),
            owner: true,
            writable: board.is_empty() || editable,
            secret: secret.encode(),
            ..Default::default()
        };
        let name = if board.is_empty() {
            "RustPaste".into()
        } else {
            let b =
                s.db.config
                    .board(board)
                    .ok_or_else(|| anyhow!("找不到收藏板"))?;
            ensure!(!b.locked && !b.shared, "此收藏板不能共享");
            b.title.clone()
        };
        let device = s.db.config.device_id.clone();
        let invite = Invite {
            channel: id,
            owner: device.clone(),
            board: board.into(),
            writable: channel.writable,
            name,
        };
        let mut index = Index::collect(&s.db, Some(&channel));
        if !board.is_empty() {
            for b in &mut index.boards {
                b.shared = true;
            }
        }
        (channel, device, invite, index)
    };
    let folder = Path::new(&channel.path);
    std::fs::create_dir(folder)?;
    let fingerprint = publish(&channel, &secret, &device, &idx, |version| {
        runtime.session().db.store.payload(version)
    })?;
    archive::write_invite(&folder.join(INVITE), &secret, &invite)?;
    let mut s = runtime.session();
    let mut cfg = s.db.config.clone();
    if !board.is_empty() {
        let b = cfg
            .boards
            .iter_mut()
            .find(|b| b.id == board)
            .ok_or_else(|| anyhow!("收藏板已移除"))?;
        ensure!(!b.locked, "收藏板已锁定");
        b.shared = true;
    }
    cfg.connections.push(Connection {
        last_sync: now(),
        published: fingerprint,
        ..channel
    });
    s.db.configure(cfg)?;
    s.db.forget_undo();
    Ok(invite.channel)
}
fn join(runtime: &Runtime, path: &Path, password: &str, personal: bool) -> Result<String> {
    let secret = archive::from_password(path, password)?;
    let invite = archive::read_invite(path, &secret)?;
    ensure!(
        invite.board.is_empty() == personal,
        "所选文件不是对应类型的同步邀请"
    );
    let folder = path.parent().ok_or_else(|| anyhow!("请选择连接文件"))?;
    let channel = Connection {
        id: invite.channel.clone(),
        path: folder.to_string_lossy().into_owned(),
        board: invite.board.clone(),
        writable: invite.writable,
        secret: secret.encode(),
        ..Default::default()
    };
    let owner_path = peer_file(&channel, &invite.owner);
    let mut first = Archive::read(&owner_path, &secret, &label(&channel, &invite.owner))?;
    if !personal {
        ensure!(
            first.index.boards.len() == 1 && first.index.boards[0].id == channel.board,
            "共享收藏板不存在"
        );
    }
    let mut s = runtime.session();
    ensure!(
        !s.db
            .config
            .connections
            .iter()
            .any(|c| c.board == invite.board || c.id == invite.channel),
        "已经有对应的同步连接"
    );
    ensure!(
        personal || s.db.config.board(&channel.board).is_none(),
        "本机已经有此收藏板，请勿重复连接"
    );
    let (mut patch, _) = transfer_patch(&s.db, &mut first, &secret, Some(&channel))?;
    let cfg = patch.config.as_mut().unwrap();
    cfg.connections.push(Connection {
        owner: cfg.device_id == invite.owner,
        removed: first.index.removed,
        ..channel
    });
    s.db.commit(patch, false)?;
    s.db.forget_undo();
    drop(s);
    cycle(runtime, &invite.channel)?;
    Ok(invite.channel)
}
fn disconnect(db: &mut Library, id: &str) -> Result<()> {
    let mut cfg = db.config.clone();
    let channel = connection_for(db, id)?;
    cfg.connections.retain(|c| c.id != id);
    if let Some(board) = cfg.boards.iter_mut().find(|b| b.id == channel.board) {
        board.shared = false;
        board.modified = now();
    }
    db.configure(cfg)?;
    db.forget_undo();
    Ok(())
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct FileAction {
    pub op: String,
    pub id: String,
    pub board: String,
    pub password: String,
    pub editable: bool,
}
pub(crate) fn start(runtime: &Runtime) -> Result<Busy<'_>> {
    ensure!(
        !runtime.syncing.swap(true, Ordering::AcqRel),
        "另一个同步操作正在运行"
    );
    Ok(Busy(&runtime.syncing))
}
fn file_dialog(
    runtime: &Runtime,
    window: &WebviewWindow,
    action: FileAction,
) -> Result<Option<usize>> {
    let secret_text = Zeroizing::new(action.password);
    let _busy = start(runtime)?;
    ensure!(runtime.session().db.config.started, "请先完成首次设置");
    let _hold = runtime.hold();
    let dialog = || rfd::FileDialog::new().set_parent(window);
    let total = match action.op.as_str() {
        "backup" => {
            let Some(path) = dialog()
                .add_filter("RustPaste", &["rpbackup"])
                .set_file_name("RustPaste.rpbackup")
                .save_file()
            else {
                return Ok(None);
            };
            ensure!(
                path.extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("rpbackup")),
                "请将备份保存为 .rpbackup 文件"
            );
            let key = Secret::fresh(&secret_text)?;
            let index = Index::collect(&runtime.session().db, None);
            archive::write_archive(&path, &key, "backup", &index, |version| {
                runtime.session().db.store.payload(version)
            })?;
            index.entries.len()
        }
        "restore" => {
            let Some(path) = dialog().add_filter("RustPaste", &["rpbackup"]).pick_file() else {
                return Ok(None);
            };
            let key = archive::from_password(&path, &secret_text)?;
            let mut file = Archive::read(&path, &key, "backup")?;
            let mut s = runtime.session();
            merge(&mut s.db, &mut file, &key, None)?
        }
        "create" => {
            let Some(folder) = dialog().pick_folder() else {
                return Ok(None);
            };
            make_channel(
                runtime,
                &folder,
                &action.board,
                &secret_text,
                action.editable,
            )?;
            1
        }
        "join" | "joinShared" => {
            let Some(path) = dialog().add_filter("RustPaste", &["rpsync"]).pick_file() else {
                return Ok(None);
            };
            join(runtime, &path, &secret_text, action.op == "join")?;
            1
        }
        "disconnect" => {
            disconnect(&mut runtime.session().db, &action.id)?;
            1
        }
        "sync" => cycle(runtime, &action.id)?,
        _ => bail!("未知同步操作"),
    };
    Ok(Some(total))
}
#[tauri::command]
pub async fn sync_action(
    app: AppHandle,
    window: WebviewWindow,
    runtime: State<'_, Runtime>,
    action: FileAction,
) -> Reply<Option<usize>> {
    let result = file_dialog(&runtime, &window, action).map_err(message)?;
    if result.is_some() {
        let _ = crate::runtime::sync_stack(&app);
    }
    Ok(result)
}
pub fn in_background(app: &AppHandle) {
    let ids: Vec<_> = app
        .state::<Runtime>()
        .session()
        .db
        .config
        .connections
        .iter()
        .map(|c| c.id.clone())
        .collect();
    if ids.is_empty() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let runtime = app.state::<Runtime>();
        let Ok(_busy) = start(&runtime) else {
            return;
        };
        for id in ids {
            if cycle(&runtime, &id).is_err() {
                crate::runtime::remember(&app, "同步尚未完成，请检查连接目录或在设置中重试。");
            }
        }
        let _ = app.emit_to("main", "changed", ());
        let _ = crate::runtime::sync_stack(&app);
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        model::{Action, Capture, Source},
        storage::Storage,
    };
    fn library() -> Library {
        let mut lib = Library::new(Storage::memory().unwrap()).unwrap();
        lib.config.initialize();
        lib.config
            .boards
            .push(crate::model::Board::new("测试", "#ff383c"));
        lib
    }
    fn add(db: &mut Library, data: &str) -> String {
        let mut item = Item::new(Kind::Text, data.into());
        item.app = "test.exe".into();
        db.record(Capture {
            item,
            data: Payload {
                html: b"<b>example</b>".to_vec(),
                ..Default::default()
            },
            source: Source {
                color: "#0088ff".into(),
                label: "Test".into(),
                ..Default::default()
            },
        })
        .unwrap()
    }
    fn pin(db: &mut Library, id: &str, b: &str) {
        db.change(Action {
            op: "pin".into(),
            board: b.into(),
            ids: vec![id.into()],
            ..Default::default()
        })
        .unwrap();
    }
    #[test]
    fn private_folder_two_way_changes_delete_and_reconnect() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let a = Runtime::offline(library(), 0, false);
        let b = Runtime::offline(library(), 0, false);
        let first = add(&mut a.session().db, "设备一");
        let second = add(&mut b.session().db, "设备二");
        let pass = "two-way testing only";
        let id = make_channel(&a, temp.path(), "", pass, true)?;
        let path = PathBuf::from(&a.session().db.config.connections[0].path).join(INVITE);
        join(&b, &path, pass, true)?;
        cycle(&a, &id)?;
        assert_eq!(a.session().db.get(&second)?.text, "设备二");
        assert_eq!(b.session().db.get(&first)?.text, "设备一");
        b.session().db.change(Action {
            op: "save".into(),
            id: first.clone(),
            text: "修改".into(),
            ..Default::default()
        })?;
        cycle(&b, &id)?;
        cycle(&a, &id)?;
        assert_eq!(a.session().db.get(&first)?.text, "修改");
        a.session().db.change(Action {
            op: "remove".into(),
            ids: vec![second.clone()],
            ..Default::default()
        })?;
        cycle(&a, &id)?;
        cycle(&b, &id)?;
        assert!(!b.session().db.items.contains_key(&second));
        disconnect(&mut b.session().db, &id)?;
        assert!(b.session().db.config.connections.is_empty());
        join(&b, &path, pass, true)?;
        assert!(!b.session().db.items.contains_key(&second));
        Ok(())
    }
    #[test]
    fn file_records_never_export_local_permission_or_file_thumbnails() -> Result<()> {
        let mut db = library();
        let mut item = Item::new(Kind::File, r"C:\Reports\image.png".into());
        item.local_file = true;
        item.has_image = true;
        let id = db.record(Capture {
            item,
            data: Payload {
                thumb: vec![1, 2, 3],
                ..Default::default()
            },
            source: Source {
                label: "Explorer".into(),
                color: "#3399ff".into(),
                icon: String::new(),
            },
        })?;
        let out = Index::collect(&db, None);
        let exported = &out.entries[&id];
        assert!(!exported.local_file && !exported.has_image && exported.payload.is_empty());
        assert!(db.get(&id)?.local_file);
        Ok(())
    }
    #[test]
    fn backup_roundtrip_and_additive_restore_exclude_locked_rows() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("sample.rpbackup");
        let mut local = library();
        let id = add(&mut local, "backup-test-clipboard");
        let hidden = add(&mut local, "locked");
        let board = local.config.boards[0].id.clone();
        pin(&mut local, &hidden, &board);
        local.set_board_lock(&board, true)?;
        let idx = Index::collect(&local, None);
        assert_eq!(idx.entries.len(), 1);
        let password = "sample backup phrase";
        let key = Secret::fresh(password)?;
        archive::write_archive(&file, &key, "backup", &idx, |v| local.store.payload(v))?;
        let raw = std::fs::read(&file)?;
        assert!(!raw.windows(21).any(|b| b == b"backup-test-clipboard"));
        let restored = archive::from_password(&file, password)?;
        let mut remote = Archive::read(&file, &restored, "backup")?;
        let mut fresh = library();
        let other = add(&mut fresh, "local changes");
        assert_eq!(merge(&mut fresh, &mut remote, &restored, None)?, 1);
        assert!(!fresh.items.contains_key(&hidden));
        assert_eq!(fresh.get(&id)?.text, "backup-test-clipboard");
        assert_eq!(
            fresh.store.part(&fresh.get(&id)?.payload, "html")?,
            b"<b>example</b>"
        );
        assert!(fresh.get(&other).is_ok());
        assert_eq!(merge(&mut fresh, &mut remote, &restored, None)?, 0);
        assert!(Archive::read(&file, &Secret::fresh("not the password")?, "backup").is_err());
        Ok(())
    }
    #[test]
    fn single_board_sync_never_publishes_other_history_and_honors_removals() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut local = library();
        let id = add(&mut local, "visible");
        add(&mut local, "private");
        let board = local.config.boards[0].id.clone();
        pin(&mut local, &id, &board);
        local.config.boards[0].shared = true;
        let key = Secret::fresh("second-test-password")?;
        let mut channel = Connection {
            id: new_id(),
            board: board.clone(),
            owner: true,
            secret: key.encode(),
            path: dir.path().to_string_lossy().into(),
            ..Default::default()
        };
        let device = local.config.device_id.clone();
        local.config.connections.push(channel.clone());
        let index = Index::collect(&local, Some(&channel));
        assert_eq!(index.entries.len(), 1);
        assert!(!index.entries[&id].history);
        assert_eq!(index.boards.len(), 1);
        channel.published = publish(&channel, &key, &device, &index, |v| local.store.payload(v))?;
        let mut remote = library();
        let secret = Secret::from_config(&channel.secret)?;
        let mut file = Archive::read(
            &peer_file(&channel, &device),
            &secret,
            &label(&channel, &device),
        )?;
        let read_only = Connection {
            owner: false,
            ..channel.clone()
        };
        remote.config.connections.push(read_only);
        merge(&mut remote, &mut file, &secret, Some(&channel.id))?;
        drop(file);
        assert_eq!(remote.items.len(), 1);
        assert_eq!(remote.get(&id)?.text, "visible");
        assert!(remote.require_editable(&board).is_err());
        pin(&mut local, &id, "");
        let mut idx = Index::collect(&local, Some(&local.config.connections[0]));
        assert!(!idx.entries.contains_key(&id));
        assert!(idx.removed.contains_key(&id));
        idx.removed.insert(id.clone(), now() + 2);
        publish(&channel, &key, &device, &idx, |v| local.store.payload(v))?;
        let mut remote_file = Archive::read(
            &peer_file(&channel, &device),
            &secret,
            &label(&channel, &device),
        )?;
        merge(&mut remote, &mut remote_file, &secret, Some(&channel.id))?;
        assert!(remote.items.is_empty());
        assert!(local.get(&id).is_ok());
        Ok(())
    }
}
