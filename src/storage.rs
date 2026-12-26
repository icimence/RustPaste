//! User data is encrypted before it reaches SQLite. A random key is wrapped by
//! Windows DPAPI for this account. Large formats have separate rows, so a
//! history search never has to decode a full-size image or rich-text stream.
use anyhow::{anyhow, ensure, Context, Result};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    ptr,
    sync::Arc,
};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
use zeroize::Zeroizing;

use crate::model::{Config, Item, Payload, MAX_FORMAT};

pub struct Key(aead::LessSafeKey);
impl Key {
    pub fn new(raw: &[u8]) -> Result<Self> {
        let key = aead::UnboundKey::new(&aead::AES_256_GCM, raw)
            .map_err(|_| anyhow!("无效的存储密钥"))?;
        Ok(Self(aead::LessSafeKey::new(key)))
    }
    pub fn seal(&self, label: &str, bytes: &[u8]) -> Result<Vec<u8>> {
        let nonce = random::<12>()?;
        let mut data = Vec::with_capacity(bytes.len() + 28);
        data.extend_from_slice(&nonce);
        data.extend_from_slice(bytes);
        let tag = self
            .0
            .seal_in_place_separate_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(label.as_bytes()),
                &mut data[12..],
            )
            .map_err(|_| anyhow!("无法保护数据"))?;
        data.extend_from_slice(tag.as_ref());
        Ok(data)
    }
    pub fn open(&self, label: &str, mut data: Vec<u8>) -> Result<Vec<u8>> {
        ensure!(data.len() >= 28, "记录不完整");
        let nonce = aead::Nonce::try_assume_unique_for_key(&data[..12])
            .map_err(|_| anyhow!("记录格式错误"))?;
        let len = self
            .0
            .open_within(nonce, aead::Aad::from(label.as_bytes()), &mut data, 12..)
            .map_err(|_| anyhow!("数据校验失败，请检查备份或密码"))?
            .len();
        data.truncate(len);
        Ok(data)
    }
}
pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| anyhow!("系统随机源不可用"))?;
    Ok(bytes)
}

fn dpapi(bytes: &[u8], protect: bool) -> Result<Zeroizing<Vec<u8>>> {
    let mut output = CRYPT_INTEGER_BLOB::default();
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    // DPAPI only borrows the input. Its independent LocalAlloc output is ours
    // after success and always freed here.
    unsafe {
        let ok = if protect {
            CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error())
                .context("当前 Windows 账户无法打开本地密钥");
        }
        ensure!(!output.pbData.is_null(), "系统未返回有效密钥");
        let value = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let copy = Zeroizing::new(value.to_vec());
        use zeroize::Zeroize;
        value.zeroize();
        LocalFree(output.pbData.cast());
        Ok(copy)
    }
}
pub type Rows = HashMap<String, Arc<Item>>;
pub type Edits = HashMap<String, Option<Arc<Item>>>;
pub struct Storage {
    db: Connection,
    key: Key,
}
impl Storage {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let db = Connection::open(path)?;
        Self::initialize(db, None)
    }
    #[cfg(test)]
    pub fn memory() -> Result<Self> {
        Self::initialize(Connection::open_in_memory()?, Some(random()?))
    }
    fn initialize(mut db: Connection, test_key: Option<[u8; 32]>) -> Result<Self> {
        db.busy_timeout(std::time::Duration::from_secs(3))?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF;
            PRAGMA temp_store=MEMORY; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
        )?;
        let tx = db.transaction()?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, data BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, data BLOB NOT NULL, payload TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS payload_refs ON entries(payload);
            CREATE TABLE IF NOT EXISTS formats (payload TEXT NOT NULL, name TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(payload,name));")?;
        let raw: Option<Vec<u8>> = tx
            .query_row("SELECT data FROM settings WHERE id='key'", [], |row| {
                row.get(0)
            })
            .optional()?;
        let key = if let Some(bytes) = test_key {
            Key::new(&bytes)?
        } else if let Some(wrapped) = raw {
            Key::new(&dpapi(&wrapped, false)?)?
        } else {
            let count: usize =
                tx.query_row("SELECT COUNT(*) FROM entries", [], |row| row.get(0))?;
            ensure!(count == 0, "数据库缺少密钥，未覆盖已有数据");
            let key = Zeroizing::new(random::<32>()?);
            let wrapped = dpapi(&key[..], true)?;
            tx.execute("INSERT INTO settings VALUES ('key',?1)", [&*wrapped])?;
            Key::new(&key[..])?
        };
        tx.execute("DELETE FROM formats WHERE NOT EXISTS (SELECT 1 FROM entries e WHERE e.payload=formats.payload)",[])?;
        tx.commit()?;
        Ok(Self { db, key })
    }
    pub fn load(&self) -> Result<(Config, Rows)> {
        let raw: Option<Vec<u8>> = self
            .db
            .query_row("SELECT data FROM settings WHERE id='config'", [], |row| {
                row.get(0)
            })
            .optional()?;
        let config = if let Some(data) = raw {
            serde_json::from_slice(&self.key.open("config", data)?)?
        } else {
            Config::default()
        };
        let mut query = self.db.prepare("SELECT id,data,payload FROM entries")?;
        let mut iter = query.query([])?;
        let mut result = Rows::new();
        while let Some(row) = iter.next()? {
            let id: String = row.get(0)?;
            let item: Item = serde_json::from_slice(&self.key.open(&id, row.get(1)?)?)?;
            ensure!(
                id == item.id && item.payload == row.get::<_, String>(2)?,
                "记录索引损坏"
            );
            result.insert(id, Arc::new(item));
        }
        Ok((config, result))
    }
    pub fn commit(
        &mut self,
        cfg: Option<&Config>,
        edits: &Edits,
        files: &[(String, Payload)],
    ) -> Result<()> {
        let tx = self.db.transaction()?;
        if let Some(config) = cfg {
            let data = self.key.seal("config", &serde_json::to_vec(config)?)?;
            tx.execute(
                "INSERT OR REPLACE INTO settings VALUES ('config',?1)",
                [data],
            )?;
        }
        for (id, payload) in files {
            for (name, value) in payload.parts() {
                if value.is_empty() {
                    continue;
                }
                ensure!(value.len() <= MAX_FORMAT, "图像或富文本超过大小限制");
                let data = self.key.seal(&format!("{id}/{name}"), value)?;
                tx.execute(
                    "INSERT INTO formats VALUES (?1,?2,?3)",
                    params![id, name, data],
                )?;
            }
        }
        for (id, update) in edits {
            if let Some(item) = update {
                let data = self.key.seal(id, &serde_json::to_vec(item)?)?;
                tx.execute(
                    "INSERT OR REPLACE INTO entries VALUES (?1,?2,?3)",
                    params![id, data, item.payload],
                )?;
            } else {
                tx.execute("DELETE FROM entries WHERE id=?1", [id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
    pub fn collect(&mut self, candidates: &HashSet<String>) -> Result<()> {
        if candidates.is_empty() {
            return Ok(());
        }
        let tx = self.db.transaction()?;
        for version in candidates {
            tx.execute("DELETE FROM formats WHERE payload=?1 AND NOT EXISTS (SELECT 1 FROM entries WHERE payload=?1)",[version])?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn part(&self, id: &str, kind: &str) -> Result<Vec<u8>> {
        if id.is_empty() {
            return Ok(Vec::new());
        }
        let data: Option<Vec<u8>> = self
            .db
            .query_row(
                "SELECT data FROM formats WHERE payload=?1 AND name=?2",
                params![id, kind],
                |row| row.get(0),
            )
            .optional()?;
        match data {
            None => Ok(Vec::new()),
            Some(d) => self.key.open(&format!("{id}/{kind}"), d),
        }
    }
    pub fn payload(&self, id: &str) -> Result<Payload> {
        Ok(Payload {
            png: self.part(id, "png")?,
            thumb: self.part(id, "thumb")?,
            html: self.part(id, "html")?,
            rtf: self.part(id, "rtf")?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encrypted_rows_are_bound_to_their_own_id() -> Result<()> {
        let key = Key::new(&random::<32>()?)?;
        let sealed = key.seal("first", b"sample")?;
        assert!(!sealed.windows(6).any(|v| v == b"sample"));
        assert_eq!(key.open("first", sealed.clone())?, b"sample");
        assert!(key.open("second", sealed).is_err());
        Ok(())
    }
    #[test]
    fn storage_reopens_without_persisting_plaintext() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("storage.sqlite");
        let sample = "only-the-testing-account-should-see-this";
        let mut db = Storage::open(&path)?;
        let item = Item::new(crate::model::Kind::Text, sample.into());
        let id = item.id.clone();
        db.commit(
            Some(&Config::default()),
            &[(id.clone(), Some(Arc::new(item)))].into(),
            &[],
        )?;
        drop(db);
        let bytes = std::fs::read(&path)?;
        assert!(!bytes.windows(sample.len()).any(|v| v == sample.as_bytes()));
        let db = Storage::open(&path)?;
        assert_eq!(db.load()?.1[&id].text, sample);
        Ok(())
    }
}
