//! Window identity helpers shared by the focus, guide and task sidecars (read-only Win32 calls).
use windows::core::BOOL;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::WindowsAndMessaging::*;

pub const POPUP: u32 = 0x8000_0000;
pub const CAPTION: u32 = 0x00C0_0000;

pub fn hwnd(value: i64) -> HWND { HWND(value as isize as *mut core::ffi::c_void) }
pub fn handle(h: HWND) -> i64 { h.0 as isize as i64 }

pub fn foreground() -> HWND { unsafe { GetForegroundWindow() } }
/// The top-level window that owns `h` (GA_ROOT), or `h` itself.
pub fn root(h: HWND) -> HWND {
    let r = unsafe { GetAncestor(h, GA_ROOT) };
    if r.is_invalid() { h } else { r }
}
pub fn pid_of(h: HWND) -> u32 { let mut pid = 0u32; unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) }; pid }
pub fn thread_of(h: HWND) -> u32 { unsafe { GetWindowThreadProcessId(h, None) } }
pub fn is_window(h: HWND) -> bool { !h.is_invalid() && unsafe { IsWindow(Some(h)) }.as_bool() }
pub fn is_iconic(h: HWND) -> bool { unsafe { IsIconic(h) }.as_bool() }
pub fn is_visible(h: HWND) -> bool { unsafe { IsWindowVisible(h) }.as_bool() }
pub fn style(h: HWND) -> u32 { unsafe { GetWindowLongW(h, GWL_STYLE) as u32 } }
pub fn ex_style(h: HWND) -> u32 { unsafe { GetWindowLongW(h, GWL_EXSTYLE) as u32 } }
pub fn title(h: HWND) -> String {
    let mut buf = [0u16; 1024];
    let n = unsafe { GetWindowTextW(h, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}
pub fn class_of(h: HWND) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(h, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}
/// True when `owner` owns `h` within six steps of the owner chain.
pub fn owned_by(mut h: HWND, owner: HWND) -> bool {
    for _ in 0..6 {
        h = match unsafe { GetWindow(h, GW_OWNER) } { Ok(o) if !o.is_invalid() => o, _ => return false };
        if h == owner { return true; }
    }
    false
}

/// The executable's name without extension ("powershell"), or "" when the process can't be opened.
pub fn process_name(pid: u32) -> String {
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut size).is_ok();
        let _ = CloseHandle(process);
        if !ok { return String::new(); }
        let path = String::from_utf16_lossy(&buf[..size as usize]);
        let file = path.rsplit(['\\', '/']).next().unwrap_or("");
        match file.rfind('.') { Some(dot) => file[..dot].to_string(), None => file.to_string() }
    }
}

unsafe extern "system" fn collect(h: HWND, data: LPARAM) -> BOOL {
    let visit = &mut *(data.0 as *mut &mut dyn FnMut(HWND) -> bool);
    BOOL::from(visit(h))
}
/// Top-level windows in Z order (front first); return false from `visit` to stop.
pub fn each_window(mut visit: impl FnMut(HWND) -> bool) {
    let mut f: &mut dyn FnMut(HWND) -> bool = &mut visit;
    unsafe { let _ = EnumWindows(Some(collect), LPARAM(&mut f as *mut _ as isize)); }
}
pub fn each_child(parent: HWND, mut visit: impl FnMut(HWND) -> bool) {
    let mut f: &mut dyn FnMut(HWND) -> bool = &mut visit;
    unsafe { let _ = EnumChildWindows(Some(parent), Some(collect), LPARAM(&mut f as *mut _ as isize)); }
}

/// The window and the popups that belong with it, front to back: menus, galleries and drop-downs are separate
/// top-level windows above their owner. Same rules as the PowerShell sidecars used.
pub fn layers(target: HWND, pid: u32) -> Vec<HWND> {
    let mut windows = Vec::new();
    let mut above = true;
    each_window(|h| {
        if h == target { windows.push(h); above = false; return true; }
        if pid_of(h) != pid || !is_visible(h) || is_iconic(h) { return true; }
        let s = style(h);
        let popup = s & POPUP != 0 && s & CAPTION != CAPTION;
        if owned_by(h, target) || class_of(h) == "#32768" || (above && popup) { windows.push(h); }
        true
    });
    windows
}

/// Bring `h` to the front with the foreground thread's input attached (allowed because Kite was just in front).
pub fn bring_to_front(h: HWND) {
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    unsafe {
        let thread = thread_of(foreground());
        let me = GetCurrentThreadId();
        let attached = thread != 0 && thread != me && AttachThreadInput(me, thread, true).as_bool();
        let _ = BringWindowToTop(h);
        let _ = SetForegroundWindow(h);
        if attached { let _ = AttachThreadInput(me, thread, false); }
    }
}

/// True while the user holds Shift, Ctrl, Alt or a Windows key.
pub fn modifier_held() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    [0x10, 0x11, 0x12, 0x5B, 0x5C].iter().any(|&k| unsafe { GetAsyncKeyState(k) } as u16 & 0x8000 != 0)
}

/// One keyboard event for SendInput. Only keyboard input is ever built here; nothing in kite-native moves the pointer.
pub fn key(vk: u16, scan: u16, flags: u32) -> windows::Win32::UI::Input::KeyboardAndMouse::INPUT {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: KEYBD_EVENT_FLAGS(flags), time: 0, dwExtraInfo: 0 } } }
}
/// How many of `inputs` Windows accepted (fewer when UIPI or another desktop blocks them).
pub fn send_keys(inputs: &[windows::Win32::UI::Input::KeyboardAndMouse::INPUT]) -> usize {
    use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT};
    if inputs.is_empty() { return 0; }
    unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) as usize }
}
