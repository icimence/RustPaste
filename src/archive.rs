//! Portable RustPaste backups. Files are written to a
//! sibling temporary path, flushed and replaced as one unit. Each attachment
//! has its own authentication tag and is bound to this snapshot and version.
use crate::{
    history::Library,
    model::{new_id, Board, Item, Payload, Source, MAX_FORMAT},
    storage::{random, Key},
};
use anyhow::{anyhow, ensure, Context, Result};
use ring::pbkdf2;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs::File,
    io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    num::NonZeroU32,
    path::Path,
    sync::Arc,
};
use tempfile::NamedTempFile;
use zeroize::Zeroizing;

const MAGIC: &[u8; 8] = b"RPASTE02";
const MAX_INDEX: usize = 128 * 1024 * 1024;
const MAX_IMPORT: u64 = 512 * 1024 * 1024;

pub struct Secret {
    pub salt: [u8; 16],
    pub key: Key,
}
impl Secret {
    pub fn derive(password: &str, salt: [u8; 16]) -> Result<Self> {
        ensure!(
            (10..=1024).contains(&password.chars().count()),
            "请使用至少 10 个字符的独立密码"
        );
        let mut raw = Zeroizing::new([0; 32]);
        pbkdf2::derive(
            pbkdf2::PBKDF2_HMAC_SHA256,
            NonZeroU32::new(600_000).unwrap(),
            &salt,
            password.as_bytes(),
            &mut raw[..],
        );
        Ok(Self {
            salt,
            key: Key::new(&raw[..])?,
        })
    }
    pub fn fresh(password: &str) -> Result<Self> {
        Self::derive(password, random()?)
    }
}
#[derive(Clone, Serialize, Deserialize, Default)]
pub struct Index {
    pub boards: Vec<Board>,
    pub apps: BTreeMap<String, Source>,
    pub entries: BTreeMap<String, Arc<Item>>,
    // Kept empty for compatibility with older .rpbackup readers.
    #[serde(default)]
    removed: BTreeMap<String, i64>,
}
impl Index {
    pub fn collect(db: &Library) -> Self {
        let mut snapshot = Self::default();
        snapshot.boards.extend(
            db.config
                .boards
                .iter()
                .filter(|board| !board.locked)
                .cloned(),
        );
        for (id, item) in &db.items {
            if db.config.locked(&item.board) {
                continue;
            }
            let mut value = item.clone();
            // Exports carry file references only. Never grant a receiving PC
            // automatic permission to read whatever happens to be at this path.
            if item.kind == crate::model::Kind::File {
                let v = Arc::make_mut(&mut value);
                v.local_file = false;
                v.payload.clear();
                v.has_image = false;
                v.width = 0;
                v.height = 0;
            }
            if let Some(source) = db.config.apps.get(&item.app) {
                snapshot
                    .apps
                    .entry(item.app.clone())
                    .or_insert_with(|| source.clone());
            }
            snapshot.entries.insert(id.clone(), value);
        }
        snapshot
    }
    fn versions(&self) -> BTreeSet<String> {
        self.entries
            .values()
            .filter(|it| !it.payload.is_empty())
            .map(|it| it.payload.clone())
            .collect()
    }
    fn validate(&self) -> Result<()> {
        ensure!(
            self.boards.len() <= 4096 && self.entries.len() <= 500_000,
            "数据规模不受支持"
        );
        let mut seen = BTreeSet::new();
        for board in &self.boards {
            ensure!(
                valid_id(&board.id) && seen.insert(board.id.clone()) && !board.locked,
                "收藏板数据无效"
            );
            board.validate()?;
        }
        for (id, item) in &self.entries {
            ensure!(
                valid_id(id)
                    && *id == item.id
                    && (item.payload.is_empty() || valid_id(&item.payload)),
                "记录标识无效"
            );
            ensure!(
                (item.history || !item.board.is_empty())
                    && (item.board.is_empty() || seen.contains(&item.board)),
                "无法匹配收藏板"
            );
            ensure!(
                item.device.len() <= 512
                    && item.app.len() <= 512
                    && item.html.len() <= 4 * 1024 * 1024
                    && item.ocr.len() <= 4 * 1024 * 1024,
                "记录字段过长"
            );
            item.validate()?;
        }
        for src in self.apps.values() {
            ensure!(
                src.icon.len() <= 256 * 1024
                    && src.label.len() <= 512
                    && src.color.starts_with('#')
                    && src.color.len() == 7
                    && src.color[1..].bytes().all(|b| b.is_ascii_hexdigit()),
                "应用信息无效"
            );
        }
        ensure!(self.removed.keys().all(|k| valid_id(k)), "移除记录无效");
        Ok(())
    }
}
pub fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}
fn write_blob(w: &mut impl Write, data: &[u8]) -> Result<()> {
    let len: u32 = data.len().try_into()?;
    w.write_all(&len.to_le_bytes())?;
    w.write_all(data)?;
    Ok(())
}
fn length(reader: &mut impl Read, maximum: usize) -> Result<usize> {
    let mut len = [0; 4];
    reader.read_exact(&mut len)?;
    let value = u32::from_le_bytes(len) as usize;
    ensure!((28..=maximum + 28).contains(&value), "数据长度无效");
    Ok(value)
}
fn read_blob(reader: &mut impl Read, maximum: usize) -> Result<Vec<u8>> {
    let n = length(reader, maximum)?;
    let mut data = vec![0; n];
    reader.read_exact(&mut data)?;
    Ok(data)
}
fn header(reader: &mut impl Read) -> Result<[u8; 16]> {
    let mut tag = [0; 8];
    reader.read_exact(&mut tag)?;
    ensure!(&tag == MAGIC, "不是受支持的 RustPaste 文件");
    let mut salt = [0; 16];
    reader.read_exact(&mut salt)?;
    Ok(salt)
}
fn atomic(
    path: &Path,
    secret: &Secret,
    write: impl FnOnce(&mut BufWriter<&mut File>) -> Result<()>,
) -> Result<()> {
    let parent = path.parent().ok_or_else(|| anyhow!("请选择有效目录"))?;
    let mut file = NamedTempFile::new_in(parent)?;
    {
        let mut output = BufWriter::new(file.as_file_mut());
        output.write_all(MAGIC)?;
        output.write_all(&secret.salt)?;
        write(&mut output)?;
        output.flush()?;
    }
    file.as_file().sync_all()?;
    file.persist(path)
        .context("文件被其他程序占用，暂时无法写入")?;
    Ok(())
}
pub fn from_password(path: &Path, password: &str) -> Result<Secret> {
    let mut input = File::open(path)?;
    Secret::derive(password, header(&mut input)?)
}
#[derive(Serialize)]
struct Manifest<'a> {
    version: String,
    index: &'a Index,
}
#[derive(Deserialize)]
struct OwnedManifest {
    version: String,
    index: Index,
}

pub fn write_archive(
    path: &Path,
    secret: &Secret,
    label: &str,
    index: &Index,
    mut get: impl FnMut(&str) -> Result<Payload>,
) -> Result<()> {
    index.validate()?;
    atomic(path, secret, |w| {
        let version = new_id();
        let bytes = serde_json::to_vec(&Manifest {
            version: version.clone(),
            index,
        })?;
        ensure!(bytes.len() <= MAX_INDEX, "索引超过文件格式上限");
        write_blob(w, &secret.key.seal(label, &bytes)?)?;
        for id in index.versions() {
            let data = get(&id)?;
            ensure!(!data.empty(), "附件已更改，请重试");
            for (name, part) in data.parts() {
                write_blob(
                    w,
                    &secret.key.seal(&format!("{version}/{id}/{name}"), part)?,
                )?;
            }
        }
        Ok(())
    })
}

pub struct Archive {
    pub index: Index,
    version: String,
    reader: BufReader<File>,
    offsets: HashMap<String, u64>,
    remaining: u64,
}
impl Archive {
    pub fn read(path: &Path, secret: &Secret, label: &str) -> Result<Self> {
        let file = File::open(path)?;
        let file_size = file.metadata()?.len();
        let mut reader = BufReader::new(file);
        ensure!(
            header(&mut reader)? == secret.salt,
            "备份文件使用了其他密钥"
        );
        let raw = secret.key.open(label, read_blob(&mut reader, MAX_INDEX)?)?;
        let OwnedManifest { version, index } = serde_json::from_slice(&raw)?;
        ensure!(valid_id(&version), "快照标识无效");
        index.validate()?;
        let mut offsets = HashMap::new();
        for id in index.versions() {
            offsets.insert(id, reader.stream_position()?);
            for _ in 0..4 {
                let bytes = length(&mut reader, MAX_FORMAT)?;
                reader.seek_relative(bytes as i64)?;
            }
        }
        ensure!(
            reader.stream_position()? == file_size,
            "备份文件不完整或已损坏"
        );
        Ok(Self {
            index,
            version,
            reader,
            offsets,
            remaining: MAX_IMPORT,
        })
    }
    pub fn payload(&mut self, secret: &Secret, id: &str) -> Result<Payload> {
        if id.is_empty() {
            return Ok(Payload::default());
        }
        let offset = self.offsets.get(id).ok_or_else(|| anyhow!("附件缺失"))?;
        self.reader.seek(SeekFrom::Start(*offset))?;
        let mut read = |name: &str| -> Result<Vec<u8>> {
            let data = read_blob(&mut self.reader, MAX_FORMAT)?;
            self.remaining = self
                .remaining
                .checked_sub(data.len() as u64)
                .context("单次导入的附件超过 512 MiB")?;
            secret
                .key
                .open(&format!("{}/{id}/{name}", self.version), data)
        };
        Ok(Payload {
            png: read("png")?,
            thumb: read("thumb")?,
            html: read("html")?,
            rtf: read("rtf")?,
        })
    }
}
