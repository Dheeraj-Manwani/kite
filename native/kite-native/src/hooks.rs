//! Global keyboard and mouse hooks (WH_KEYBOARD_LL, WH_MOUSE_LL) on their own thread.
//!
//! The hook procedures only format a line and hand it to the writer thread, so they return in
//! microseconds and never slow the user's input. Key codes match uiohook's (scan code, plus 0xE00
//! for extended keys), so Kite's push-to-talk state machine is unchanged. The mouse hook forwards
//! button presses only; moves return at once.
//!
//!   {"event":"key","down":true,"code":29,"vk":162,"injected":false,"t":1234.5}
//!   {"event":"mouse","button":1,"x":640,"y":360,"injected":false,"t":1240.0}
//! `t` is the helper's monotonic clock in ms (see out::now_ms), so later replies can be timed
//! against the key press that caused them.
use std::sync::atomic::{AtomicU64, Ordering};

/// Helper clock (ms, as f64 bits) of the last key-down, for timing the listening cue.
pub static LAST_KEY_DOWN: AtomicU64 = AtomicU64::new(0);
pub fn last_key_down_ms() -> f64 { f64::from_bits(LAST_KEY_DOWN.load(Ordering::Relaxed)) }

#[cfg(windows)]
pub use imp::set;

#[cfg(not(windows))]
pub fn set(_keyboard: bool, _mouse: bool) -> Result<(), &'static str> { Err("EUNSUPPORTED") }

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::out;
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Mutex, OnceLock};
    use windows::Win32::Foundation::*;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{MapVirtualKeyW, MAPVK_VK_TO_VSC_EX};
    use windows::Win32::UI::WindowsAndMessaging::*;

    const WM_SET: u32 = WM_APP + 1;
    struct Thread { id: u32, replies: Mutex<std::sync::mpsc::Receiver<Result<(), &'static str>>> }
    static THREAD: OnceLock<Thread> = OnceLock::new();
    static REPLY: OnceLock<Mutex<Sender<Result<(), &'static str>>>> = OnceLock::new();

    unsafe extern "system" fn keyboard(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            let k = &*(lp.0 as *const KBDLLHOOKSTRUCT);
            let down = matches!(wp.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            let extended = k.flags.0 & LLKHF_EXTENDED.0 != 0;
            let injected = k.flags.0 & LLKHF_INJECTED.0 != 0;
            // Injected keys can arrive without a scan code; derive it from the virtual key.
            let mut scan = k.scanCode;
            let mut ext = extended;
            if scan == 0 {
                let v = MapVirtualKeyW(k.vkCode, MAPVK_VK_TO_VSC_EX);
                scan = v & 0xff;
                ext = v & 0xff00 == 0xe000 || v & 0xff00 == 0xe100;
            }
            let code = scan | if ext { 0xE00 } else { 0 };
            let t = out::now_ms();
            if down { LAST_KEY_DOWN.store(t.to_bits(), Ordering::Relaxed); }
            out::send(format!(r#"{{"event":"key","down":{down},"code":{code},"vk":{},"injected":{injected},"t":{t:.2}}}"#, k.vkCode));
        }
        CallNextHookEx(None, code, wp, lp)
    }

    unsafe extern "system" fn mouse(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            let button = match wp.0 as u32 { WM_LBUTTONDOWN => 1, WM_RBUTTONDOWN => 2, WM_MBUTTONDOWN => 3, _ => 0 };
            if button != 0 {
                let m = &*(lp.0 as *const MSLLHOOKSTRUCT);
                let injected = m.flags & LLMHF_INJECTED != 0;
                out::send(format!(r#"{{"event":"mouse","button":{button},"x":{},"y":{},"injected":{injected},"t":{:.2}}}"#, m.pt.x, m.pt.y, out::now_ms()));
            }
        }
        CallNextHookEx(None, code, wp, lp)
    }

    fn thread() -> &'static Thread {
        THREAD.get_or_init(|| {
            let (reply_tx, reply_rx) = channel();
            REPLY.set(Mutex::new(reply_tx)).ok();
            let (id_tx, id_rx) = channel();
            std::thread::Builder::new().name("hooks".into()).spawn(move || unsafe {
                let mut msg = MSG::default();
                // Create the message queue before announcing the thread id.
                let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
                id_tx.send(GetCurrentThreadId()).ok();
                let module = GetModuleHandleW(None).ok().map(|m| HINSTANCE(m.0));
                let (mut kb, mut ms): (Option<HHOOK>, Option<HHOOK>) = (None, None);
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    if msg.message != WM_SET { continue; }
                    let (want_kb, want_ms) = (msg.wParam.0 & 1 != 0, msg.wParam.0 & 2 != 0);
                    let mut result = Ok(());
                    if want_kb && kb.is_none() {
                        match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), module, 0) { Ok(h) => kb = Some(h), Err(_) => result = Err("EHOOK") }
                    } else if !want_kb { if let Some(h) = kb.take() { let _ = UnhookWindowsHookEx(h); } }
                    if want_ms && ms.is_none() {
                        match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), module, 0) { Ok(h) => ms = Some(h), Err(_) => result = Err("EHOOK") }
                    } else if !want_ms { if let Some(h) = ms.take() { let _ = UnhookWindowsHookEx(h); } }
                    if let Some(tx) = REPLY.get() { let _ = tx.lock().unwrap().send(result); }
                }
            }).expect("hooks thread");
            Thread { id: id_rx.recv().expect("hooks thread id"), replies: Mutex::new(reply_rx) }
        })
    }

    pub fn set(keyboard: bool, mouse: bool) -> Result<(), &'static str> {
        let t = thread();
        let flags = keyboard as usize | (mouse as usize) << 1;
        unsafe { PostThreadMessageW(t.id, WM_SET, WPARAM(flags), LPARAM(0)).map_err(|_| "EHOOK")?; }
        t.replies.lock().unwrap().recv_timeout(std::time::Duration::from_secs(2)).map_err(|_| "ETIMEOUT")?
    }
}
