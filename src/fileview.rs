//! On-demand Quick Look for file references copied by this installation.
//! The webview supplies a record ID and page number, never an arbitrary path.
use crate::{
    media,
    model::{Item, Kind, MAX_FORMAT},
    platform::Apartment,
};
use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{io::Read, path::Path};
use windows_api::{
    core::HSTRING,
    Data::Pdf::{PdfDocument, PdfPageRenderOptions},
    Storage::{
        StorageFile,
        Streams::{Buffer, DataReader, InMemoryRandomAccessStream, InputStreamOptions},
    },
};

const MAX_TEXT: usize = 192 * 1024;
#[derive(Serialize)]
pub struct View {
    pub pages: u32,
    pub text: String,
    pub image: String,
    pub truncated: bool,
}
fn text_file(path: &Path) -> Result<View> {
    let mut data = Vec::new();
    std::fs::File::open(path)?
        .take((MAX_TEXT + 1) as u64)
        .read_to_end(&mut data)?;
    let truncated = data.len() > MAX_TEXT;
    data.truncate(MAX_TEXT);
    let text = if data.starts_with(&[255, 254]) || data.starts_with(&[254, 255]) {
        let little = data[0] == 255;
        let units = data[2..]
            .chunks_exact(2)
            .map(|p| {
                if little {
                    u16::from_le_bytes([p[0], p[1]])
                } else {
                    u16::from_be_bytes([p[0], p[1]])
                }
            })
            .collect::<Vec<_>>();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(&data)
            .trim_start_matches('\u{feff}')
            .to_owned()
    };
    ensure!(!text.contains('\0'), "不支持二进制内容");
    Ok(View {
        pages: 1,
        text,
        image: String::new(),
        truncated,
    })
}
fn pdf(path: &Path, index: u32) -> Result<View> {
    let _apartment = Apartment::start()?;
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))?.get()?;
    let doc = PdfDocument::LoadFromFileAsync(&file)?.get()?;
    let pages = doc.PageCount()?;
    ensure!(index < pages, "页码无效");
    let page = doc.GetPage(index)?;
    let dim = page.Size()?;
    ensure!(dim.Width > 0.0 && dim.Height > 0.0, "无效的页面尺寸");
    let limit = 1400.0 / dim.Width.max(dim.Height);
    let options = PdfPageRenderOptions::new()?;
    options.SetDestinationWidth((dim.Width * limit).round().clamp(1.0, 1400.0) as u32)?;
    options.SetDestinationHeight((dim.Height * limit).round().clamp(1.0, 1400.0) as u32)?;
    let stream = InMemoryRandomAccessStream::new()?;
    page.RenderWithOptionsToStreamAsync(&stream, &options)?
        .get()?;
    page.Close()?;
    let len: u32 = stream.Size()?.try_into()?;
    ensure!((1..=12 * 1024 * 1024).contains(&len), "页面过大");
    stream.Seek(0)?;
    let buf = stream
        .ReadAsync(&Buffer::Create(len)?, len, InputStreamOptions::None)?
        .get()?;
    let mut bytes = vec![0; len as usize];
    DataReader::FromBuffer(&buf)?.ReadBytes(&mut bytes)?;
    Ok(View {
        pages,
        text: String::new(),
        image: format!("data:image/png;base64,{}", STANDARD.encode(&bytes)),
        truncated: false,
    })
}
pub fn read(item: &Item, index: u32) -> Result<Option<View>> {
    if item.kind != Kind::File || !item.local_file || item.count != 1 || item.folder {
        return Ok(None);
    }
    let path = Path::new(&item.text);
    if !media::safe_preview(path) {
        return Ok(None);
    }
    let meta = std::fs::metadata(path)?;
    if !meta.is_file() {
        return Ok(None);
    }
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let view = match ext.as_str() {
        "pdf" if meta.len() <= MAX_FORMAT as u64 => pdf(path, index)?,
        "txt" | "md" | "csv" | "json" | "toml" | "yaml" | "yml" | "log" | "rs" | "js" | "ts"
        | "tsx" | "py" | "html" | "css" | "xml" | "java" | "c" | "cpp" | "sql" | "h" => {
            text_file(path)?
        }
        _ => return Ok(None),
    };
    Ok(Some(view))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_renderer_reads_both_pages_and_rejects_bad_index() -> Result<()> {
        // A tiny generated document with two different page orientations.
        let mut data = String::from("%PDF-1.4\n");
        let objects=[
          "<< /Type /Catalog /Pages 2 0 R >>",
          "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources <<>> /Contents 5 0 R >>",
          "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources <<>> /Contents 5 0 R >>",
          "<< /Length 26 >>\nstream\n0 0 1 rg 10 10 90 90 re f\nendstream",
        ];
        let mut xref = String::from("xref\n0 6\n0000000000 65535 f \n");
        for (n, body) in objects.iter().enumerate() {
            xref.push_str(&format!("{:010} 00000 n \n", data.len()));
            data.push_str(&format!("{} 0 obj\n{body}\nendobj\n", n + 1));
        }
        data.push_str(&format!(
            "{xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            data.len()
        ));
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("双页.pdf");
        std::fs::write(&path, data)?;
        let first = pdf(&path, 0)?;
        let second = pdf(&path, 1)?;
        assert_eq!((first.pages, second.pages), (2, 2));
        assert!(first.image.starts_with("data:image/png;base64,iVBOR"));
        assert_ne!(first.image, second.image);
        assert!(pdf(&path, 2).is_err());
        Ok(())
    }
    #[test]
    fn remote_references_are_inert_and_local_text_is_bounded() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("name.txt");
        std::fs::write(&path, b"\xef\xbb\xbfHello\nworld")?;
        let mut item = Item::new(Kind::File, path.to_string_lossy().into_owned());
        assert!(read(&item, 0)?.is_none());
        item.local_file = true;
        assert_eq!(text_file(&path)?.text, "Hello\nworld");
        std::fs::write(&path, vec![b'x'; MAX_TEXT + 12])?;
        assert!(text_file(&path)?.truncated);
        std::fs::write(&path, [255, 254, 65, 0, 66, 0])?;
        assert_eq!(text_file(&path)?.text, "AB");
        Ok(())
    }
    #[test]
    fn no_remote_file_reads() {
        for value in [
            r"\\server\share\work.txt",
            r"\\?\C:\Windows\file.txt",
            r"C:foo.txt",
            r"..\foo.txt",
        ] {
            assert!(!media::safe_preview(Path::new(value)));
        }
    }
}
