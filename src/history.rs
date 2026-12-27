use crate::{
    model::{
        new_id, now, Action, Board, Capture, ChangeResult, Config, Item, Kind, Payload, Prefs,
        Query, DAY,
    },
    storage::{Edits, Rows, Storage},
};
use anyhow::{anyhow, bail, ensure, Result};
use serde::Serialize;
use std::{
    collections::{HashSet, VecDeque},
    sync::Arc,
};

const MAX_UNDO: usize = 20;

#[derive(Default)]
pub struct Patch {
    pub config: Option<Config>,
    pub edits: Edits,
    pub files: Vec<(String, Payload)>,
}
impl Patch {
    pub fn put(&mut self, mut item: Item, data: Option<Payload>) {
        if let Some(files) = data {
            if files.empty() {
                item.payload.clear();
            } else {
                item.payload = new_id();
                self.files.push((item.payload.clone(), files));
            }
        }
        if item.history || !item.board.is_empty() {
            self.edits.insert(item.id.clone(), Some(Arc::new(item)));
        } else {
            self.edits.insert(item.id, None);
        }
    }
}
struct Undo {
    entries: Edits,
    boards: Option<Vec<Board>>,
}
#[derive(Serialize)]
pub struct Results {
    pub ids: Vec<String>,
    pub items: Vec<Item>,
}
pub struct Library {
    pub store: Storage,
    pub config: Config,
    pub items: Rows,
    pub unlocked: bool,
    undo: VecDeque<Undo>,
    garbage: HashSet<String>,
}
impl Library {
    pub fn new(store: Storage) -> Result<Self> {
        let (config, items) = store.load()?;
        let mut lib = Self {
            store,
            config,
            items,
            unlocked: false,
            undo: VecDeque::new(),
            garbage: HashSet::new(),
        };
        lib.expire(now())?;
        Ok(lib)
    }
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    pub fn require_board(&self, board: &str) -> Result<()> {
        if !board.is_empty() {
            let b = self
                .config
                .board(board)
                .ok_or_else(|| anyhow!("收藏板不存在"))?;
            ensure!(!b.locked || self.unlocked, "请先解锁收藏板");
        }
        Ok(())
    }
    pub fn get(&self, id: &str) -> Result<&Item> {
        let item = self.items.get(id).ok_or_else(|| anyhow!("记录已移除"))?;
        self.require_board(&item.board)?;
        Ok(item)
    }
    pub fn browse(&self, q: &Query) -> Result<Results> {
        if !q.search {
            self.require_board(&q.board)?;
        }
        let terms: Vec<_> = q.text.split_whitespace().map(str::to_lowercase).collect();
        let mut matched: Vec<_> = self
            .items
            .values()
            .filter(|r| q.matches(r, &self.config, &terms))
            .collect();
        if !q.board.is_empty() && !q.search {
            matched.sort_unstable_by_key(|r| (r.position, &r.id));
        } else {
            matched.sort_unstable_by_key(|r| std::cmp::Reverse((r.time, &r.id)));
        }
        Ok(Results {
            ids: matched.iter().map(|r| r.id.clone()).collect(),
            items: matched.iter().take(24).map(|r| r.card(false)).collect(),
        })
    }
    pub fn commit(&mut self, p: Patch, undoable: bool) -> Result<()> {
        let mut inverse = Undo {
            entries: Edits::new(),
            boards: None,
        };
        if undoable && p.config.is_some() {
            inverse.boards = Some(self.config.boards.clone());
        }
        for (id, item) in &p.edits {
            if let Some(row) = item {
                row.validate()?;
            }
            if undoable {
                inverse
                    .entries
                    .insert(id.clone(), self.items.get(id).cloned());
            }
        }
        // Memory and the undo list change only after the SQLite transaction succeeds.
        self.store.commit(p.config.as_ref(), &p.edits, &p.files)?;
        if let Some(cfg) = p.config {
            self.config = cfg;
        }
        for (id, edit) in p.edits {
            let previous = if let Some(row) = edit {
                self.items.insert(id, row)
            } else {
                self.items.remove(&id)
            };
            if let Some(item) = previous.filter(|r| !r.payload.is_empty()) {
                self.garbage.insert(item.payload.clone());
            }
        }
        if undoable {
            self.undo.push_back(inverse);
            if self.undo.len() > MAX_UNDO {
                self.undo.pop_front();
            }
        }
        self.collect_garbage();
        Ok(())
    }
    fn collect_garbage(&mut self) {
        if self.garbage.is_empty() {
            return;
        }
        let mut candidates = self.garbage.clone();
        for row in self.undo.iter().flat_map(|u| u.entries.values().flatten()) {
            candidates.remove(&row.payload);
        }
        if self.store.collect(&candidates).is_ok() {
            self.garbage.retain(|v| !candidates.contains(v));
        }
    }
    pub fn forget_undo(&mut self) {
        self.undo.clear();
        self.collect_garbage();
    }
    pub fn lock_all(&mut self) {
        self.unlocked = false;
        self.forget_undo();
    }
    pub fn configure(&mut self, config: Config) -> Result<()> {
        config.prefs.validate()?;
        self.commit(
            Patch {
                config: Some(config),
                ..Default::default()
            },
            false,
        )
    }
    pub fn set_prefs(&mut self, prefs: Prefs) -> Result<()> {
        let mut cfg = self.config.clone();
        let retention_changed = cfg.prefs.keep != prefs.keep;
        cfg.prefs = prefs;
        self.configure(cfg)?;
        if retention_changed {
            self.expire(now())?;
        }
        Ok(())
    }
    fn redact_history(&mut self, cutoff: i64) -> Result<()> {
        let mut p = Patch::default();
        for item in self.items.values().filter(|r| r.history && r.time < cutoff) {
            let mut row = (**item).clone();
            row.history = false;
            row.modified = now();
            p.put(row, None);
        }
        if !p.edits.is_empty() {
            self.commit(p, false)?;
            self.forget_undo();
        }
        Ok(())
    }
    pub fn expire(&mut self, at: i64) -> Result<()> {
        let keep = self.config.prefs.keep;
        if keep != 0 {
            self.redact_history(at - DAY * keep as i64)?;
        }
        Ok(())
    }
    pub fn record(&mut self, cap: Capture) -> Result<String> {
        let Capture {
            mut item,
            source,
            data,
        } = cap;
        ensure!(self.config.active(), "记录已暂停");
        let old = self.items.values().find(|r| {
            r.kind == item.kind
                && r.digest == item.digest
                && !self.config.locked(&r.board)
                && self.require_board(&r.board).is_ok()
        });
        if let Some(existing) = old {
            item.id = existing.id.clone();
            item.board = existing.board.clone();
            item.position = existing.position;
            item.title = existing.title.clone();
            if item.time <= existing.time {
                item.time = existing.time + 1;
            }
            // Preserve an already fetched link preview on a repeated copy.
            if existing.kind == Kind::Link
                && data.empty()
                && existing.has_image
                && self.config.prefs.previews
            {
                item.payload = existing.payload.clone();
                item.has_image = true;
                item.caption = existing.caption.clone();
            }
        }
        item.history = true;
        item.device = self.config.prefs.device.clone();
        item.modified = now();
        let id = item.id.clone();
        let mut p = Patch::default();
        if self.config.apps.get(&item.app).is_none_or(|a| {
            a.icon != source.icon || a.label != source.label || a.color != source.color
        }) {
            let mut cfg = self.config.clone();
            cfg.apps.insert(item.app.clone(), source);
            p.config = Some(cfg);
        }
        let reuse = !item.payload.is_empty() && data.empty();
        p.put(item, if reuse { None } else { Some(data) });
        self.commit(p, false)?;
        // A subsequent copy supersedes any edits previously made to this same row.
        self.undo.retain(|u| !u.entries.contains_key(&id));
        Ok(id)
    }
    pub fn undo(&mut self) -> Result<()> {
        let Some(undo) = self.undo.back() else {
            return Ok(());
        };
        let mut p = Patch::default();
        for (id, x) in &undo.entries {
            let mut original = x.as_deref().cloned();
            if let Some(item) = &mut original {
                item.modified = now();
            }
            p.edits.insert(id.clone(), original.map(Arc::new));
        }
        if let Some(boards) = &undo.boards {
            let mut cfg = self.config.clone();
            cfg.boards = boards.clone();
            p.config = Some(cfg);
        }
        self.commit(p, false)?;
        self.undo.pop_back();
        self.collect_garbage();
        Ok(())
    }
    fn positions(&self, board: &str, except: &HashSet<&str>) -> Vec<String> {
        let mut ordered: Vec<_> = self
            .items
            .values()
            .filter(|r| r.board == board && !except.contains(r.id.as_str()))
            .collect();
        ordered.sort_unstable_by_key(|r| (r.position, &r.id));
        ordered.into_iter().map(|r| r.id.clone()).collect()
    }
    fn pin(&self, a: &Action, p: &mut Patch) -> Result<()> {
        self.require_board(&a.board)?;
        let locked = self.config.locked(&a.board);
        let mut moving = Vec::new();
        let mut skip = HashSet::new();
        for id in &a.ids {
            ensure!(skip.insert(id.as_str()), "重复的记录");
            let mut item = self.get(id)?.clone();
            self.require_board(&item.board)?;
            let was_locked = self.config.locked(&item.board);
            if locked {
                if a.keep && !was_locked {
                    item.id = new_id();
                }
                item.history = false;
            } else if was_locked {
                item.history = true;
            }
            item.board = a.board.clone();
            item.modified = now();
            moving.push(item);
        }
        if a.board.is_empty() {
            for item in moving {
                p.put(item, None);
            }
            return Ok(());
        }
        let mut order = self.positions(&a.board, &skip);
        let start = order
            .iter()
            .position(|id| id == &a.before)
            .unwrap_or(order.len());
        order.splice(start..start, moving.iter().map(|item| item.id.clone()));
        for (i, id) in order.iter().enumerate() {
            if (start..start + moving.len()).contains(&i) {
                continue;
            }
            let r = self.get(id)?;
            if r.position != i as i64 {
                let mut item = r.clone();
                item.position = i as i64;
                item.modified = now();
                p.put(item, None);
            }
        }
        for (i, mut item) in moving.into_iter().enumerate() {
            item.position = (start + i) as i64;
            p.put(item, None);
        }
        Ok(())
    }
    pub fn set_board_lock(&mut self, id: &str, locked: bool) -> Result<()> {
        let mut cfg = self.config.clone();
        let board = cfg
            .boards
            .iter_mut()
            .find(|b| b.id == id)
            .ok_or_else(|| anyhow!("未找到收藏板"))?;
        ensure!(locked || self.unlocked, "请先验证身份");
        board.locked = locked;
        board.modified = now();
        let mut p = Patch {
            config: Some(cfg),
            ..Patch::default()
        };
        for r in self.items.values().filter(|r| r.board == id) {
            let mut item = (**r).clone();
            item.history = !locked;
            item.modified = now();
            p.put(item, None);
        }
        self.commit(p, false)?;
        self.forget_undo();
        if locked {
            self.unlocked = false;
        }
        Ok(())
    }

    pub fn change(&mut self, a: Action) -> Result<ChangeResult> {
        ensure!(self.config.started, "请先完成首次设置");
        let mut result = ChangeResult::default();
        let mut p = Patch::default();
        let mut undoable = true;
        match a.op.as_str() {
            "undo" => {
                self.undo()?;
                return Ok(result);
            }
            "erase" => {
                self.redact_history(i64::MAX)?;
                self.forget_undo();
                return Ok(result);
            }
            "board" => {
                let mut cfg = self.config.clone();
                if a.board.is_empty() {
                    let board = Board::new(a.title.trim(), &a.color);
                    board.validate()?;
                    result.board = board.id.clone();
                    cfg.boards.push(board);
                } else {
                    self.require_board(&a.board)?;
                    let b = cfg
                        .boards
                        .iter_mut()
                        .find(|b| b.id == a.board)
                        .ok_or_else(|| anyhow!("收藏板不存在"))?;
                    b.title = a.title.trim().to_owned();
                    b.color = a.color;
                    b.modified = now();
                    b.validate()?;
                }
                p.config = Some(cfg);
            }
            "deleteBoard" => {
                ensure!(!a.board.is_empty(), "不能删除剪贴板");
                self.require_board(&a.board)?;
                let mut cfg = self.config.clone();
                cfg.boards.retain(|b| b.id != a.board);
                for r in self.items.values().filter(|r| r.board == a.board) {
                    let mut item = (**r).clone();
                    item.board.clear();
                    item.modified = now();
                    p.put(item, None);
                }
                p.config = Some(cfg);
                undoable = false;
            }
            "reorderBoards" => {
                let mut cfg = self.config.clone();
                ensure!(
                    cfg.boards.len() == a.ids.len()
                        && cfg.boards.iter().all(|b| a.ids.contains(&b.id)),
                    "收藏板列表已改变"
                );
                cfg.boards
                    .sort_by_key(|b| a.ids.iter().position(|id| id == &b.id));
                p.config = Some(cfg);
            }
            "pin" => self.pin(&a, &mut p)?,
            "remove" => {
                for id in a.ids {
                    let mut item = self.get(&id)?.clone();
                    if !a.board.is_empty() || !item.history {
                        self.require_board(&item.board)?;
                        ensure!(
                            a.board.is_empty() || item.board == a.board,
                            "记录已移至其他收藏板"
                        );
                        item.board.clear();
                    } else {
                        item.history = false;
                    }
                    item.modified = now();
                    p.put(item, None);
                }
            }
            "rename" => {
                let mut item = self.get(&a.id)?.clone();
                self.require_board(&item.board)?;
                item.title = a.title.trim().to_string();
                item.modified = now();
                p.put(item, None);
            }
            "save" => {
                let kind = Kind::from_text(&a.text);
                let mut item = Item::new(kind, a.text);
                if a.id.is_empty() {
                    self.require_board(&a.board)?;
                    item.device = self.config.prefs.device.clone();
                    item.app = "rustpaste".into();
                    item.history = a.board.is_empty();
                    item.board = a.board;
                    if !item.board.is_empty() {
                        item.position = self
                            .items
                            .values()
                            .filter(|r| r.board == item.board)
                            .map(|r| r.position)
                            .min()
                            .unwrap_or(0)
                            .saturating_sub(1);
                    }
                } else {
                    let original = self.get(&a.id)?;
                    self.require_board(&original.board)?;
                    ensure!(
                        !matches!(original.kind, Kind::Image | Kind::File),
                        "无法将此类型编辑为文本"
                    );
                    item.id = original.id.clone();
                    item.board = original.board.clone();
                    item.title = original.title.clone();
                    item.position = original.position;
                    item.history = original.history;
                    item.time = original.time;
                    item.device = original.device.clone();
                    item.app = original.app.clone();
                    if item.text == original.text && original.html == a.html {
                        return Ok(result);
                    }
                }
                item.html = a.html;
                result.focus = item.id.clone();
                p.put(item, None);
            }
            _ => bail!("未知的记录操作"),
        }
        self.commit(p, undoable)?;
        if !undoable {
            self.forget_undo();
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Tag;
    fn lib() -> Library {
        let mut db = Library::new(Storage::memory().unwrap()).unwrap();
        db.config.initialize();
        db.config.boards = vec![Board::new("A", "#ff383c"), Board::new("B", "#34c759")];
        db
    }
    fn record(db: &mut Library, s: &str) -> String {
        db.record(Capture {
            item: Item::new(Kind::from_text(s), s.into()),
            ..Default::default()
        })
        .unwrap()
    }
    fn pin(db: &mut Library, id: &str, board: &str) {
        db.change(Action {
            op: "pin".into(),
            ids: vec![id.into()],
            board: board.into(),
            ..Default::default()
        })
        .unwrap();
    }
    #[test]
    fn deduplicates_newest_without_losing_a_pin_or_whitespace() {
        let mut db = lib();
        let b = db.config.boards[0].id.clone();
        let id = record(&mut db, " 文字 🦀\r\n");
        pin(&mut db, &id, &b);
        record(&mut db, "second");
        assert_eq!(record(&mut db, " 文字 🦀\r\n"), id);
        assert_eq!(db.items.len(), 2);
        assert_eq!(db.get(&id).unwrap().text, " 文字 🦀\r\n");
        assert_eq!(db.get(&id).unwrap().board, b);
    }
    #[test]
    fn reorder_keeps_selection_order_and_rejects_a_stale_board_list() -> Result<()> {
        let mut db = lib();
        let boards: Vec<_> = db.config.boards.iter().map(|b| b.id.clone()).collect();
        let board = &boards[0];
        let entries: Vec<_> = ["one", "two", "three", "four"]
            .into_iter()
            .map(|s| record(&mut db, s))
            .collect();
        db.change(Action {
            op: "pin".into(),
            ids: entries.clone(),
            board: board.clone(),
            ..Default::default()
        })?;
        db.change(Action {
            op: "pin".into(),
            ids: entries[2..].to_vec(),
            board: board.clone(),
            before: entries[0].clone(),
            ..Default::default()
        })?;
        let q = Query {
            board: board.clone(),
            ..Default::default()
        };
        assert_eq!(db.browse(&q)?.ids, [&entries[2..], &entries[..2]].concat());
        db.undo()?;
        assert_eq!(db.browse(&q)?.ids, entries);
        db.change(Action {
            op: "reorderBoards".into(),
            ids: boards.iter().rev().cloned().collect(),
            ..Default::default()
        })?;
        assert_eq!(db.config.boards[0].id, boards[1]);
        assert!(db
            .change(Action {
                op: "reorderBoards".into(),
                ids: vec![board.clone(), board.clone()],
                ..Default::default()
            })
            .is_err());
        assert_eq!(db.config.boards[0].id, boards[1]);
        Ok(())
    }
    #[test]
    fn moving_to_a_locked_board_removes_queue_and_undo_references() -> Result<()> {
        use crate::stack::{Stack, StackAction};
        let mut db = lib();
        let board = db.config.boards[0].id.clone();
        let hidden = record(&mut db, "sensitive");
        let public = record(&mut db, "ordinary");
        let mut stack = Stack::default();
        stack.add(vec![hidden.clone(), public.clone()]);
        stack.edit(StackAction {
            op: "reverse".into(),
            ..Default::default()
        })?;
        pin(&mut db, &hidden, &board);
        db.set_board_lock(&board, true)?;
        stack.prune(&db);
        assert!(db.get(&hidden).is_err());
        assert_eq!(stack.transfer(None, true)?.1, vec![public.clone()]);
        stack.edit(StackAction {
            op: "undo".into(),
            ..Default::default()
        })?;
        assert_eq!(stack.transfer(None, true)?.1, vec![public.clone()]);
        assert!(!db.can_undo());
        db.unlocked = true;
        db.change(Action {
            op: "pin".into(),
            board: board.clone(),
            ids: vec![public.clone()],
            keep: true,
            ..Default::default()
        })?;
        assert_eq!(
            db.browse(&Query {
                board: board.clone(),
                ..Default::default()
            })?
            .ids
            .len(),
            2
        );
        db.lock_all();
        assert_eq!(db.browse(&Query::default())?.ids, vec![public]);
        assert!(db.set_board_lock(&board, false).is_err());
        Ok(())
    }
    #[test]
    fn expiration_and_erase_keep_pins_and_allow_board_only_deletion() {
        let mut db = lib();
        let b = db.config.boards[1].id.clone();
        let id = record(&mut db, "one");
        pin(&mut db, &id, &b);
        record(&mut db, "two");
        db.expire(now() + 31 * DAY).unwrap();
        assert_eq!(db.items.len(), 1);
        assert!(!db.get(&id).unwrap().history);
        let next = record(&mut db, "three");
        pin(&mut db, &next, &b);
        db.change(Action {
            op: "erase".into(),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(db.items.len(), 2);
        assert!(db.browse(&Query::default()).unwrap().ids.is_empty());
        db.change(Action {
            op: "deleteBoard".into(),
            board: b,
            ..Default::default()
        })
        .unwrap();
        assert!(db.items.is_empty());
        assert!(!db.can_undo());
    }
    #[test]
    fn one_board_at_a_time_and_remove_from_each_context() {
        let mut db = lib();
        let a = db.config.boards[0].id.clone();
        let b = db.config.boards[1].id.clone();
        let id = record(&mut db, "work");
        pin(&mut db, &id, &a);
        pin(&mut db, &id, &b);
        assert_eq!(db.get(&id).unwrap().board, b);
        let act = |board: String| Action {
            op: "remove".into(),
            board,
            ids: vec![id.clone()],
            ..Default::default()
        };
        db.change(act(b.clone())).unwrap();
        assert!(db.get(&id).unwrap().board.is_empty());
        db.undo().unwrap();
        assert_eq!(db.get(&id).unwrap().board, b);
        db.change(act(String::new())).unwrap();
        assert!(!db.get(&id).unwrap().history);
        assert_eq!(db.get(&id).unwrap().board, b);
    }
    #[test]
    fn locked_content_does_not_leak_into_global_search_or_history() {
        let mut db = lib();
        let b = db.config.boards[0].id.clone();
        let id = record(&mut db, "never display");
        pin(&mut db, &id, &b);
        db.set_board_lock(&b, true).unwrap();
        assert!(db.get(&id).is_err());
        assert!(db.browse(&Query::default()).unwrap().ids.is_empty());
        db.unlocked = true;
        assert!(db
            .browse(&Query {
                search: true,
                ..Default::default()
            })
            .unwrap()
            .ids
            .is_empty());
        assert_eq!(
            db.browse(&Query {
                board: b,
                ..Default::default()
            })
            .unwrap()
            .ids,
            vec![id]
        );
        db.lock_all();
        assert!(!db.can_undo());
    }
    #[test]
    fn matching_across_boards_supports_grouped_filters_and_ocr() {
        let mut db = lib();
        let b = db.config.boards[0].id.clone();
        let mut item = Item::new(Kind::Image, String::new());
        item.ocr = "试验 Foo Bar".into();
        item.app = "test.exe".into();
        let id = db
            .record(Capture {
                item,
                ..Default::default()
            })
            .unwrap();
        pin(&mut db, &id, &b);
        record(&mut db, "foo 试验");
        let tag = |group: &str, v: &str| Tag {
            group: group.to_string(),
            value: v.to_string(),
            ..Default::default()
        };
        let mut q = Query {
            search: true,
            text: "foo 试验".into(),
            tags: vec![tag("type", "image"), tag("type", "link"), tag("board", &b)],
            ..Default::default()
        };
        assert_eq!(db.browse(&q).unwrap().ids, vec![id]);
        q.tags.push(tag("app", "another.exe"));
        assert!(db.browse(&q).unwrap().ids.is_empty());
    }
    #[test]
    fn database_commit_and_undo_preserve_binary_assets() {
        let mut db = lib();
        let id = db
            .record(Capture {
                item: Item::new(Kind::Image, String::new()),
                data: Payload {
                    png: vec![2, 4, 8],
                    ..Default::default()
                },
                ..Default::default()
            })
            .unwrap();
        let version = db.get(&id).unwrap().payload.clone();
        db.change(Action {
            op: "remove".into(),
            ids: vec![id.clone()],
            ..Default::default()
        })
        .unwrap();
        db.undo().unwrap();
        assert_eq!(db.store.part(&version, "png").unwrap(), vec![2, 4, 8]);
        db.change(Action {
            op: "erase".into(),
            ..Default::default()
        })
        .unwrap();
        assert!(db.store.part(&version, "png").unwrap().is_empty());
    }
}
