//! One writer thread owns stdout, so replies and hook events never interleave mid-line,
//! and a hook callback never blocks on a slow pipe.
use serde_json::{Map, Value};
use std::io::Write;
use std::sync::mpsc::{channel, Sender};
use std::sync::OnceLock;
use std::time::Instant;

static TX: OnceLock<Sender<String>> = OnceLock::new();
static EPOCH: OnceLock<Instant> = OnceLock::new();

pub fn start() {
    EPOCH.get_or_init(Instant::now);
    let (tx, rx) = channel::<String>();
    TX.set(tx).ok();
    std::thread::Builder::new().name("out".into()).spawn(move || {
        let stdout = std::io::stdout();
        let mut lock = stdout.lock();
        for mut line in rx {
            line.push('\n');
            if lock.write_all(line.as_bytes()).and_then(|_| lock.flush()).is_err() {
                std::process::exit(0); // Kite closed the pipe
            }
        }
    }).expect("out thread");
}

/// Milliseconds since the helper started, on one monotonic clock shared by every thread.
pub fn now_ms() -> f64 { EPOCH.get().map(|e| e.elapsed().as_secs_f64() * 1000.0).unwrap_or(0.0) }

pub fn send(line: String) { if let Some(tx) = TX.get() { let _ = tx.send(line); } }

pub fn reply(id: u64, value: Value) {
    let mut map = match value { Value::Object(m) => m, _ => Map::new() };
    map.insert("id".into(), id.into());
    map.insert("ok".into(), true.into());
    send(Value::Object(map).to_string());
}

pub fn fail(id: u64, code: &str) { send(format!(r#"{{"id":{id},"ok":false,"error":"{code}"}}"#)); }
