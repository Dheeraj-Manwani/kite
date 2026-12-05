//! `kite-native --sidecar focus|uia|act`: Kite's UI Automation sidecars, which used to be C# hosted by
//! Windows PowerShell. Same protocol and replies as those scripts: one request at a time on this (MTA) thread,
//! `{"id","ok":true,...}` or `{"id","ok":false,"error":"ECODE"}`. Each runs as its own process so a call stuck in
//! a hung app never blocks capture or the input hooks; Kite kills and restarts it on a timeout.
use crate::{act::Act, focus, out, uia};
use serde_json::{json, Value};
use std::io::BufRead;

pub fn run(mode: &str) {
    uia::com_init();
    // UI Automation is created on first use, so `ping` answers fast.
    let mut guide: Option<uia::Uia> = None;
    let mut agent: Option<Act> = None;
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let req = serde_json::from_str::<Value>(&line).unwrap_or(Value::Null);
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let op = req.get("op").and_then(Value::as_str);
        let result: Result<Value, &str> = match (mode, op) {
            (_, None) => Err(if mode == "focus" { "EFOCUS" } else { "EREQUEST" }),
            (_, Some("ping")) => Ok(json!({ "awareness": "process" })),
            ("focus", Some(op)) => focus::handle(op, &req),
            ("uia", Some("snapshot")) => (|| {
                if guide.is_none() { guide = Some(uia::Uia::new(uia::GUIDE_TYPES)?); }
                let num = |k: &str, d: i64| req.get(k).and_then(Value::as_i64).unwrap_or(d);
                uia::guide_snapshot(guide.as_ref().unwrap(), num("excludePid", 0), num("limit", 800).max(0) as usize, num("hwnd", 0))
            })().map_err(|e| e.0),
            ("act", Some(op)) => (|| {
                if agent.is_none() { agent = Some(Act::new()?); }
                agent.as_mut().unwrap().handle(op, &req)
            })().map_err(|e| e.0),
            _ => Err("EREQUEST"),
        };
        let mut reply = match result { Ok(Value::Object(m)) => m, Ok(_) => Default::default(), Err(code) => {
            let mut m = serde_json::Map::new(); m.insert("ok".into(), false.into()); m.insert("error".into(), code.into()); m
        } };
        reply.entry("ok").or_insert(true.into());
        reply.insert("id".into(), id);
        out::send(Value::Object(reply).to_string());
    }
}
