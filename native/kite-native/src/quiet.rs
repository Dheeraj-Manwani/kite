//! Quiet context: whether now is a bad moment for Kite to speak up on its own (a presentation, a full-screen app or
//! game, Do Not Disturb, a call holding the microphone) and how long the user has been idle. Read-only.
use serde_json::{json, Value};
use windows::core::{w, PCWSTR};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows::Win32::System::Registry::*;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::Shell::*;

fn notifications() -> &'static str {
    match unsafe { SHQueryUserNotificationState() } {
        Ok(QUNS_NOT_PRESENT) => "not-present", // locked, or the screen saver
        Ok(QUNS_BUSY) => "fullscreen",         // a full-screen app
        Ok(QUNS_RUNNING_D3D_FULL_SCREEN) => "game",
        Ok(QUNS_PRESENTATION_MODE) => "presentation",
        Ok(QUNS_ACCEPTS_NOTIFICATIONS) => "accepts",
        Ok(QUNS_QUIET_TIME) => "quiet-time",   // first hour after a new user's sign-in
        Ok(QUNS_APP) => "app",                 // a Windows Store app is full screen
        _ => "unknown",
    }
}

/// Do Not Disturb (Focus assist): 0 off, 1 priority only, 2 alarms only. Windows has no public API for it; this reads the
/// notification state the shell publishes (WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED). None when it can't be read.
fn do_not_disturb() -> Option<u32> {
    type Query = unsafe extern "system" fn(*const u64, *const core::ffi::c_void, *const core::ffi::c_void, *mut u32, *mut core::ffi::c_void, *mut u32) -> i32;
    unsafe {
        let ntdll = GetModuleHandleW(w!("ntdll.dll")).ok()?;
        let query: Query = std::mem::transmute(GetProcAddress(ntdll, windows::core::s!("NtQueryWnfStateData"))?);
        let name: u64 = 0x0D83_063E_A3BF_1C75;
        let (mut stamp, mut value, mut size) = (0u32, 0u32, 4u32);
        let status = query(&name, std::ptr::null(), std::ptr::null(), &mut stamp, &mut value as *mut u32 as *mut _, &mut size);
        (status >= 0 && size == 4).then_some(value)
    }
}

fn idle_ms() -> u64 {
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    if !unsafe { GetLastInputInfo(&mut info) }.as_bool() { return 0; }
    let now = unsafe { windows::Win32::System::SystemInformation::GetTickCount() };
    now.wrapping_sub(info.dwTime) as u64
}

/// Apps using the microphone right now, from Windows' privacy records (the same ones behind the taskbar's microphone
/// icon): an app whose last use has a start and no stop yet. Names matching `exclude` (Kite's own executables,
/// compared by file name) don't count.
fn microphone_users(exclude: &[String]) -> Vec<String> {
    let mut users = Vec::new();
    let root = w!("Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone");
    unsafe {
        let mut key = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, root, None, KEY_READ, &mut key).is_err() { return users; }
        scan(key, exclude, &mut users, true);
        let _ = RegCloseKey(key);
    }
    users
}
unsafe fn scan(key: HKEY, exclude: &[String], users: &mut Vec<String>, descend: bool) {
    for index in 0.. {
        let mut name = [0u16; 512];
        let mut len = name.len() as u32;
        if RegEnumKeyExW(key, index, Some(windows::core::PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None).is_err() { break; }
        let label = String::from_utf16_lossy(&name[..len as usize]);
        let mut sub = HKEY::default();
        if RegOpenKeyExW(key, PCWSTR(name.as_ptr()), None, KEY_READ, &mut sub).is_err() { continue; }
        if descend && label == "NonPackaged" { scan(sub, exclude, users, false); }
        else {
            let read = |value: PCWSTR| { let mut v = 0u64; let mut size = 8u32;
                RegQueryValueExW(sub, value, None, None, Some(&mut v as *mut u64 as *mut u8), Some(&mut size)).is_ok().then_some(v) };
            let (start, stop) = (read(w!("LastUsedTimeStart")), read(w!("LastUsedTimeStop")));
            // NonPackaged names are paths with '#' for '\'.
            let file = label.rsplit(['#', '\\']).next().unwrap_or(&label).to_lowercase();
            if start.unwrap_or(0) != 0 && stop == Some(0) && !exclude.iter().any(|e| e.eq_ignore_ascii_case(&file)) { users.push(file); }
        }
        let _ = RegCloseKey(sub);
    }
}

/// `quiet {exclude?: ["kite.exe", ...]}`
pub fn read(req: &Value) -> Value {
    let exclude: Vec<String> = req.get("exclude").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_lowercase).collect()).unwrap_or_default();
    let notifications = notifications();
    let dnd = do_not_disturb();
    let microphone = microphone_users(&exclude);
    let reason = match notifications {
        "presentation" => Some("presentation"),
        "fullscreen" | "game" | "app" => Some("fullscreen"),
        _ if dnd.is_some_and(|v| v != 0) => Some("dnd"),
        _ if !microphone.is_empty() => Some("call"),
        _ => None,
    };
    json!({ "quiet": reason.is_some(), "reason": reason, "notifications": notifications, "dnd": dnd, "microphoneApps": microphone.len(), "idleMs": idle_ms() })
}
