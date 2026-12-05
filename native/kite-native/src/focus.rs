//! The focus sidecar (was focusScript.ts): remembers which window the user was in and returns to it.
//! Only window identity and focus are read. Paste is a single guarded Ctrl+V, never arbitrary keys.
use crate::win::{self, *};
use serde_json::{json, Value};
use windows::Win32::Foundation::HWND;

const KEYUP: u32 = 0x0002;

fn matches(h: HWND, pid: i64, title: &str, own: i64) -> bool {
    is_window(h) && !is_iconic(h) && pid > 0 && pid != own && pid_of(h) as i64 == pid && win::title(h) == title
}
fn activate(h: HWND, pid: i64, title: &str, own: i64) -> bool {
    if !matches(h, pid, title, own) { return false; }
    let before = root(foreground());
    // An intentional switch to another app wins. Only return from Kite to the remembered window.
    if before != h && pid_of(before) as i64 != own { return false; }
    if before == h { return true; }
    bring_to_front(h);
    root(foreground()) == h && matches(h, pid, title, own)
}

/// Every failure is EFOCUS, as before.
pub fn handle(op: &str, req: &Value) -> Result<Value, &'static str> {
    let num = |k: &str| req.get(k).and_then(Value::as_i64);
    let own = num("excludePid").ok_or("EFOCUS")?;
    if op == "foreground" {
        let h = root(foreground());
        let pid = pid_of(h);
        let target = if h.is_invalid() || pid == 0 || pid as i64 == own || !is_window(h) { Value::Null }
            else { json!({ "hwnd": win::handle(h), "pid": pid, "title": win::title(h), "process": process_name(pid) }) };
        return Ok(json!({ "kite": pid as i64 == own, "target": target }));
    }
    let h = hwnd(num("hwnd").ok_or("EFOCUS")?);
    let pid = num("pid").ok_or("EFOCUS")?;
    let title = req.get("title").and_then(Value::as_str).ok_or("EFOCUS")?;
    match op {
        "validate" => Ok(json!({ "valid": matches(h, pid, title, own) })),
        "restore" => Ok(json!({ "active": activate(h, pid, title, own) })),
        "paste" => {
            let mut active = activate(h, pid, title, own);
            if active {
                active = !modifier_held() && root(foreground()) == h && matches(h, pid, title, own)
                    && send_keys(&[key(0x11, 0, 0), key(0x56, 0, 0), key(0x56, 0, KEYUP), key(0x11, 0, KEYUP)]) == 4;
            }
            Ok(json!({ "active": active }))
        }
        _ => Err("EFOCUS"),
    }
}
