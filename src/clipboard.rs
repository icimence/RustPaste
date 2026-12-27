//! Read and publish a whole Windows clipboard transaction at a time. Slow work
//! (image decoding, app icon extraction, persistence) happens after CloseClipboard.
use crate::{
    media,
    model::{Capture, Item, Kind, Payload, Prefs, Source, MAX_FORMAT, MAX_TEXT},
    source::Program,
};
use anyhow::{anyhow, ensure, Result};
use std::{ptr, slice, thread, time::Duration};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HGLOBAL, HWND},
    System::{
        DataExchange::*,
        Memory::*,
        Ole::{CF_DIB, CF_DIBV5, CF_HDROP, CF_UNICODETEXT},
    },
    UI::{Shell::DragQueryFileW, WindowsAndMessaging::GetForegroundWindow},
};

const TEXT: u32 = CF_UNICODETEXT as u32;
const DROP: u32 = CF_HDROP as u32;
const HTML: &str = "HTML Format";
const RTF: &str = "Rich Text Format";
const PNG: &str = "PNG";
const EXCLUDE: &str = "ExcludeClipboardContentFromMonitorProcessing";
const HISTORY: &str = "CanIncludeInClipboardHistory";

pub fn sequence() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}
fn format(name: &str) -> u32 {
    let s: Vec<_> = name.encode_utf16().chain([0]).collect();
    unsafe { RegisterClipboardFormatW(s.as_ptr()) }
}
fn available(id: u32) -> bool {
    id != 0 && unsafe { IsClipboardFormatAvailable(id) != 0 }
}
struct Open;
impl Open {
    fn acquire(owner: HWND) -> Option<Self> {
        for delay in [0, 3, 8, 15, 32, 48] {
            if delay > 0 {
                thread::sleep(Duration::from_millis(delay));
            }
            if unsafe { OpenClipboard(owner) } != 0 {
                return Some(Self);
            }
        }
        None
    }
    fn bytes(&self, fmt: u32, limit: usize) -> Option<Vec<u8>> {
        if !available(fmt) {
            return None;
        }
        // The clipboard owns this memory. Copy the data while we hold the lock.
        unsafe {
            let mem = GetClipboardData(fmt);
            if mem.is_null() {
                return None;
            }
            let len = GlobalSize(mem);
            if len == 0 || len > limit {
                return None;
            }
            let p = GlobalLock(mem).cast::<u8>();
            if p.is_null() {
                return None;
            }
            let bytes = slice::from_raw_parts(p, len).to_vec();
            GlobalUnlock(mem);
            Some(bytes)
        }
    }
    fn excluded(&self, prefs: &Prefs) -> bool {
        let transient = format("Clipboard Viewer Ignore");
        if prefs.transient && (transient == 0 || available(transient)) {
            return true;
        }
        if !prefs.confidential {
            return false;
        }
        let exclude = format(EXCLUDE);
        let history = format(HISTORY);
        exclude == 0
            || available(exclude)
            || history == 0
            || (available(history)
                && !matches!(self.bytes(history, 64).as_deref(), Some([1, 0, 0, 0, ..])))
    }
    fn paths(&self) -> Option<Vec<String>> {
        unsafe {
            let h = GetClipboardData(DROP);
            if h.is_null() {
                return None;
            }
            let n = DragQueryFileW(h, u32::MAX, ptr::null_mut(), 0);
            if !(1..=4096).contains(&n) {
                return None;
            }
            let mut files = Vec::with_capacity(n as usize);
            let mut size = 0;
            for i in 0..n {
                let len = DragQueryFileW(h, i, ptr::null_mut(), 0);
                if !(1..=32768).contains(&len) {
                    return None;
                }
                let mut wide = vec![0; len as usize + 1];
                if DragQueryFileW(h, i, wide.as_mut_ptr(), len + 1) != len {
                    return None;
                }
                let path = String::from_utf16(&wide[..len as usize]).ok()?;
                size += path.len() + 2;
                if size > MAX_TEXT || path.contains(['\n', '\r', '\0']) {
                    return None;
                }
                files.push(path);
            }
            Some(files)
        }
    }
}
impl Drop for Open {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
        }
    }
}

fn decode(bytes: &[u8]) -> Option<String> {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let unit = u16::from_le_bytes([pair[0], pair[1]]);
        if unit == 0 {
            return String::from_utf16(&units).ok();
        }
        units.push(unit);
    }
    None
}
fn trim_null(data: &mut Vec<u8>) {
    if let Some(end) = data.iter().position(|c| *c == 0) {
        data.truncate(end);
    }
}
fn fragment(data: &[u8]) -> Option<String> {
    let body = std::str::from_utf8(data).ok()?;
    let offset = |key: &str| -> Option<usize> {
        body.lines()
            .take(12)
            .find_map(|l| l.strip_prefix(key))?
            .trim()
            .parse()
            .ok()
    };
    let value = if let (Some(start), Some(end)) = (offset("StartFragment:"), offset("EndFragment:"))
    {
        body.get(start..end)?
    } else {
        body.split_once("<!--StartFragment-->")?
            .1
            .split_once("<!--EndFragment-->")?
            .0
    };
    (value.len() <= MAX_TEXT).then(|| value.to_owned())
}
pub fn html_format(html: &str) -> Vec<u8> {
    // Offsets in CF_HTML are byte indices (not UTF-16 code units).
    const PRE: &str = "<html><body><!--StartFragment-->";
    const END: &str = "<!--EndFragment--></body></html>";
    let header = |a: usize, b: usize, c: usize, d: usize| {
        format!(
        "Version:1.0\r\nStartHTML:{a:010}\r\nEndHTML:{b:010}\r\nStartFragment:{c:010}\r\nEndFragment:{d:010}\r\n")
    };
    let a = header(0, 0, 0, 0).len();
    let c = a + PRE.len();
    let d = c + html.len();
    format!("{}{PRE}{html}{END}", header(a, d + END.len(), c, d)).into_bytes()
}
fn drop_files(paths: &[String]) -> Result<Vec<u8>> {
    ensure!(!paths.is_empty() && paths.len() <= 4096, "文件数量不支持");
    // DROPFILES is twenty bytes. fWide marks a double-NUL-terminated UTF-16 list.
    let mut bytes = vec![0; 20];
    bytes[0] = 20;
    bytes[16] = 1;
    for path in paths {
        ensure!(
            !path.is_empty() && !path.contains(['\0', '\n', '\r']),
            "文件路径无效"
        );
        bytes.extend(path.encode_utf16().chain([0]).flat_map(u16::to_le_bytes));
    }
    bytes.extend([0, 0]);
    Ok(bytes)
}
enum Raw {
    Files(Vec<String>),
    Bitmap {
        bytes: Vec<u8>,
        dib: bool,
    },
    Text {
        text: String,
        html: Vec<u8>,
        rtf: Vec<u8>,
    },
}
pub struct Incoming {
    pub sequence: u32,
    pub program: Program,
    value: Raw,
}
impl Incoming {
    pub fn decode(self, source: Option<Source>) -> Result<Capture> {
        let mut data = Payload::default();
        let mut item = match self.value {
            Raw::Files(paths) => {
                let mut item = Item::new(Kind::File, paths.join("\r\n"));
                item.local_file = true;
                let _ = media::file_preview(&mut item, &mut data);
                item
            }
            Raw::Bitmap { bytes, dib } => {
                let img = media::decode(&bytes, dib)?;
                let (item, files) = media::picture(&img)?;
                data = files;
                item
            }
            Raw::Text {
                text,
                mut html,
                mut rtf,
            } => {
                let mut item = Item::new(Kind::from_text(&text), text);
                trim_null(&mut html);
                trim_null(&mut rtf);
                if let Some(body) = fragment(&html) {
                    item.html = body;
                    data.html = html;
                }
                if rtf.starts_with(b"{\\rtf") {
                    data.rtf = rtf;
                }
                item
            }
        };
        let source = source.unwrap_or_else(|| self.program.source());
        item.app = if self.program.key.is_empty() {
            "windows".into()
        } else {
            self.program.key
        };
        Ok(Capture { item, data, source })
    }
}
pub fn read_update(panel: isize, previous: u32, prefs: &Prefs) -> Option<Incoming> {
    if sequence() == previous {
        return None;
    }
    let open = Open::acquire(ptr::null_mut())?;
    let owner = unsafe { GetClipboardOwner() } as isize;
    if sequence() == previous || owner == panel || open.excluded(prefs) {
        return None;
    }
    let foreground = Program::of_window(unsafe { GetForegroundWindow() } as isize);
    let producer = Program::of_window(owner);
    if prefs.ignores(&foreground.key) || prefs.ignores(&producer.key) {
        return None;
    }
    let program = if producer.key.is_empty() || producer.key == "applicationframehost.exe" {
        foreground
    } else {
        producer
    };
    let value = if available(DROP) {
        Raw::Files(open.paths()?)
    } else {
        let text = open
            .bytes(TEXT, MAX_TEXT * 2 + 16)
            .and_then(|v| decode(&v))
            .filter(|t| !t.trim().is_empty() && t.len() <= MAX_TEXT);
        if let Some(text) = text {
            Raw::Text {
                text,
                html: open.bytes(format(HTML), MAX_TEXT).unwrap_or_default(),
                rtf: open.bytes(format(RTF), MAX_TEXT).unwrap_or_default(),
            }
        } else if let Some(bytes) = open.bytes(format(PNG), MAX_FORMAT) {
            Raw::Bitmap { bytes, dib: false }
        } else {
            let bytes = open
                .bytes(CF_DIBV5 as u32, MAX_FORMAT)
                .or_else(|| open.bytes(CF_DIB as u32, MAX_FORMAT))?;
            Raw::Bitmap { bytes, dib: true }
        }
    };
    Some(Incoming {
        sequence: sequence(),
        program,
        value,
    })
}

// All memory blocks are prepared before EmptyClipboard. Unpublished blocks
// remain owned by the guard and cannot leak if a later format fails.
struct Block(HGLOBAL);
impl Block {
    fn create(data: &[u8]) -> Result<Self> {
        ensure!(
            !data.is_empty() && data.len() <= MAX_FORMAT,
            "剪贴板数据大小超限"
        );
        unsafe {
            let block = Self(GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, data.len()));
            ensure!(!block.0.is_null(), "剪贴板内存不足");
            let p = GlobalLock(block.0).cast::<u8>();
            ensure!(!p.is_null(), "无法写入剪贴板内存");
            ptr::copy_nonoverlapping(data.as_ptr(), p, data.len());
            GlobalUnlock(block.0);
            Ok(block)
        }
    }
}
impl Drop for Block {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                GlobalFree(self.0);
            }
        }
    }
}
#[derive(Default)]
pub struct Output {
    formats: Vec<(u32, Vec<u8>)>,
}
impl Output {
    pub fn text(text: &str) -> Result<Self> {
        ensure!(
            !text.is_empty() && !text.contains('\0') && text.len() < MAX_FORMAT / 2,
            "没有可粘贴的文本，或内容过长"
        );
        Ok(Self {
            formats: vec![(
                TEXT,
                text.encode_utf16()
                    .chain([0])
                    .flat_map(u16::to_le_bytes)
                    .collect(),
            )],
        })
    }
    pub fn rich(text: &str, html: Vec<u8>, rtf: Vec<u8>) -> Result<Self> {
        let mut out = Self::text(text)?;
        for (name, mut bytes) in [(HTML, html), (RTF, rtf)] {
            if !bytes.is_empty() {
                bytes.push(0);
                out.formats.insert(0, (format(name), bytes));
            }
        }
        Ok(out)
    }
    pub fn image(png: Vec<u8>) -> Result<Self> {
        let dib = media::to_dib(&media::decode(&png, false)?)?;
        Ok(Self {
            formats: vec![(format(PNG), png), (CF_DIB as u32, dib)],
        })
    }
    pub fn files(paths: &[String]) -> Result<Self> {
        Ok(Self {
            formats: vec![(DROP, drop_files(paths)?)],
        })
    }
    pub fn private(&mut self) {
        // Publish privacy markers before the content, even if the OS rejects
        // a later clipboard format.
        self.formats.insert(0, (format(HISTORY), vec![0; 4]));
        self.formats.insert(0, (format(EXCLUDE), vec![1, 0, 0, 0]));
    }
    pub fn write(self, panel: isize) -> Result<u32> {
        self.write_when(panel, || true)?
            .ok_or_else(|| anyhow!("剪贴板已变化"))
    }
    fn write_when(self, panel: isize, allowed: impl FnOnce() -> bool) -> Result<Option<u32>> {
        ensure!(panel != 0 && !self.formats.is_empty(), "没有可粘贴的内容");
        let mut blocks = Vec::with_capacity(self.formats.len());
        for (id, data) in self.formats {
            ensure!(id != 0, "无法注册剪贴板格式");
            blocks.push((id, Block::create(&data)?));
        }
        let open = Open::acquire(panel as HWND).ok_or_else(|| anyhow!("剪贴板正忙，请重试"))?;
        if !allowed() {
            return Ok(None);
        }
        unsafe {
            ensure!(EmptyClipboard() != 0, "无法更新剪贴板");
            for (id, mut block) in blocks {
                ensure!(
                    !SetClipboardData(id, block.0).is_null(),
                    "系统未能写入所有剪贴板格式"
                );
                block.0 = ptr::null_mut();
            }
        }
        // Windows can synthesize new formats on CloseClipboard and increment
        // the sequence again. Snapshot only after release, and fail closed if
        // another writer won the race before we sampled the new sequence.
        drop(open);
        let committed = sequence();
        if unsafe { GetClipboardOwner() } as isize != panel || sequence() != committed {
            return Ok(None);
        }
        Ok(Some(committed))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allocated_format_blocks_roundtrip_without_the_system_clipboard() -> Result<()> {
        let html = "<b>工作</b> 🦀";
        let text = "工作 🦀";
        let mut payload = Output::rich(text, html_format(html), br"{\rtf1\ansi Test}".to_vec())?;
        payload.private();
        assert_eq!(payload.formats[0].0, format(EXCLUDE));
        assert_eq!(payload.formats[1].0, format(HISTORY));
        for (id, data) in payload.formats {
            let chunk = Block::create(&data)?;
            unsafe {
                let ptr = GlobalLock(chunk.0).cast::<u8>();
                assert!(!ptr.is_null());
                let slice = slice::from_raw_parts(ptr, data.len());
                assert_eq!(slice, &data);
                if id == TEXT {
                    assert_eq!(decode(slice).as_deref(), Some(text));
                }
                if id == format(HTML) {
                    assert_eq!(fragment(slice).as_deref(), Some(html));
                }
                GlobalUnlock(chunk.0);
            }
        }
        Ok(())
    }
    #[test]
    #[ignore = "desktop-only test, publishes synthetic text only when the clipboard is empty"]
    fn windows_empty_clipboard_roundtrip() -> Result<()> {
        use windows_sys::{
            core::w,
            Win32::{
                Foundation::{GetLastError, SetLastError},
                UI::WindowsAndMessaging::*,
            },
        };
        struct Destination(HWND, bool);
        impl Drop for Destination {
            fn drop(&mut self) {
                if self.0.is_null() {
                    return;
                }
                unsafe {
                    if let Some(_held) = self.1.then(|| Open::acquire(self.0)).flatten() {
                        if GetClipboardOwner() == self.0 {
                            EmptyClipboard();
                        }
                    }
                    RemoveClipboardFormatListener(self.0);
                    DestroyWindow(self.0);
                }
            }
        }
        let mut window = Destination(
            unsafe {
                CreateWindowExW(
                    0,
                    w!("STATIC"),
                    ptr::null(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null(),
                )
            },
            false,
        );
        ensure!(!window.0.is_null(), "No Win32 message window");
        ensure!(
            unsafe { AddClipboardFormatListener(window.0) } != 0,
            "No clipboard notifications"
        );
        let expected = "RustPaste · clipboard check 🦀";
        let mut payload = Output::rich(expected, html_format("<b>RustPaste</b>"), Vec::new())?;
        payload.private();
        // Never inspect or replace user data. Count and decide only while
        // holding the clipboard lock. Leave a concurrent copy intact.
        let Some(seq) = payload.write_when(window.0 as isize, || unsafe {
            SetLastError(0);
            window.1 = CountClipboardFormats() == 0 && GetLastError() == 0;
            window.1
        })?
        else {
            println!("SKIPPED: the clipboard was not empty. No contents read or written.");
            return Ok(());
        };
        let mut msg = MSG::default();
        for _ in 0..24 {
            if unsafe {
                PeekMessageW(
                    &mut msg,
                    window.0,
                    WM_CLIPBOARDUPDATE,
                    WM_CLIPBOARDUPDATE,
                    PM_REMOVE,
                )
            } != 0
            {
                break;
            }
            thread::sleep(Duration::from_millis(4));
        }
        ensure!(msg.message == WM_CLIPBOARDUPDATE, "No change notification");
        let guard = Open::acquire(ptr::null_mut()).ok_or_else(|| anyhow!("Busy"))?;
        ensure!(
            unsafe { GetClipboardOwner() } == window.0,
            "Clipboard changed, aborting"
        );
        ensure!(
            sequence() == seq,
            "Unexpected sequence number after closing the clipboard"
        );
        ensure!(guard.excluded(&Prefs::default()), "Missing privacy marker");
        let result = guard.bytes(TEXT, 4096).and_then(|v| decode(&v));
        ensure!(
            result.as_deref() == Some(expected),
            "Synthetic text did not round trip"
        );
        println!("PASS: Windows notification, sequence, exclusion and Unicode transfer");
        Ok(())
    }
    #[test]
    fn unicode_and_malformed_buffers() {
        let bytes: Vec<_> = "中🦀\r\n\0extra"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(decode(&bytes).as_deref(), Some("中🦀\r\n"));
        assert!(decode(&[65, 0]).is_none());
        assert!(decode(&[0, 216, 0, 0]).is_none());
    }
    #[test]
    fn html_offsets_count_utf8_bytes() {
        let body = "<b>你好 🦀</b> &amp; <i>café</i>";
        let data = html_format(body);
        assert_eq!(fragment(&data).as_deref(), Some(body));
        assert!(fragment(b"StartFragment:1\r\nEndFragment:999999999").is_none());
    }
    #[test]
    fn file_drop_has_exact_header_and_two_terminal_nulls() {
        let files = ["C:\\文档\\样本.txt".into(), "D:\\A B\\x.jpg".into()];
        let encoded = drop_files(&files).unwrap();
        assert_eq!(encoded[0], 20);
        assert_eq!(encoded[16], 1);
        let raw: Vec<u16> = encoded[20..]
            .chunks_exact(2)
            .map(|p| u16::from_le_bytes([p[0], p[1]]))
            .collect();
        assert_eq!(String::from_utf16(&raw).unwrap(), files.join("\0") + "\0\0");
    }
}
