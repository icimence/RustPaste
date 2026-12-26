//! The Windows event pump runs independently from the WebView and database.
//! It registers named hotkeys, never a global keyboard hook.
use crate::{clipboard, model::Prefs, source::Program};
use anyhow::{anyhow, bail, ensure, Result};
use std::{
    ptr,
    sync::mpsc::{self, Receiver, Sender},
    thread,
    time::Duration,
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HWND},
        Graphics::Gdi::*,
        System::{
            DataExchange::{AddClipboardFormatListener, RemoveClipboardFormatListener},
            Power::*,
            RemoteDesktop::*,
            Threading::CreateMutexW,
        },
        UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    },
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Target {
    window: isize,
    process: u32,
    focus: isize,
}
impl Target {
    pub fn current() -> Option<Self> {
        let window = unsafe { GetForegroundWindow() };
        let mut process = 0;
        let tid = unsafe { GetWindowThreadProcessId(window, &mut process) };
        if window.is_null() || tid == 0 || process == std::process::id() {
            return None;
        }
        let mut gui = GUITHREADINFO {
            cbSize: size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        unsafe {
            GetGUIThreadInfo(tid, &mut gui);
        }
        Some(Self {
            window: window as isize,
            process,
            focus: gui.hwndFocus as isize,
        })
    }
    pub fn label(&self) -> String {
        Program::of_window(self.window).label()
    }
    pub fn monitor_point(self) -> Option<(f64, f64)> {
        unsafe {
            let h = MonitorFromWindow(self.window as HWND, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(h, &mut info) == 0 {
                return None;
            }
            Some((
                (info.rcMonitor.left + 16) as f64,
                (info.rcMonitor.top + 16) as f64,
            ))
        }
    }
    pub fn restore(self, panel: isize) -> bool {
        let foreground = unsafe { GetForegroundWindow() } as isize;
        if foreground == self.window {
            return self.focused();
        }
        if foreground != panel {
            return false;
        }
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(self.window as HWND, &mut pid);
            pid == self.process && SetForegroundWindow(self.window as HWND) != 0
        }
    }
    fn focused(self) -> bool {
        Self::current().is_some_and(|active| {
            active.window == self.window
                && active.process == self.process
                && (self.focus == 0 || self.focus == active.focus)
        })
    }
    pub fn paste(self, seq: u32) -> bool {
        self.send_chord(VK_V, Some(seq))
    }
    pub fn copy_selection(self) -> bool {
        self.send_chord(VK_C, None)
    }
    fn send_chord(self, code: VIRTUAL_KEY, seq: Option<u32>) -> bool {
        let down = |k: VIRTUAL_KEY| unsafe { GetAsyncKeyState(k.into()) < 0 };
        // The input method may be finishing an Enter or releasing a shortcut.
        // Never send a pending paste after a focus or clipboard change.
        for n in 0..48 {
            thread::sleep(Duration::from_millis(10));
            if seq.is_some_and(|v| v == 0 || v != clipboard::sequence()) {
                return false;
            }
            if !self.focused() {
                let active = unsafe { GetForegroundWindow() } as isize;
                if n < 5 && (active == 0 || active == self.window) {
                    continue;
                }
                return false;
            }
            if [VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN, code, VK_RETURN]
                .into_iter()
                .any(down)
            {
                continue;
            }
            let ctrl = down(VK_CONTROL);
            let events = [
                key(VK_CONTROL, false),
                key(code, false),
                key(code, true),
                key(VK_CONTROL, true),
            ];
            let send = if ctrl { &events[1..3] } else { &events[..] };
            if !self.focused() || seq.is_some_and(|s| s != clipboard::sequence()) {
                return false;
            }
            let n =
                unsafe { SendInput(send.len() as u32, send.as_ptr(), size_of::<INPUT>() as i32) }
                    as usize;
            if !ctrl && n > 0 && n < send.len() {
                // Release only a modifier this call pressed.
                let up = key(VK_CONTROL, true);
                unsafe {
                    SendInput(1, &up, size_of::<INPUT>() as i32);
                }
            }
            return n == send.len();
        }
        false
    }
}
fn key(code: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: code,
                dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                ..Default::default()
            },
        },
    }
}

#[derive(Copy, Clone, Default, Debug, PartialEq, Eq)]
struct Shortcut {
    mods: u32,
    key: u32,
}
impl Shortcut {
    fn parse(input: &str) -> Result<Self> {
        let mut mods = MOD_NOREPEAT;
        let mut key = 0u32;
        for part in input.split('+') {
            let flag = match part {
                "Ctrl" => MOD_CONTROL,
                "Shift" => MOD_SHIFT,
                "Alt" => MOD_ALT,
                _ => 0,
            };
            if flag != 0 {
                ensure!(mods & flag == 0 && key == 0, "快捷键格式无效");
                mods |= flag;
                continue;
            }
            ensure!(key == 0, "请只选一个主键");
            key = match part {
                "Space" => u32::from(VK_SPACE),
                "ArrowLeft" => u32::from(VK_LEFT),
                "ArrowRight" => u32::from(VK_RIGHT),
                "ArrowUp" => u32::from(VK_UP),
                "ArrowDown" => u32::from(VK_DOWN),
                a if a.len() == 1
                    && (a.as_bytes()[0].is_ascii_uppercase()
                        || a.as_bytes()[0].is_ascii_digit()) =>
                {
                    u32::from(a.as_bytes()[0])
                }
                f if f.starts_with('F') => {
                    let n = f[1..].parse::<u32>().unwrap_or_default();
                    ensure!((1..=11).contains(&n), "请选择 F1 至 F11");
                    u32::from(VK_F1) + n - 1
                }
                _ => bail!("请使用英文字母、数字、方向键、空格或 F1 至 F11"),
            };
        }
        ensure!(
            key != 0 && mods & (MOD_CONTROL | MOD_ALT) != 0,
            "快捷键需要 Ctrl 或 Alt"
        );
        Ok(Self { mods, key })
    }
    fn register(self, hwnd: HWND, id: i32) -> bool {
        unsafe { RegisterHotKey(hwnd, id, self.mods, self.key) != 0 }
    }
}
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
struct Shortcuts([Shortcut; 2]);
impl Shortcuts {
    fn new(p: &Prefs) -> Result<Self> {
        let all = [
            Shortcut::parse(&p.shortcut)?,
            Shortcut::parse(&p.stack_key)?,
            Shortcut::parse(&p.next_board)?,
            Shortcut::parse(&p.prev_board)?,
        ];
        for (i, s) in all.iter().enumerate() {
            ensure!(!all[..i].contains(s), "快捷键不能重复");
            ensure!(*s != PASTE_ALL && *s != PASTE_ONE, "此快捷键由粘贴栈使用");
        }
        for s in &all[..2] {
            ensure!(
                s.mods != MOD_CONTROL | MOD_NOREPEAT
                    || !matches!(
                        s.key as u16,
                        VK_X | VK_C
                            | VK_A
                            | VK_Z
                            | VK_S
                            | VK_F
                            | VK_R
                            | VK_O
                            | VK_N
                            | VK_E
                            | VK_G
                            | VK_T
                            | VK_Q
                    ),
                "请勿覆盖常用编辑快捷键"
            );
        }
        Ok(Self([all[0], all[1]]))
    }
}
const PASTE_ONE: Shortcut = Shortcut {
    mods: MOD_NOREPEAT | MOD_CONTROL,
    key: VK_V as u32,
};
const PASTE_ALL: Shortcut = Shortcut {
    mods: MOD_NOREPEAT | MOD_CONTROL | MOD_ALT | MOD_SHIFT,
    key: VK_V as u32,
};
const WAKE: u32 = WM_APP + 143;
const REOPEN: u32 = WM_APP + 144;
const CLASS_NAME: *const u16 = w!("STATIC");
const WINDOW_NAME: *const u16 = w!("RustPaste.Clipboard.Events");
pub struct Instance(HANDLE);
impl Instance {
    pub fn acquire() -> Result<Option<Self>> {
        unsafe {
            let h = CreateMutexW(ptr::null(), 0, w!("Local\\RustPaste.Main.2"));
            ensure!(!h.is_null(), "无法初始化 RustPaste");
            if GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(h);
                let existing =
                    FindWindowExW(HWND_MESSAGE, ptr::null_mut(), CLASS_NAME, WINDOW_NAME);
                if !existing.is_null() {
                    PostMessageW(existing, REOPEN, 0, 0);
                }
                return Ok(None);
            }
            Ok(Some(Self(h)))
        }
    }
}
impl Drop for Instance {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Status {
    pub shortcut: bool,
    pub stack: bool,
    pub listener: bool,
}
pub enum Event {
    Toggle(Option<Target>),
    Stack(Option<Target>),
    Paste(Option<Target>, bool),
    Updated,
    Lock,
    Reopen,
}
enum Control {
    Register(Shortcuts, Sender<Result<Status>>),
    Stack(bool, Sender<bool>),
}
pub struct Listener {
    window: isize,
    controls: Sender<Control>,
}
impl Listener {
    #[cfg(any(test, feature = "ui-verification"))]
    pub(crate) fn isolated() -> Self {
        Self {
            window: 0,
            controls: mpsc::channel().0,
        }
    }
    pub fn start(prefs: &Prefs) -> Result<(Self, Status, Receiver<Event>)> {
        let keys = Shortcuts::new(prefs)?;
        let (tx, events) = mpsc::channel();
        let (controls, rx) = mpsc::channel();
        let (ready, s) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("paste-win32".into())
            .spawn(move || {
                let handle = unsafe {
                    CreateWindowExW(
                        0,
                        CLASS_NAME,
                        WINDOW_NAME,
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
                };
                if handle.is_null() {
                    return;
                }
                let mut pump = Pump::new(handle, keys);
                if ready.send((handle as isize, pump.status)).is_ok() {
                    pump.messages(rx, tx);
                }
            })?;
        let (window, status) = s
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| anyhow!("无法启动剪贴板通知"))?;
        Ok((Self { window, controls }, status, events))
    }
    fn post(&self, msg: Control) -> Result<()> {
        self.controls
            .send(msg)
            .map_err(|_| anyhow!("通知线程已停止"))?;
        ensure!(
            unsafe { PostMessageW(self.window as HWND, WAKE, 0, 0) } != 0,
            "无法更新快捷键"
        );
        Ok(())
    }
    pub fn configure(&self, prefs: &Prefs) -> Result<Status> {
        let (tx, rx) = mpsc::channel();
        self.post(Control::Register(Shortcuts::new(prefs)?, tx))?;
        rx.recv_timeout(Duration::from_secs(2))
            .map_err(|_| anyhow!("快捷键更新超时"))?
    }
    pub fn stack_keys(&self, active: bool) -> Result<bool> {
        #[cfg(feature = "ui-verification")]
        if self.window == 0 {
            return Ok(!active);
        }
        let (tx, rx) = mpsc::channel();
        self.post(Control::Stack(active, tx))?;
        rx.recv_timeout(Duration::from_secs(2))
            .map_err(|_| anyhow!("粘贴栈快捷键更新超时"))
    }
}
impl Drop for Listener {
    fn drop(&mut self) {
        if self.window != 0 {
            unsafe {
                PostMessageW(self.window as HWND, WM_CLOSE, 0, 0);
            }
        }
    }
}
struct Pump {
    handle: HWND,
    keys: Shortcuts,
    status: Status,
    stack_on: bool,
    power: HPOWERNOTIFY,
}
impl Pump {
    fn new(handle: HWND, keys: Shortcuts) -> Self {
        unsafe {
            WTSRegisterSessionNotification(handle, NOTIFY_FOR_THIS_SESSION);
            let power = RegisterSuspendResumeNotification(handle, DEVICE_NOTIFY_WINDOW_HANDLE);
            let status = Status {
                shortcut: keys.0[0].register(handle, 1),
                stack: keys.0[1].register(handle, 2),
                listener: AddClipboardFormatListener(handle) != 0,
            };
            Self {
                handle,
                keys,
                status,
                stack_on: false,
                power,
            }
        }
    }
    fn register(&mut self, keys: Shortcuts) -> Result<Status> {
        let previous = self.keys;
        self.unregister();
        self.status.shortcut = keys.0[0].register(self.handle, 1);
        self.status.stack = keys.0[1].register(self.handle, 2);
        if !self.status.shortcut || !self.status.stack {
            self.unregister();
            self.status.shortcut = previous.0[0].register(self.handle, 1);
            self.status.stack = previous.0[1].register(self.handle, 2);
            bail!("快捷键已被占用，已恢复原设置");
        }
        self.keys = keys;
        Ok(self.status)
    }
    fn unregister(&self) {
        unsafe {
            if self.status.shortcut {
                UnregisterHotKey(self.handle, 1);
            }
            if self.status.stack {
                UnregisterHotKey(self.handle, 2);
            }
        }
    }
    fn stack_keys(&mut self, enable: bool) -> bool {
        if self.stack_on == enable {
            return true;
        }
        if enable {
            if !PASTE_ONE.register(self.handle, 3) {
                return false;
            }
            if !PASTE_ALL.register(self.handle, 4) {
                unsafe {
                    UnregisterHotKey(self.handle, 3);
                }
                return false;
            }
        } else {
            unsafe {
                UnregisterHotKey(self.handle, 3);
                UnregisterHotKey(self.handle, 4);
            }
        }
        self.stack_on = enable;
        true
    }
    fn messages(&mut self, controls: Receiver<Control>, events: Sender<Event>) {
        let mut msg = MSG::default();
        while unsafe { GetMessageW(&mut msg, self.handle, 0, 0) } > 0 {
            let event = match msg.message {
                WAKE => {
                    for control in controls.try_iter() {
                        match control {
                            Control::Register(keys, res) => {
                                let _ = res.send(self.register(keys));
                            }
                            Control::Stack(on, res) => {
                                let _ = res.send(self.stack_keys(on));
                            }
                        }
                    }
                    continue;
                }
                REOPEN => Event::Reopen,
                WM_HOTKEY if msg.wParam == 1 && self.status.shortcut => {
                    Event::Toggle(Target::current())
                }
                WM_HOTKEY if msg.wParam == 2 && self.status.stack => {
                    Event::Stack(Target::current())
                }
                WM_HOTKEY if (msg.wParam == 3 || msg.wParam == 4) && self.stack_on => {
                    self.stack_keys(false);
                    Event::Paste(Target::current(), msg.wParam == 4)
                }
                WM_CLIPBOARDUPDATE if self.status.listener => Event::Updated,
                WM_WTSSESSION_CHANGE if msg.wParam == WTS_SESSION_LOCK as usize => Event::Lock,
                WM_POWERBROADCAST if msg.wParam == PBT_APMSUSPEND as usize => Event::Lock,
                WM_CLOSE => break,
                _ => {
                    unsafe {
                        DispatchMessageW(&msg);
                    }
                    continue;
                }
            };
            if events.send(event).is_err() {
                break;
            }
        }
    }
}
impl Drop for Pump {
    fn drop(&mut self) {
        self.unregister();
        self.stack_keys(false);
        unsafe {
            if self.status.listener {
                RemoveClipboardFormatListener(self.handle);
            }
            WTSUnRegisterSessionNotification(self.handle);
            if self.power != 0 {
                UnregisterSuspendResumeNotification(self.power);
            }
            DestroyWindow(self.handle);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shortcut_validation() {
        let mut p = Prefs::default();
        assert!(Shortcuts::new(&p).is_ok());
        for s in [
            "Ctrl+V",
            "Ctrl+Alt+Shift+V",
            "Alt+Ctrl+C",
            "Ctrl+C",
            "Shift+A",
            "A",
            "Ctrl+Ctrl+F5",
            "",
        ] {
            p.shortcut = s.into();
            assert!(Shortcuts::new(&p).is_err(), "{s}");
        }
    }
    #[test]
    #[ignore = "briefly registers the desktop shortcuts"]
    fn native_registration() -> Result<()> {
        let (listener, status, _) = Listener::start(&Prefs::default())?;
        assert!(
            status.listener && status.shortcut && status.stack,
            "{status:?}"
        );
        listener.configure(&Prefs::default())?;
        drop(listener);
        Ok(())
    }
}
