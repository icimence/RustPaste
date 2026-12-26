//! Convert formats at the Windows boundary. Encoded pictures stay out of the
//! list IPC: request a thumbnail lazily or the original pixels for Quick Look.
use crate::model::{Item, Kind, Payload, MAX_FORMAT};
use anyhow::{bail, ensure, Result};
use image::{
    codecs::bmp::BmpDecoder, DynamicImage, GenericImageView, ImageDecoder, ImageFormat,
    ImageReader, RgbaImage,
};
use std::{io::Cursor, path::Path};

const MAX_PIXELS: u64 = 32_000_000;

fn bounds(w: u32, h: u32) -> Result<()> {
    ensure!(
        w > 0 && h > 0 && w <= 32768 && h <= 32768 && u64::from(w) * u64::from(h) <= MAX_PIXELS,
        "图像尺寸超过限制"
    );
    Ok(())
}
pub fn decode(bytes: &[u8], dib: bool) -> Result<DynamicImage> {
    ensure!(
        !bytes.is_empty() && bytes.len() <= MAX_FORMAT,
        "图像大小无效"
    );
    if dib {
        let decoder = BmpDecoder::new_without_file_header(Cursor::new(bytes))?;
        let (w, h) = decoder.dimensions();
        bounds(w, h)?;
        return Ok(DynamicImage::from_decoder(decoder)?);
    }
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let Some(fmt) = reader.format() else {
        bail!("无法识别图像")
    };
    let (w, h) = reader.into_dimensions()?;
    bounds(w, h)?;
    Ok(image::load_from_memory_with_format(bytes, fmt)?)
}
pub fn png(image: &DynamicImage) -> Result<Vec<u8>> {
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, ImageFormat::Png)?;
    let out = out.into_inner();
    ensure!(out.len() <= MAX_FORMAT, "图像数据过大");
    Ok(out)
}
pub fn thumbnail(image: &DynamicImage) -> Result<Vec<u8>> {
    if image.width() <= 540 && image.height() <= 540 {
        return png(image);
    }
    png(&image.thumbnail(540, 540))
}
pub fn picture(image: &DynamicImage) -> Result<(Item, Payload)> {
    let mut item = Item::new(Kind::Image, String::new());
    (item.width, item.height) = image.dimensions();
    item.has_image = true;
    let data = Payload {
        png: png(image)?,
        thumb: thumbnail(image)?,
        ..Payload::default()
    };
    item.rehash(&data.png);
    Ok((item, data))
}
// Files are clipboard references. Only a thumbnail of a local image file is
// cached; network paths, device namespaces and executable files are not read.
pub fn file_preview(item: &mut Item, data: &mut Payload) -> Result<()> {
    if item.kind != Kind::File || item.count != 1 {
        return Ok(());
    }
    let file = Path::new(&item.text);
    if !safe_preview(file) {
        return Ok(());
    }
    let ext = file
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let md = std::fs::metadata(file)?;
    item.folder = md.is_dir();
    if !md.is_file()
        || md.len() > MAX_FORMAT as u64
        || !matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "bmp" | "ico")
    {
        return Ok(());
    }
    let image = decode(&std::fs::read(file)?, false)?;
    data.thumb = thumbnail(&image)?;
    (item.width, item.height) = image.dimensions();
    item.has_image = true;
    Ok(())
}
pub fn is_local(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        && path.is_absolute()
}
pub fn safe_preview(path: &Path) -> bool {
    use std::{
        os::windows::fs::MetadataExt,
        path::{Component, Prefix},
    };
    use windows_sys::Win32::{
        Storage::FileSystem::{
            GetDriveTypeW, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
            FILE_ATTRIBUTE_REPARSE_POINT,
        },
        System::WindowsProgramming::{DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE},
    };
    if !is_local(path) {
        return false;
    }
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return false;
    };
    let root = [letter as u16, 58, 92, 0];
    if !matches!(
        unsafe { GetDriveTypeW(root.as_ptr()) },
        DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_RAMDISK
    ) {
        return false;
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    path.ancestors()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .all(|p| {
            p.symlink_metadata().is_ok_and(|m| {
                m.file_attributes()
                    & (FILE_ATTRIBUTE_OFFLINE
                        | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
                        | FILE_ATTRIBUTE_REPARSE_POINT)
                    == 0
            })
        })
}
pub fn to_dib(image: &DynamicImage) -> Result<Vec<u8>> {
    // CF_DIB uses a BITMAPINFOHEADER, no leading BITMAPFILEHEADER. Composite
    // alpha for older applications; publish lossless PNG alongside it.
    let (w, h) = image.dimensions();
    bounds(w, h)?;
    let stride = (w as usize * 3 + 3) & !3;
    let len = stride * h as usize;
    ensure!(len <= MAX_FORMAT, "图像太大，请按文件粘贴");
    let mut dib = vec![0; 40 + len];
    dib[0..4].copy_from_slice(&40u32.to_le_bytes());
    dib[4..8].copy_from_slice(&w.to_le_bytes());
    dib[8..12].copy_from_slice(&h.to_le_bytes());
    dib[12..14].copy_from_slice(&1u16.to_le_bytes());
    dib[14..16].copy_from_slice(&24u16.to_le_bytes());
    dib[20..24].copy_from_slice(&(len as u32).to_le_bytes());
    let rgba = image.to_rgba8();
    for (line, row) in dib[40..].chunks_exact_mut(stride).zip(rgba.rows().rev()) {
        for (out, px) in line.chunks_exact_mut(3).zip(row) {
            let alpha = px[3] as u16;
            for ch in 0..3 {
                out[ch] = (255 - ((255 - px[2 - ch] as u16) * alpha + 127) / 255) as u8;
            }
        }
    }
    Ok(dib)
}
pub fn contact_sheet(images: &[DynamicImage]) -> Result<DynamicImage> {
    let w = images.iter().map(|x| x.width()).max().unwrap_or(0);
    let h = images
        .iter()
        .map(|x| u64::from(x.height()))
        .sum::<u64>()
        .try_into()?;
    bounds(w, h)?;
    let mut out = RgbaImage::new(w, h);
    let mut y = 0;
    for img in images {
        image::imageops::overlay(&mut out, img, 0, y);
        y += i64::from(img.height());
    }
    Ok(DynamicImage::ImageRgba8(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn png_and_windows_dib_round_trip_odd_width_and_orientation() -> Result<()> {
        let mut img = RgbaImage::from_pixel(3, 2, image::Rgba([20, 55, 90, 255]));
        img.put_pixel(0, 0, image::Rgba([9, 64, 254, 255]));
        img.put_pixel(2, 1, image::Rgba([255, 0, 0, 0]));
        let src = DynamicImage::ImageRgba8(img);
        let (meta, data) = picture(&src)?;
        assert_eq!(meta.width, 3);
        assert_eq!(decode(&data.png, false)?.get_pixel(2, 1)[3], 0);
        let dib = to_dib(&src)?;
        let copy = decode(&dib, true)?;
        assert_eq!(copy.get_pixel(0, 0), src.get_pixel(0, 0));
        assert_eq!(copy.get_pixel(2, 1), image::Rgba([255, 255, 255, 255]));
        Ok(())
    }
}
