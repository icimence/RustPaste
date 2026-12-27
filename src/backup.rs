//! Manual, encrypted local backups. No directory is monitored or remembered.
use crate::{
    archive::{self, Archive, Index, Secret},
    commands::{message, Reply},
    history::{Library, Patch},
    model::Kind,
    runtime::{Busy, Runtime},
};
use anyhow::{ensure, Result};
use serde::Deserialize;
use std::{
    collections::{BTreeSet, HashMap},
    path::Path,
    sync::atomic::Ordering,
};
use tauri::{AppHandle, WebviewWindow};
use zeroize::Zeroizing;

/// Restore is additive, even for a board whose name changed after export.
/// Decrypt all required attachments before committing any edits.
fn merge(db: &mut Library, file: &mut Archive, secret: &Secret) -> Result<usize> {
    let mut cfg = db.config.clone();
    let mut patch = Patch::default();
    let mut allowed = BTreeSet::new();
    for board in &file.index.boards {
        if let Some(current) = cfg.board(&board.id) {
            if current.locked {
                continue;
            }
        } else {
            cfg.boards.push(board.clone());
        }
        allowed.insert(board.id.clone());
    }
    let mut versions = HashMap::<String, String>::new();
    let incoming: Vec<_> = file
        .index
        .entries
        .values()
        .filter(|row| {
            !db.items.contains_key(&row.id)
                && (row.board.is_empty() || allowed.contains(&row.board))
        })
        .cloned()
        .collect();
    for row in &incoming {
        let id = &row.id;
        let mut item = (**row).clone();
        item.local_file = false;
        if let Some(source) = file.index.apps.get(&item.app) {
            cfg.apps
                .entry(item.app.clone())
                .or_insert_with(|| source.clone());
        }
        let previous = item.payload.clone();
        if previous.is_empty() {
            ensure!(item.kind != Kind::Image, "备份缺少图像数据");
            patch.put(item, None);
        } else if let Some(local) = versions.get(&previous) {
            item.payload = local.clone();
            patch.put(item, None);
        } else {
            let data = file.payload(secret, &previous)?;
            ensure!(
                item.kind != Kind::Image || !data.png.is_empty(),
                "图像数据为空"
            );
            patch.put(item, Some(data));
            if let Some(Some(row)) = patch.edits.get(id) {
                versions.insert(previous, row.payload.clone());
            }
        }
    }
    let records = patch.edits.len();
    if records != 0 || cfg.boards.len() != db.config.boards.len() {
        patch.config = Some(cfg);
        db.commit(patch, false)?;
        db.forget_undo();
    }
    Ok(records)
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Operation {
    Backup,
    Restore,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileAction {
    op: Operation,
    password: String,
}
pub(crate) fn start(runtime: &Runtime) -> Result<Busy<'_>> {
    ensure!(
        !runtime.backing_up.swap(true, Ordering::AcqRel),
        "正在备份或恢复，请稍后再试"
    );
    Ok(Busy(&runtime.backing_up))
}
fn export(runtime: &Runtime, path: &Path, secret: &str) -> Result<usize> {
    ensure!(
        path.extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("rpbackup")),
        "请将备份保存为 .rpbackup 文件"
    );
    let key = Secret::fresh(secret)?;
    let index = Index::collect(&runtime.session().db);
    archive::write_archive(path, &key, "backup", &index, |version| {
        runtime.session().db.store.payload(version)
    })?;
    Ok(index.entries.len())
}
fn restore(runtime: &Runtime, path: &Path, secret: &str) -> Result<usize> {
    let key = archive::from_password(path, secret)?;
    let mut file = Archive::read(path, &key, "backup")?;
    merge(&mut runtime.session().db, &mut file, &key)
}
fn file_dialog(
    runtime: &Runtime,
    window: &WebviewWindow,
    action: FileAction,
) -> Result<Option<usize>> {
    let password = Zeroizing::new(action.password);
    let _busy = start(runtime)?;
    ensure!(runtime.session().db.config.started, "请先完成首次设置");
    let _hold = runtime.hold();
    let dialog = rfd::FileDialog::new()
        .set_parent(window)
        .add_filter("RustPaste", &["rpbackup"]);
    let total = match action.op {
        Operation::Backup => {
            let Some(path) = dialog.set_file_name("RustPaste.rpbackup").save_file() else {
                return Ok(None);
            };
            export(runtime, &path, &password)?
        }
        Operation::Restore => {
            let Some(path) = dialog.pick_file() else {
                return Ok(None);
            };
            restore(runtime, &path, &password)?
        }
    };
    Ok(Some(total))
}
#[tauri::command]
pub async fn backup_action(
    app: AppHandle,
    window: WebviewWindow,
    action: FileAction,
) -> Reply<Option<usize>> {
    use tauri::Manager;
    if window.label() != "main" {
        return Err("请从主面板操作".into());
    }
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        file_dialog(&handle.state::<Runtime>(), &window, action)
    })
    .await
    .map_err(|_| "备份操作中断".to_owned())?
    .map_err(message)?;
    if result.is_some() {
        let _ = crate::runtime::sync_stack(&app);
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        model::{Action, Capture, Item, Payload, Source},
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
        let out = Index::collect(&db);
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
        let idx = Index::collect(&local);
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
        assert_eq!(merge(&mut fresh, &mut remote, &restored)?, 1);
        assert!(!fresh.items.contains_key(&hidden));
        assert_eq!(fresh.get(&id)?.text, "backup-test-clipboard");
        assert_eq!(
            fresh.store.part(&fresh.get(&id)?.payload, "html")?,
            b"<b>example</b>"
        );
        assert!(fresh.get(&other).is_ok());
        assert_eq!(merge(&mut fresh, &mut remote, &restored)?, 0);
        assert!(Archive::read(&file, &Secret::fresh("not the password")?, "backup").is_err());
        Ok(())
    }

    #[test]
    fn old_channel_operations_and_extra_fields_are_rejected() {
        for op in ["sync", "create", "join", "joinShared", "disconnect"] {
            assert!(serde_json::from_value::<FileAction>(
                serde_json::json!({"op":op, "password":"secret-test"})
            )
            .is_err());
        }
        assert!(serde_json::from_str::<FileAction>(
            r#"{"op":"backup","password":"valid password","board":"x"}"#
        )
        .is_err());
    }
    #[test]
    fn older_configuration_keeps_local_boards_without_accessing_old_directories() -> Result<()> {
        let mut db = library();
        let board = db.config.boards[0].id.clone();
        let id = add(&mut db, "kept locally");
        pin(&mut db, &id, &board);
        let mut legacy = serde_json::to_value(&db.config)?;
        legacy["connections"] = serde_json::json!([{"id":"unused","path":"unavailable-path","board":board,"writable":false,"owner":false,"secret":"unused-secret"}]);
        legacy["boards"][0]["shared"] = serde_json::json!(true);
        db.configure(serde_json::from_value(legacy)?)?;
        assert_eq!(db.get(&id)?.board, board);
        assert_eq!(db.get(&id)?.text, "kept locally");
        db.set_board_lock(&board, true)?;
        assert!(db.get(&id).is_err());
        assert!(Index::collect(&db).entries.is_empty());
        let json = serde_json::to_string(&db.config)?;
        assert!(!json.contains("unused-secret") && !json.contains("unavailable-path"));
        Ok(())
    }
    #[test]
    fn failed_restore_never_changes_the_library() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = Runtime::offline(library(), 0, false);
        let target = Runtime::offline(library(), 0, false);
        let here = add(&mut target.session().db, "local value");
        let id = add(&mut source.session().db, "travel");
        let path = dir.path().join("history.rpbackup");
        let pass = "secret for backup test";
        assert_eq!(export(&source, &path, pass)?, 1);
        assert!(restore(&target, &path, "incorrect phrase").is_err());
        let mut data = std::fs::read(&path)?;
        *data.last_mut().unwrap() ^= 1;
        std::fs::write(&path, &data)?;
        assert!(restore(&target, &path, pass).is_err());
        let s = target.session();
        assert_eq!(s.db.items.len(), 1);
        assert_eq!(s.db.config.boards.len(), 1);
        assert!(s.db.get(&id).is_err());
        assert_eq!(s.db.get(&here)?.text, "local value");
        Ok(())
    }
}
