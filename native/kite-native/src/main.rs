//! kite-native: Kite's native helper process.
//!
//! Speaks newline-delimited JSON on stdin/stdout, the same shape as Kite's PowerShell sidecars:
//!   request  {"id": 1, "op": "capture", ...}
//!   reply    {"id": 1, "ok": true, ...}  or  {"id": 1, "ok": false, "error": "ECODE"}
//!   event    {"event": "key", ...}        (no id; pushed by the input hooks)
//! It exits when stdin closes, so it never outlives Kite.
#![windows_subsystem = "windows"]

mod act;
mod capture;
mod clipboard;
mod focus;
mod hooks;
mod mic;
mod out;
mod quiet;
mod sidecar;
mod sound;
mod speech;
mod uia;
mod win;

use serde_json::{json, Value};
use std::io::BufRead;

fn main() {
    out::start();
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::HiDpi::*;
        // Physical pixels everywhere: capture rectangles and hook coordinates match Electron's screenToDip input.
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    // `--sidecar focus|uia|act`: one of the UI Automation sidecars instead of the helper.
    let args: Vec<String> = std::env::args().collect();
    if let Some(i) = args.iter().position(|a| a == "--sidecar") {
        if let Some(mode @ ("focus" | "uia" | "act")) = args.get(i + 1).map(String::as_str) { sidecar::run(mode); }
        return;
    }
    let capture = capture::Worker::start();
    let sound = sound::Worker::start();
    let mic = mic::Worker::start();
    let speech = speech::Worker::start();

    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let Ok(req) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = req.get("id").and_then(Value::as_u64) else { continue };
        let op = req.get("op").and_then(Value::as_str).unwrap_or("");
        match op {
            "ping" => out::reply(id, json!({ "version": env!("CARGO_PKG_VERSION"), "awareness": "permonitorv2", "pid": std::process::id() })),
            // Capture runs on its own thread (it owns the D3D device); it replies when done.
            "capture" | "warm" | "displays" => capture.send(id, req),
            "hooks" => {
                let keyboard = req.get("keyboard").and_then(Value::as_bool).unwrap_or(false);
                let mouse = req.get("mouse").and_then(Value::as_bool).unwrap_or(false);
                match hooks::set(keyboard, mouse) {
                    Ok(()) => out::reply(id, json!({})),
                    Err(code) => out::fail(id, code),
                }
            }
            "earcon" | "sound-warm" => sound.send(id, req),
            "speech-warm" | "speech-start" | "speech-chunk" | "speech-done" | "speech-stop" => speech.send(id, req),
            "mic-warm" | "record-start" | "record-stop" | "record-cancel" => mic.send(id, req),
            "clipboard-text" => clipboard::send(id, req),
            "quiet" => out::reply(id, quiet::read(&req)),
            _ => out::fail(id, "EOP"),
        }
    }
    // stdin closed: Kite is gone. Hooks die with the process.
}
