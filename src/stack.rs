//! A transient ordered queue, separate from clipboard history and pinboards.
//! Queue row IDs are distinct from item IDs because the same clip may recur.
use crate::{
    history::Library,
    model::{new_id, Item},
};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

#[derive(Clone, Serialize)]
pub struct Row {
    pub key: String,
    pub id: String,
}
impl Row {
    fn new(id: String) -> Self {
        Self { key: new_id(), id }
    }
}
#[derive(Default, Clone)]
struct Queue {
    rows: Vec<Row>,
    reverse: bool,
}
#[derive(Default)]
pub struct Stack {
    active: bool,
    queue: Queue,
    plain: bool,
    history: VecDeque<Queue>,
    pub hotkey: bool,
}
#[derive(Serialize)]
pub struct StackView {
    pub active: bool,
    pub items: Vec<StackItem>,
    pub reverse: bool,
    pub plain: bool,
    pub undo: bool,
    pub hotkey: bool,
}
#[derive(Serialize)]
pub struct StackItem {
    pub key: String,
    #[serde(flatten)]
    pub item: Item,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct StackAction {
    pub op: String,
    pub key: String,
    pub ids: Vec<String>,
    pub before: String,
    pub text: String,
}
impl Stack {
    pub fn view(&self, db: &Library) -> StackView {
        let items = self
            .queue
            .rows
            .iter()
            .filter_map(|r| {
                let item = db.get(&r.id).ok()?;
                (!db.config.locked(&item.board)).then(|| StackItem {
                    key: r.key.clone(),
                    item: item.card(false),
                })
            })
            .collect();
        StackView {
            active: self.active,
            items,
            plain: self.plain,
            reverse: self.queue.reverse,
            undo: !self.history.is_empty(),
            hotkey: self.hotkey,
        }
    }
    pub fn active(&self) -> bool {
        self.active
    }
    pub fn is_empty(&self) -> bool {
        self.queue.rows.is_empty()
    }
    pub fn len(&self) -> usize {
        self.queue.rows.len()
    }
    pub fn plain(&self) -> bool {
        self.plain
    }
    fn checkpoint(&mut self) {
        if self.history.len() >= 20 {
            self.history.pop_front();
        }
        self.history.push_back(self.queue.clone());
    }
    pub fn add(&mut self, ids: Vec<String>) {
        if !self.active {
            *self = Self::default();
            self.active = true;
        }
        if ids.is_empty() {
            return;
        }
        if !self.is_empty() {
            self.checkpoint();
        }
        let new = ids.into_iter().map(Row::new);
        if self.queue.reverse {
            self.queue.rows.extend(new);
        } else {
            self.queue.rows.splice(..0, new);
        }
    }
    pub fn consume(&mut self, keys: &[String]) {
        self.checkpoint();
        self.queue.rows.retain(|r| !keys.contains(&r.key));
        if self.is_empty() {
            self.active = false;
        }
    }
    pub fn transfer(&self, key: Option<&str>, all: bool) -> Result<(Vec<String>, Vec<String>)> {
        let rows: Vec<_> = self
            .queue
            .rows
            .iter()
            .filter(|row| all || key.is_none_or(|k| k == row.key))
            .take(if all { usize::MAX } else { 1 })
            .collect();
        ensure!(!rows.is_empty(), "粘贴栈为空");
        Ok(rows
            .into_iter()
            .map(|r| (r.key.clone(), r.id.clone()))
            .unzip())
    }
    pub fn edit(&mut self, action: StackAction) -> Result<()> {
        let key = action.key;
        match action.op.as_str() {
            "close" => *self = Self::default(),
            "add" => self.add(action.ids),
            "remove" => self.consume(&[key]),
            "plain" => self.plain = !self.plain,
            "reverse" => {
                self.checkpoint();
                self.queue.rows.reverse();
                self.queue.reverse = !self.queue.reverse;
            }
            "undo" => {
                if let Some(q) = self.history.pop_back() {
                    self.queue = q;
                    self.active = true;
                }
            }
            "order" => {
                // Each row has its own key, including repeated clips. A copy can
                // arrive while dragging; never replace a newer, longer queue.
                let positions: std::collections::HashMap<_, _> = action
                    .ids
                    .iter()
                    .enumerate()
                    .map(|(index, id)| (id.as_str(), index))
                    .collect();
                ensure!(
                    positions.len() == self.len()
                        && action.ids.len() == self.len()
                        && self
                            .queue
                            .rows
                            .iter()
                            .all(|r| positions.contains_key(r.key.as_str())),
                    "粘贴栈已变化，请重新拖动"
                );
                self.checkpoint();
                self.queue.rows.sort_by_key(|r| positions[r.key.as_str()]);
            }
            "move" => {
                if key == action.before {
                    return Ok(());
                }
                if let Some(idx) = self.queue.rows.iter().position(|r| r.key == key) {
                    self.checkpoint();
                    let row = self.queue.rows.remove(idx);
                    let to = self
                        .queue
                        .rows
                        .iter()
                        .position(|r| r.key == action.before)
                        .unwrap_or(self.len());
                    self.queue.rows.insert(to, row);
                }
            }
            _ => anyhow::bail!("未知粘贴栈操作"),
        }
        Ok(())
    }
    pub fn prune(&mut self, db: &Library) {
        let valid = |r: &Row| {
            db.items
                .get(&r.id)
                .is_some_and(|item| !db.config.locked(&item.board))
        };
        let was_empty = self.is_empty();
        self.queue.rows.retain(valid);
        for q in &mut self.history {
            q.rows.retain(valid);
        }
        if !was_empty && self.is_empty() {
            self.active = false;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn ids(s: &Stack) -> Vec<String> {
        s.transfer(None, true).unwrap().1
    }
    #[test]
    fn queue_order_undo_and_close() {
        let mut s = Stack::default();
        s.add(vec!["a".into(), "b".into()]);
        s.add(vec!["c".into()]);
        assert_eq!(ids(&s), vec!["c", "a", "b"]);
        s.edit(StackAction {
            op: "reverse".into(),
            ..Default::default()
        })
        .unwrap();
        s.add(vec!["d".into()]);
        assert_eq!(ids(&s), vec!["b", "a", "c", "d"]);
        let first = s.transfer(None, false).unwrap().0;
        s.consume(&first);
        assert_eq!(ids(&s), vec!["a", "c", "d"]);
        s.edit(StackAction {
            op: "undo".into(),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(ids(&s), vec!["b", "a", "c", "d"]);
        s.consume(&s.transfer(None, true).unwrap().0);
        assert!(s.is_empty() && !s.active());
    }
    #[test]
    fn duplicate_items_can_be_removed_independently() {
        let mut s = Stack::default();
        s.add(vec!["x".into(), "x".into(), "y".into()]);
        s.consume(&s.transfer(None, false).unwrap().0);
        assert_eq!(ids(&s), vec!["x", "y"]);
    }
    #[test]
    fn reorder_preserves_new_copies_and_plain_mode() -> Result<()> {
        let mut s = Stack::default();
        s.add(vec!["x".into(), "y".into()]);
        let mut keys = s.transfer(None, true)?.0;
        keys.reverse();
        s.edit(StackAction {
            op: "plain".into(),
            ..Default::default()
        })?;
        s.edit(StackAction {
            op: "order".into(),
            ids: keys.clone(),
            ..Default::default()
        })?;
        assert_eq!(ids(&s), vec!["y", "x"]);
        s.add(vec!["z".into()]);
        assert!(s
            .edit(StackAction {
                op: "order".into(),
                ids: keys,
                ..Default::default()
            })
            .is_err());
        assert_eq!(ids(&s), vec!["z", "y", "x"]);
        assert!(s.plain());
        s.edit(StackAction {
            op: "close".into(),
            ..Default::default()
        })?;
        assert!(!s.active() && s.is_empty() && !s.plain());
        Ok(())
    }
}
