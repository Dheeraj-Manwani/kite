//! Text Kite puts on the clipboard to paste it, marked so it stays out of Windows clipboard history, cloud
//! clipboard sync and clipboard monitors (the formats Microsoft documents for this). The clipboard owner is a
//! message-only window on its own thread with a message loop, so another app emptying the clipboard never waits on us.
use crate::out;
use serde_json::{json, Value};
use std::sync::mpsc::{channel, Sender};
use std::sync::OnceLock;
use windows::core::w;
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, WPARAM};
use windows::Win32::System::DataExchange::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::*;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::*;

const CF_UNICODETEXT: u32 = 13;
const WAKE: u32 = WM_APP + 2;

struct Worker { tx: Sender<(u64, Value)>, thread: u32 }
static WORKER: OnceLock<Option<Worker>> = OnceLock::new();

fn worker() -> Option<&'static Worker> {
    WORKER.get_or_init(|| {
        let (tx, rx) = channel::<(u64, Value)>();
        let (ready_tx, ready_rx) = channel::<u32>();
        std::thread::Builder::new().name("clipboard".into()).spawn(move || unsafe {
            let instance = GetModuleHandleW(None).ok();
            let window = CreateWindowExW(Default::default(), w!("STATIC"), w!("kite-native clipboard"), Default::default(), 0, 0, 0, 0,
                Some(HWND_MESSAGE), None, instance.map(Into::into), None).ok();
            let _ = ready_tx.send(if window.is_some() { GetCurrentThreadId() } else { 0 });
            let Some(window) = window else { return };
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                if msg.hwnd.is_invalid() && msg.message == WAKE {
                    while let Ok((id, req)) = rx.try_recv() {
                        match set_text(window, req.get("text").and_then(Value::as_str).unwrap_or("")) {
                            Ok(()) => out::reply(id, json!({})),
                            Err(code) => out::fail(id, code),
                        }
                    }
                    continue;
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }).ok()?;
        let thread = ready_rx.recv().ok().filter(|&t| t != 0)?;
        Some(Worker { tx, thread })
    }).as_ref()
}

/// `clipboard-text {text}`: replies once the text is on the clipboard.
pub fn send(id: u64, req: Value) {
    let Some(w) = worker() else { return out::fail(id, "ECLIPBOARD") };
    if w.tx.send((id, req)).is_err() { return out::fail(id, "ECLIPBOARD"); }
    unsafe { let _ = PostThreadMessageW(w.thread, WAKE, WPARAM(0), LPARAM(0)); }
}

unsafe fn global(bytes: &[u8]) -> Result<HANDLE, &'static str> {
    let memory = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)).map_err(|_| "ECLIPBOARD")?;
    let ptr = GlobalLock(memory) as *mut u8;
    if ptr.is_null() { let _ = windows::Win32::Foundation::GlobalFree(Some(memory)); return Err("ECLIPBOARD"); }
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
    let _ = GlobalUnlock(memory);
    Ok(HANDLE(memory.0))
}

fn set_text(window: HWND, text: &str) -> Result<(), &'static str> {
    unsafe {
        // Another app may hold the clipboard for a moment.
        let mut opened = false;
        for _ in 0..20 { if OpenClipboard(Some(window)).is_ok() { opened = true; break; } std::thread::sleep(std::time::Duration::from_millis(10)); }
        if !opened { return Err("EBUSY"); }
        let result = (|| {
            EmptyClipboard().map_err(|_| "ECLIPBOARD")?;
            let utf16: Vec<u8> = text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
            let data = global(&utf16)?;
            SetClipboardData(CF_UNICODETEXT, Some(data)).map_err(|_| "ECLIPBOARD")?;
            // DWORD 0 = no. Monitors skip content that has the exclusion format at all.
            for name in [w!("ExcludeClipboardContentFromMonitorProcessing"), w!("CanIncludeInClipboardHistory"), w!("CanUploadToCloudClipboard")] {
                let format = RegisterClipboardFormatW(name);
                if format != 0 { if let Ok(h) = global(&0u32.to_le_bytes()) { let _ = SetClipboardData(format, Some(h)); } }
            }
            Ok(())
        })();
        let _ = CloseClipboard();
        result
    }
}
