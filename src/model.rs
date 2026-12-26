use std::collections::BTreeMap;

use anyhow::{ensure, Result};
use ring::digest::{self, SHA256};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const DAY: i64 = 86_400_000;
pub const MAX_TEXT: usize = 4 * 1024 * 1024;
pub const MAX_FORMAT: usize = 64 * 1024 * 1024;

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
pub fn new_id() -> String {
    Uuid::new_v4().simple().to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Prefs {
    pub lang: String,
    pub theme: String,
    pub keep: u32,
    pub size: u32,
    pub direct: bool,
    pub plain: bool,
    pub screen: bool,
    pub previews: bool,
    pub web_quick_look: bool,
    pub ocr: bool,
    pub confidential: bool,
    pub transient: bool,
    pub ignored: Vec<String>,
    pub shortcut: String,
    pub stack_key: String,
    pub next_board: String,
    pub prev_board: String,
    pub quick: String,
    pub plain_key: String,
    pub startup: bool,
    pub device: String,
    pub sound: bool,
    pub volume: u8,
    pub capture_sound: bool,
    pub updates: String,
}
impl Default for Prefs {
    fn default() -> Self {
        Self {
            lang: "zh".into(),
            theme: "system".into(),
            keep: 30,
            size: 0,
            direct: true,
            plain: false,
            screen: true,
            previews: false,
            web_quick_look: true,
            ocr: true,
            confidential: true,
            transient: true,
            ignored: [
                "1password.exe",
                "bitwarden.exe",
                "keepass.exe",
                "keepassxc.exe",
                "enpass.exe",
                "dashlane.exe",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            shortcut: "Ctrl+Alt+V".into(),
            stack_key: "Ctrl+Alt+C".into(),
            next_board: "Ctrl+ArrowRight".into(),
            prev_board: "Ctrl+ArrowLeft".into(),
            quick: "Ctrl".into(),
            plain_key: "Shift".into(),
            startup: false,
            device: "Windows".into(),
            sound: true,
            volume: 26,
            capture_sound: false,
            updates: "auto".into(),
        }
    }
}
impl Prefs {
    pub fn validate(&self) -> Result<()> {
        ensure!(self.volume <= 100, "音量应在 0 到 100 之间");
        ensure!(
            matches!(self.updates.as_str(), "auto" | "notify" | "manual"),
            "无效的更新偏好"
        );
        ensure!(
            matches!(self.keep, 0 | 1 | 7 | 30 | 365),
            "请选择有效的历史保留期限"
        );
        ensure!(
            self.size == 0 || (100..=520).contains(&self.size),
            "面板尺寸无效"
        );
        ensure!(
            matches!(self.lang.as_str(), "zh" | "en")
                && matches!(self.theme.as_str(), "system" | "dark" | "light"),
            "外观设置无效"
        );
        ensure!(
            !self.device.trim().is_empty() && self.device.chars().count() <= 60,
            "请输入设备名称"
        );
        ensure!(
            self.quick != self.plain_key
                && [&self.quick, &self.plain_key]
                    .iter()
                    .all(|k| matches!(k.as_str(), "Ctrl" | "Alt" | "Shift")),
            "快速粘贴和纯文本修饰键不能相同"
        );
        ensure!(
            self.ignored.len() <= 1024
                && self.ignored.iter().all(|s| !s.is_empty() && s.len() <= 512),
            "忽略列表无效"
        );
        Ok(())
    }
    pub fn ignores(&self, key: &str) -> bool {
        !key.is_empty()
            && self.ignored.iter().any(|s| {
                let name = s.trim().to_lowercase();
                name == key
                    || (name.strip_suffix(".exe").unwrap_or(&name)
                        == key.strip_suffix(".exe").unwrap_or(key))
            })
    }
}

#[derive(Clone, Serialize, Deserialize, Default, Debug)]
#[serde(default)]
pub struct Source {
    pub label: String,
    pub icon: String,
    pub color: String,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Board {
    pub id: String,
    pub title: String,
    pub color: String,
    pub locked: bool,
    pub shared: bool,
    pub modified: i64,
}
impl Board {
    pub fn new(title: &str, color: &str) -> Self {
        Self {
            id: new_id(),
            title: title.into(),
            color: color.into(),
            modified: now(),
            ..Default::default()
        }
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.title.trim().is_empty() && self.title.chars().count() <= 48,
            "收藏板名称需要 1 至 48 个字符"
        );
        ensure!(
            self.color.starts_with('#') && is_color(&self.color),
            "收藏板颜色无效"
        );
        ensure!(!self.locked || !self.shared, "共享板无法上锁");
        Ok(())
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub started: bool,
    pub paused_until: i64,
    pub prefs: Prefs,
    pub apps: BTreeMap<String, Source>,
    pub boards: Vec<Board>,
    pub device_id: String,
    pub connections: Vec<Connection>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Connection {
    pub id: String,
    pub path: String,
    pub board: String,
    pub owner: bool,
    pub writable: bool,
    pub secret: String,
    pub last_sync: i64,
    pub published: String,
    pub removed: BTreeMap<String, i64>,
}
impl Connection {
    pub fn includes(&self, b: &Board) -> bool {
        !b.locked
            && if self.board.is_empty() {
                !b.shared
            } else {
                b.id == self.board
            }
    }
    pub fn contains(&self, item: &Item, cfg: &Config) -> bool {
        if item.board.is_empty() {
            self.board.is_empty() && item.history
        } else {
            cfg.board(&item.board).is_some_and(|b| self.includes(b))
        }
    }
}
impl Config {
    pub fn active(&self) -> bool {
        self.started && self.paused_until >= 0 && self.paused_until <= now()
    }
    pub fn board(&self, id: &str) -> Option<&Board> {
        self.boards.iter().find(|b| b.id == id)
    }
    pub fn locked(&self, id: &str) -> bool {
        self.board(id).is_some_and(|b| b.locked)
    }
    pub fn initialize(&mut self) {
        self.device_id = new_id();
        self.started = true;
        self.paused_until = 0;
        if self.prefs.device == "Windows" {
            self.prefs.device = format!("Windows · {}", &self.device_id[..4]);
        }
        self.apps.insert(
            "rustpaste".into(),
            Source {
                label: "RustPaste".into(),
                icon: "rustpaste".into(),
                color: "#5856d6".into(),
            },
        );
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    Text,
    Link,
    Image,
    Color,
    File,
}
fn is_color(s: &str) -> bool {
    let hex = s.strip_prefix('#').unwrap_or(s);
    hex.len() == 6
        && hex.bytes().all(|b| b.is_ascii_hexdigit())
        && (s.starts_with('#') || hex.bytes().any(|b| b.is_ascii_alphabetic()))
}
impl Kind {
    pub fn from_text(text: &str) -> Self {
        let s = text.trim();
        if is_color(s) {
            return Self::Color;
        }
        if s.len() <= 16_384
            && !s.chars().any(char::is_whitespace)
            && url::Url::parse(s).is_ok_and(|url| {
                matches!(url.scheme(), "http" | "https") && url.host_str().is_some()
            })
        {
            return Self::Link;
        }
        Self::Text
    }
    fn matches(self, s: &str) -> bool {
        match self {
            Self::Text => s == "text",
            Self::Link => s == "link",
            Self::Image => s == "image",
            Self::Color => s == "color",
            Self::File => s == "file",
        }
    }
}

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub time: i64,
    pub modified: i64,
    pub app: String,
    pub device: String,
    pub board: String,
    pub history: bool,
    pub position: i64,
    pub kind: Kind,
    pub text: String,
    pub html: String,
    pub title: String,
    pub caption: String,
    pub ocr: String,
    pub count: usize,
    pub width: u32,
    pub height: u32,
    pub folder: bool,
    pub local_file: bool,
    pub has_image: bool,
    pub payload: String,
    pub digest: Vec<u8>,
    pub truncated: bool,
}
impl Item {
    pub fn new(kind: Kind, text: String) -> Self {
        let time = now();
        let count = if kind == Kind::File {
            text.lines().count()
        } else {
            text.chars().count()
        };
        let mut item = Self {
            id: new_id(),
            time,
            modified: time,
            kind,
            text,
            count,
            history: true,
            ..Self::default()
        };
        item.rehash(&[]);
        item
    }
    pub fn rehash(&mut self, image: &[u8]) {
        let bytes = if self.kind == Kind::Image {
            image
        } else {
            self.text.as_bytes()
        };
        self.digest = digest::digest(&SHA256, bytes).as_ref().to_vec();
    }
    pub fn card(&self, full: bool) -> Self {
        let mut out = self.clone();
        out.digest.clear();
        out.payload.clear();
        // Only visible cards cross IPC. Keep the exact text in Rust for paste.
        if !full {
            if let Some((end, _)) = out.text.char_indices().nth(2048) {
                out.text.truncate(end);
                out.truncated = true;
            }
            if out.html.len() > 8192 {
                out.html.clear();
            }
            if !out.ocr.is_empty() {
                out.ocr = "…".into();
            }
        }
        out
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.text.len() <= MAX_TEXT && !self.text.contains('\0') && self.html.len() <= MAX_TEXT,
            "文本内容过长或包含无效字符"
        );
        ensure!(self.title.chars().count() <= 120, "标题太长");
        ensure!(
            self.kind == Kind::Image || !self.text.trim().is_empty(),
            "内容不能为空"
        );
        if self.kind == Kind::Color {
            ensure!(is_color(self.text.trim()), "颜色格式无效");
        }
        if self.kind == Kind::Link {
            ensure!(Kind::from_text(&self.text) == Kind::Link, "链接格式无效");
        }
        Ok(())
    }
}
#[derive(Default, Clone, Debug)]
pub struct Payload {
    pub png: Vec<u8>,
    pub thumb: Vec<u8>,
    pub html: Vec<u8>,
    pub rtf: Vec<u8>,
}
impl Payload {
    pub fn parts(&self) -> [(&'static str, &[u8]); 4] {
        [
            ("png", &self.png),
            ("thumb", &self.thumb),
            ("html", &self.html),
            ("rtf", &self.rtf),
        ]
    }
    pub fn empty(&self) -> bool {
        self.parts().iter().all(|(_, v)| v.is_empty())
    }
}
#[derive(Default)]
pub struct Capture {
    pub item: Item,
    pub data: Payload,
    pub source: Source,
}

#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(default, rename_all = "camelCase")]
pub struct Tag {
    #[serde(rename = "type")]
    pub group: String,
    pub value: String,
    pub after: i64,
    pub before: i64,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub board: String,
    pub search: bool,
    pub text: String,
    pub tags: Vec<Tag>,
}
impl Query {
    pub fn matches(&self, item: &Item, config: &Config, terms: &[String]) -> bool {
        if !self.search {
            return if self.board.is_empty() {
                item.history && !config.locked(&item.board)
            } else {
                item.board == self.board
            };
        }
        if config.locked(&item.board) {
            return false;
        }
        // Within one filter type use OR, across types use AND.
        for kind in ["type", "app", "date", "device", "board"] {
            let mut group = self.tags.iter().filter(|t| t.group == kind).peekable();
            if group.peek().is_some()
                && !group.any(|t| match kind {
                    "type" => item.kind.matches(&t.value),
                    "app" => item.app == t.value,
                    "date" => item.time >= t.after && item.time < t.before,
                    "board" => item.board == t.value,
                    "device" => item.device == t.value,
                    _ => false,
                })
            {
                return false;
            }
        }
        if terms.is_empty() {
            return true;
        }
        let source = config.apps.get(&item.app).map_or("", |s| s.label.as_str());
        let board = config.board(&item.board).map_or("", |b| b.title.as_str());
        let values = [
            &*item.title,
            &item.caption,
            &item.text,
            &item.ocr,
            &item.app,
            source,
            &item.device,
            board,
        ];
        let values = values.map(str::to_lowercase);
        terms
            .iter()
            .all(|term| values.iter().any(|field| field.contains(term)))
    }
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Action {
    pub op: String,
    pub ids: Vec<String>,
    pub id: String,
    pub board: String,
    pub title: String,
    pub color: String,
    pub before: String,
    pub text: String,
    pub html: String,
    pub keep: bool,
}
#[derive(Default, Serialize)]
pub struct ChangeResult {
    pub focus: String,
    pub board: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn color_recognition_keeps_verification_numbers_as_text() {
        for value in ["#ABCDEF", "#123456", "01a2e3", " 12345F "] {
            assert_eq!(Kind::from_text(value), Kind::Color);
        }
        for value in [
            "#fff",
            "235442",
            "1a2b3g",
            "RGB(0,0,0)",
            "color #abcdff",
            "file:///a",
        ] {
            assert_eq!(Kind::from_text(value), Kind::Text);
        }
        assert_eq!(Kind::from_text("https://example.org/hello"), Kind::Link);
    }
    #[test]
    fn preview_never_splits_a_character() {
        let full = "红🦀".repeat(1300);
        let item = Item::new(Kind::Text, full.clone());
        let card = item.card(false);
        assert!(card.truncated);
        assert_eq!(card.text.chars().count(), 2048);
        assert_eq!(card.count, 2600);
        assert_eq!(item.card(true).text, full);
    }
}
