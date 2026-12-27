//! Assemble clipboard and shell transfers from stable, already-authorized IDs.
use crate::{
    clipboard::{html_format, Output},
    history::Library,
    media,
    model::{Item, Kind, Payload, MAX_FORMAT},
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    path::{Path, PathBuf},
    ptr,
    sync::Mutex,
};
use tempfile::TempDir;
use windows_api::{
    core::PCWSTR,
    Win32::{
        Foundation::HWND,
        System::{
            Com::IDataObject,
            Ole::{OleInitialize, OleUninitialize, DROPEFFECT_COPY},
        },
        UI::Shell::{
            BHID_DataObject, Common::ITEMIDLIST, ILCreateFromPathW, ILFree,
            SHCreateShellItemArrayFromIDLists, SHDoDragDrop,
        },
    },
};
use windows_sys::{
    core::w,
    Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
};

#[derive(Default)]
pub struct Transfers(Mutex<Option<TempDir>>);
impl Transfers {
    pub fn clear(&self) {
        if let Ok(mut temp) = self.0.lock() {
            temp.take();
        }
    }
    fn png(&self, item: &Item, bytes: &[u8]) -> Result<String> {
        ensure!(!bytes.is_empty(), "图像已丢失");
        let mut dir = self.0.lock().unwrap();
        if dir.is_none() {
            *dir = Some(tempfile::Builder::new().prefix("RustPaste-").tempdir()?);
        }
        let path = dir
            .as_ref()
            .unwrap()
            .path()
            .join(format!("Image-{}.png", crate::model::new_id()));
        ensure!(item.kind == Kind::Image, "请选择图像");
        std::fs::write(&path, bytes)?;
        Ok(path.to_string_lossy().into_owned())
    }
}
pub struct Selection {
    pub rows: Vec<(Item, Payload)>,
    pub private: bool,
}
impl Selection {
    pub fn load(lib: &Library, ids: &[String]) -> Result<Self> {
        ensure!(!ids.is_empty(), "请先选择记录");
        let mut private = false;
        let mut rows = Vec::with_capacity(ids.len());
        let mut size = 0;
        for id in ids {
            let item = lib.get(id)?;
            private |= lib.config.locked(&item.board);
            let mut data = Payload::default();
            if !item.payload.is_empty() {
                if item.kind == Kind::Image {
                    data.png = lib.store.part(&item.payload, "png")?;
                } else {
                    data.html = lib.store.part(&item.payload, "html")?;
                    data.rtf = lib.store.part(&item.payload, "rtf")?;
                }
            }
            size += item.text.len()
                + item.html.len()
                + data.png.len()
                + data.rtf.len()
                + data.html.len();
            ensure!(size <= MAX_FORMAT * 2, "选择的内容过大，请分批粘贴");
            rows.push((item.clone(), data));
        }
        Ok(Self { rows, private })
    }
    pub fn paths(&self, temp: &Transfers) -> Result<Vec<String>> {
        let mut paths = Vec::new();
        for (item, data) in &self.rows {
            match item.kind {
                Kind::Image => {
                    ensure!(!self.private, "请将锁定的图像直接粘贴，不生成临时文件");
                    paths.push(temp.png(item, &data.png)?);
                }
                Kind::File => {
                    ensure!(item.local_file, "来自其他设备的文件只保留路径");
                    paths.extend(item.text.lines().map(str::to_owned));
                }
                _ => bail!("仅支持拖出文件和图像"),
            }
        }
        Ok(paths)
    }
    fn text(&self) -> String {
        self.rows
            .iter()
            .filter_map(|(item, _)| {
                let value = if item.kind == Kind::Image {
                    &item.ocr
                } else {
                    &item.text
                };
                (!value.is_empty()).then_some(value.as_str())
            })
            .collect::<Vec<_>>()
            .join("\r\n")
    }
    pub fn output(self, plain: bool, as_file: bool, temp: &Transfers) -> Result<Output> {
        let all = |kind| self.rows.iter().all(|(i, _)| i.kind == kind);
        let local_files = all(Kind::File) && self.rows.iter().all(|(i, _)| i.local_file);
        let mut out = if as_file || (!plain && local_files) {
            Output::files(&self.paths(temp)?)?
        } else if plain {
            Output::text(&self.text())?
        } else if self.rows.len() == 1 {
            let (item, data) = self.rows.into_iter().next().unwrap();
            if item.kind == Kind::Image {
                Output::image(data.png)?
            } else {
                let html = if data.html.is_empty() && !item.html.is_empty() {
                    html_format(&item.html)
                } else {
                    data.html
                };
                Output::rich(&item.text, html, data.rtf)?
            }
        } else if all(Kind::Image) {
            let mut images = Vec::new();
            let mut pixels = 0u64;
            for (_, data) in &self.rows {
                let image = media::decode(&data.png, false)?;
                pixels += u64::from(image.width()) * u64::from(image.height());
                ensure!(pixels <= 32_000_000, "图像数量过多，请分批粘贴");
                images.push(image);
            }
            Output::image(media::png(&media::contact_sheet(&images)?)?)?
        } else {
            let text = self.text();
            if self
                .rows
                .iter()
                .any(|(item, _)| item.kind == Kind::Image || !item.html.is_empty())
            {
                let mut html = String::new();
                for (row, data) in &self.rows {
                    html.push_str("<div>");
                    if row.kind == Kind::Image {
                        html.push_str("<img src=\"data:image/png;base64,");
                        STANDARD.encode_string(&data.png, &mut html);
                        html.push_str("\">");
                    } else if !row.html.is_empty() {
                        html.push_str(&row.html);
                    } else {
                        html.push_str(
                            &row.text
                                .replace('&', "&amp;")
                                .replace('<', "&lt;")
                                .replace('>', "&gt;")
                                .replace('\n', "<br>"),
                        );
                    }
                    html.push_str("</div>");
                }
                Output::rich(&text, html_format(&html), vec![])?
            } else {
                Output::text(&text)?
            }
        };
        if self.private {
            out.private();
        }
        Ok(out)
    }
}
pub fn open(item: &Item, parent: isize) -> Result<()> {
    let value = match item.kind {
        Kind::Link => {
            let url = url::Url::parse(item.text.trim())?;
            ensure!(
                matches!(url.scheme(), "http" | "https")
                    && url.username().is_empty()
                    && url.password().is_none(),
                "此地址不能直接打开"
            );
            url.to_string()
        }
        Kind::File => {
            ensure!(item.local_file, "来自其他设备的文件只保留路径");
            ensure!(item.count == 1, "请逐个打开文件");
            let path = Path::new(&item.text);
            ensure!(
                media::is_local(path) && path.exists(),
                "本地文件不存在或路径不受支持"
            );
            let ext = path
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase();
            ensure!(
                path.is_dir()
                    || matches!(
                        ext.as_str(),
                        "pdf"
                            | "txt"
                            | "md"
                            | "rtf"
                            | "docx"
                            | "xlsx"
                            | "pptx"
                            | "csv"
                            | "jpg"
                            | "jpeg"
                            | "png"
                            | "bmp"
                            | "gif"
                            | "webp"
                            | "zip"
                            | "mp4"
                            | "mov"
                            | "wav"
                            | "mp3"
                    ),
                "此类型请在文件资源管理器中打开"
            );
            item.text.clone()
        }
        _ => bail!("请选择文件或链接"),
    };
    let wide: Vec<_> = value.encode_utf16().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            parent as _,
            w!("open"),
            wide.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    ensure!(result as isize > 32, "无法打开所选项目");
    Ok(())
}
pub fn export(item: &Item, bytes: Vec<u8>, path: PathBuf) -> Result<()> {
    let contents = if item.kind == Kind::Image {
        bytes
    } else {
        item.text.as_bytes().to_vec()
    };
    std::fs::write(path, contents).context("无法保存文件")
}

struct Ole;
impl Drop for Ole {
    fn drop(&mut self) {
        unsafe {
            OleUninitialize();
        }
    }
}
struct List(*const ITEMIDLIST);
impl Drop for List {
    fn drop(&mut self) {
        unsafe {
            ILFree(Some(self.0));
        }
    }
}
pub fn drag(parent: isize, paths: &[String]) -> Result<bool> {
    ensure!(!paths.is_empty(), "没有可拖出的文件");
    // SHDoDragDrop runs an OLE modal loop. Call on the window's STA and never
    // while holding a lock needed by WebView2 or a clipboard event.
    unsafe {
        OleInitialize(None)?;
        let _ole = Ole;
        let mut lists = Vec::new();
        for path in paths {
            ensure!(media::is_local(Path::new(path)), "只能拖出本地文件");
            let wide: Vec<_> = path.encode_utf16().chain([0]).collect();
            let p = ILCreateFromPathW(PCWSTR(wide.as_ptr()));
            if p.is_null() {
                return Err(anyhow!("文件已被移除或无法访问"));
            }
            lists.push(List(p));
        }
        let raw: Vec<_> = lists.iter().map(|list| list.0).collect();
        let array = SHCreateShellItemArrayFromIDLists(&raw)?;
        let data: IDataObject = array.BindToHandler(None, &BHID_DataObject)?;
        let result = SHDoDragDrop(Some(HWND(parent as _)), &data, None, DROPEFFECT_COPY)?;
        Ok(result.0 != 0)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sequence_inserts_one_crlf_per_item() {
        let rows = ["first", "第二条", "third"]
            .into_iter()
            .map(|v| (Item::new(Kind::Text, v.into()), Payload::default()))
            .collect();
        let selection = Selection {
            rows,
            private: false,
        };
        assert_eq!(selection.text(), "first\r\n第二条\r\nthird");
    }
    #[test]
    fn exported_content_and_temporary_image_lifetime() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let value = "多行 🦀\r\ntext";
        let text = Item::new(Kind::Text, value.into());
        let destination = dir.path().join("text.txt");
        export(&text, vec![], destination.clone())?;
        assert_eq!(std::fs::read_to_string(destination)?, value);
        let (mut image, payload) = media::picture(&image::DynamicImage::new_rgb8(17, 9))?;
        image.ocr = "image text".into();
        let paths = Transfers::default();
        let selection = |private| Selection {
            rows: vec![(image.clone(), payload.clone())],
            private,
        };
        assert!(selection(true).paths(&paths).is_err());
        assert!(paths.0.lock().unwrap().is_none());
        let files = selection(false).paths(&paths)?;
        assert_eq!(files.len(), 1);
        assert_eq!(std::fs::read(&files[0])?, payload.png);
        assert_eq!(selection(true).text(), "image text");
        let png = dir.path().join("image.png");
        export(&image, payload.png.clone(), png.clone())?;
        paths.clear();
        assert!(!Path::new(&files[0]).exists());
        assert_eq!(std::fs::read(png)?, payload.png);
        Ok(())
    }
    #[test]
    fn file_references_from_a_backup_are_plain_text_only() -> Result<()> {
        let paths = Transfers::default();
        let item = Item::new(Kind::File, r"C:\example\report.pdf".into());
        let selection = Selection {
            rows: vec![(item.clone(), Payload::default())],
            private: false,
        };
        assert!(!item.local_file);
        assert!(selection.paths(&paths).is_err());
        assert!(open(&item, 0).is_err());
        assert_eq!(selection.text(), item.text);
        selection.output(false, false, &paths)?;
        Ok(())
    }
}
