//! The default test requires its own window station. The opt-in desktop
//! variant below additionally requires an explicit process-local switch.
use anyhow::{anyhow, ensure, Result};
use rustpaste::{
    clipboard::{html_format, read_update, sequence, Output},
    media,
    model::{new_id, Capture, Kind, Prefs},
};
use std::{io, mem::size_of, ptr, thread, time::Duration};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HANDLE, HWND},
        System::{
            DataExchange::{AddClipboardFormatListener, GetClipboardOwner},
            StationsAndDesktops::*,
            Threading::GetCurrentThreadId,
        },
        UI::{Controls::EM_SETSEL, WindowsAndMessaging::*},
    },
};

#[track_caller]
fn ensure_win(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(anyhow!(
            "{} at {}",
            io::Error::last_os_error(),
            std::panic::Location::caller()
        ))
    }
}
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
fn check_name(object: HANDLE, expected: &[u16]) -> Result<()> {
    let mut name = [0u16; 128];
    let mut written = 0;
    ensure_win(
        unsafe {
            GetUserObjectInformationW(
                object,
                UOI_NAME,
                name.as_mut_ptr().cast(),
                size_of::<[u16; 128]>() as u32,
                &mut written,
            )
        } != 0,
    )?;
    ensure!(
        written as usize == std::mem::size_of_val(expected) && name.starts_with(expected),
        "Not on the isolated test station or desktop"
    );
    Ok(())
}
fn isolate() -> Result<()> {
    // The station and desktop handles live until this test process exits.
    let station_name = wide(&format!("RustPasteStation{}", new_id()));
    let desktop_name = wide(&format!("RustPasteDesktop{}", new_id()));
    unsafe {
        let station = CreateWindowStationW(
            station_name.as_ptr(),
            CWF_CREATE_ONLY,
            (WINSTA_CREATEDESKTOP
                | WINSTA_READATTRIBUTES
                | WINSTA_ACCESSGLOBALATOMS
                | WINSTA_ACCESSCLIPBOARD) as u32,
            ptr::null(),
        );
        ensure_win(!station.is_null())?;
        ensure_win(SetProcessWindowStation(station) != 0)?;
        let desktop = CreateDesktopW(
            desktop_name.as_ptr(),
            ptr::null(),
            ptr::null(),
            0,
            DESKTOP_CREATEWINDOW | DESKTOP_READOBJECTS | DESKTOP_WRITEOBJECTS,
            ptr::null(),
        );
        ensure_win(!desktop.is_null())?;
        ensure_win(SetThreadDesktop(desktop) != 0)?;
        let current = GetProcessWindowStation();
        check_name(current, &station_name)?;
        check_name(GetThreadDesktop(GetCurrentThreadId()), &desktop_name)?;
        let mut flags = USEROBJECTFLAGS::default();
        ensure_win(
            GetUserObjectInformationW(
                current,
                UOI_FLAGS,
                (&mut flags as *mut USEROBJECTFLAGS).cast(),
                size_of::<USEROBJECTFLAGS>() as u32,
                ptr::null_mut(),
            ) != 0,
        )?;
        ensure!(
            flags.dwFlags & WSF_VISIBLE as u32 == 0,
            "Interactive station refused"
        );
    }
    Ok(())
}
struct Edit(HWND);
impl Edit {
    fn new(text: &str) -> Result<Self> {
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                w!("EDIT"),
                wide(text).as_ptr(),
                ES_MULTILINE as u32,
                0,
                0,
                320,
                100,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        ensure_win(!hwnd.is_null())?;
        Ok(Self(hwnd))
    }
    fn text(&self) -> String {
        let mut buf = [0u16; 256];
        let len = unsafe { GetWindowTextW(self.0, buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..len as usize])
    }
}
impl Drop for Edit {
    fn drop(&mut self) {
        unsafe {
            DestroyWindow(self.0);
        }
    }
}

#[test]
#[ignore = "requires the OS to allow a new noninteractive window station"]
fn isolated_windows_transfer() -> Result<()> {
    isolate()?;
    roundtrip()
}

#[test]
#[ignore = "overwrites the current user's clipboard with test values; run alone only with explicit consent"]
fn approved_desktop_transfer() -> Result<()> {
    ensure!(
        std::env::var("RUSTPASTE_TEST_CLIPBOARD").as_deref() == Ok("replace-test-data"),
        "No desktop clipboard consent supplied"
    );
    roundtrip()
}
fn roundtrip() -> Result<()> {
    let expected = "RustPaste · 剪贴板 🦀";
    let sender = Edit::new(expected)?;
    let receiver = Edit::new("")?;
    let (source, panel) = (sender.0 as isize, receiver.0 as isize);
    let prefs = Prefs::default();
    let before = sequence();
    unsafe {
        ensure_win(AddClipboardFormatListener(receiver.0) != 0)?;
        SendMessageW(sender.0, EM_SETSEL, 0, -1);
        SendMessageW(sender.0, WM_COPY, 0, 0);
    }
    let mut msg = MSG::default();
    for _ in 0..40 {
        if unsafe {
            PeekMessageW(
                &mut msg,
                receiver.0,
                WM_CLIPBOARDUPDATE,
                WM_CLIPBOARDUPDATE,
                PM_REMOVE,
            )
        } != 0
        {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    ensure!(
        msg.message == WM_CLIPBOARDUPDATE,
        "Missing copy notification"
    );
    let receive = |since| -> Result<Capture> {
        ensure!(
            unsafe { GetClipboardOwner() } == sender.0,
            "Another application changed the clipboard"
        );
        read_update(panel, since, &prefs)
            .ok_or_else(|| anyhow!("Missing test input"))?
            .decode(None)
    };
    ensure!(receive(before)?.item.text == expected, "Native copy failed");
    ensure!(
        read_update(panel, sequence(), &prefs).is_none(),
        "Duplicate capture"
    );
    let before = sequence();
    let html = "<b>剪贴板</b>";
    let rtf = br"{\rtf1\ansi RustPaste}";
    let written = Output::rich(expected, html_format(html), rtf.to_vec())?.write(source)?;
    let closed = sequence();
    let rich = receive(before)?;
    println!("Rich format measurements: sequence at return {written}, after close {closed}, after read {}, Unicode {}, HTML {}, RTF {}",sequence(),rich.item.text==expected,rich.item.html==html,rich.data.rtf==rtf);
    ensure!(
        sequence() == written
            && rich.item.text == expected
            && rich.item.html == html
            && rich.data.rtf == rtf,
        "Rich transfer failed"
    );
    let before = sequence();
    Output::rich(&rich.item.text, rich.data.html, rich.data.rtf)?.write(panel)?;
    ensure!(
        unsafe { GetClipboardOwner() } == receiver.0,
        "Another application changed the clipboard"
    );
    ensure!(
        read_update(panel, before, &prefs).is_none(),
        "Unexpected self capture"
    );
    unsafe {
        SendMessageW(receiver.0, WM_PASTE, 0, 0);
    }
    ensure!(receiver.text() == expected, "Native paste failed");

    let before = sequence();
    let mut private = Output::text("ignored")?;
    private.private();
    private.write(source)?;
    ensure!(
        read_update(panel, before, &prefs).is_none(),
        "Privacy flag ignored"
    );
    let before = sequence();
    let png = media::png(&image::DynamicImage::new_rgba8(13, 7))?;
    let image_seq = Output::image(png)?.write(source)?;
    ensure!(
        sequence() == image_seq,
        "Image sequence changed after write"
    );
    let picture = receive(before)?;
    ensure!(
        picture.item.kind == Kind::Image && (picture.item.width, picture.item.height) == (13, 7),
        "Image transfer failed"
    );
    let tmp = tempfile::tempdir()?;
    let paths =
        ["中文.txt", "second file.txt"].map(|s| tmp.path().join(s).to_string_lossy().into_owned());
    for p in &paths {
        std::fs::write(p, b"example")?;
    }
    let before = sequence();
    let files_seq = Output::files(&paths)?.write(source)?;
    ensure!(sequence() == files_seq, "File sequence changed after write");
    let files = receive(before)?;
    ensure!(
        files.item.kind == Kind::File && files.item.text == paths.join("\r\n"),
        "File transfer failed"
    );
    Output::text("RustPaste clipboard check completed")?.write(source)?;
    println!(
        "PASS: native copy, notification, Unicode, HTML, RTF, paste, privacy, image and files"
    );
    Ok(())
}
