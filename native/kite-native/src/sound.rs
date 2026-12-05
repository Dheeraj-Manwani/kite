//! Sound cues (earcons) played from the helper, so the listening chirp doesn't wait on the
//! renderer. The tones match src/renderer/voice/earcons.ts: sine notes with a 12 ms exponential
//! attack and an exponential tail, peak 0.05.
//!
//! The output stream is opened once ("sound-warm" or the first cue) and paused between cues, so it
//! costs nothing at idle. When a cue's first samples reach the audio buffer, the helper emits
//!   {"event":"earcon","kind":"listen","keyToBufferMs":21.4}
//! measured from the last key-down the keyboard hook saw.
use crate::{hooks, out};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const PEAK: f32 = 0.05;
struct Note { f: f32, at: f32, len: f32, to: Option<f32> }

fn cue(kind: &str) -> Option<Vec<Note>> {
    let n = |f, at, len, to| Note { f, at, len, to };
    Some(match kind {
        "listen" => vec![n(660.0, 0.0, 0.07, None), n(880.0, 0.075, 0.09, None)],
        "release" => vec![n(620.0, 0.0, 0.14, Some(440.0))],
        "approval" => vec![n(880.0, 0.0, 0.32, None), n(1320.0, 0.09, 0.38, None)],
        _ => return None,
    })
}

fn synth(notes: &[Note], rate: f32) -> Vec<f32> {
    let total = notes.iter().map(|n| n.at + n.len).fold(0.0, f32::max) + 0.02;
    let mut out = vec![0.0f32; (total * rate) as usize];
    for n in notes {
        let (start, end) = ((n.at * rate) as usize, ((n.at + n.len) * rate) as usize);
        let mut phase = 0.0f32;
        for i in start..end.min(out.len()) {
            let t = (i - start) as f32 / rate;
            let f = match n.to { Some(to) => n.f * (to / n.f).powf(t / n.len), None => n.f };
            phase += std::f32::consts::TAU * f / rate;
            let gain = if t < 0.012 { 0.0001 * (PEAK / 0.0001).powf(t / 0.012) }
                       else { PEAK * (0.0001 / PEAK).powf((t - 0.012) / (n.len - 0.012).max(0.001)) };
            out[i] += phase.sin() * gain;
        }
    }
    out
}

struct Shared { queue: VecDeque<f32>, pending: Option<String> }

struct Output { stream: cpal::Stream, rate: f32, channels: usize, shared: Arc<Mutex<Shared>>, broken: Arc<AtomicBool> }

fn open() -> Result<Output, &'static str> {
    let device = cpal::default_host().default_output_device().ok_or("ENOAUDIO")?;
    let supported = device.default_output_config().map_err(|_| "ENOAUDIO")?;
    if supported.sample_format() != cpal::SampleFormat::F32 { return Err("ENOAUDIO"); }
    let config: cpal::StreamConfig = supported.into();
    let (rate, channels) = (config.sample_rate as f32, config.channels as usize);
    let shared = Arc::new(Mutex::new(Shared { queue: VecDeque::new(), pending: None }));
    let broken = Arc::new(AtomicBool::new(false));
    let (s, b) = (shared.clone(), broken.clone());
    let stream = device.build_output_stream(config.clone(), move |data: &mut [f32], _| {
        let mut s = s.lock().unwrap();
        let wrote = !s.queue.is_empty();
        for frame in data.chunks_mut(channels) {
            let v = s.queue.pop_front().unwrap_or(0.0);
            frame.fill(v);
        }
        if wrote {
            if let Some(kind) = s.pending.take() {
                let since = out::now_ms() - hooks::last_key_down_ms();
                out::send(json!({ "event": "earcon", "kind": kind, "keyToBufferMs": (since * 100.0).round() / 100.0 }).to_string());
            }
        }
    }, move |_| b.store(true, Ordering::Relaxed), None).map_err(|_| "ENOAUDIO")?;
    stream.pause().ok();
    Ok(Output { stream, rate, channels, shared, broken })
}

pub struct Worker { tx: Sender<(u64, Value)> }

impl Worker {
    pub fn start() -> Self {
        let (tx, rx) = channel::<(u64, Value)>();
        std::thread::Builder::new().name("sound".into()).spawn(move || {
            let mut output: Option<Output> = None;
            let mut playing_until: Option<std::time::Instant> = None;
            loop {
                let msg = match playing_until {
                    Some(until) => rx.recv_timeout(until.saturating_duration_since(std::time::Instant::now())),
                    None => rx.recv().map_err(|_| std::sync::mpsc::RecvTimeoutError::Disconnected),
                };
                let (id, req) = match msg {
                    Ok(m) => m,
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        // Cue finished: pause so the stream stops waking the CPU.
                        if let Some(o) = &output { o.stream.pause().ok(); }
                        playing_until = None;
                        continue;
                    }
                    Err(_) => break,
                };
                if output.as_ref().is_some_and(|o| o.broken.load(Ordering::Relaxed)) { output = None; } // device changed
                if output.is_none() {
                    match open() { Ok(o) => output = Some(o), Err(code) => { out::fail(id, code); continue; } }
                }
                let o = output.as_ref().unwrap();
                if req.get("op").and_then(Value::as_str) == Some("sound-warm") { out::reply(id, json!({})); continue; }
                let kind = req.get("kind").and_then(Value::as_str).unwrap_or("");
                let Some(notes) = cue(kind) else { out::fail(id, "EARGS"); continue };
                let mono = synth(&notes, o.rate);
                let seconds = mono.len() as f32 / o.rate;
                {
                    let mut s = o.shared.lock().unwrap();
                    s.queue.clear();
                    s.queue.extend(mono.iter().copied());
                    s.pending = Some(kind.to_string());
                }
                let _ = o.channels;
                if o.stream.play().is_err() { output = None; out::fail(id, "ENOAUDIO"); continue; }
                playing_until = Some(std::time::Instant::now() + Duration::from_secs_f32(seconds + 0.15));
                out::reply(id, json!({ "sinceKeyMs": ((out::now_ms() - hooks::last_key_down_ms()) * 100.0).round() / 100.0 }));
            }
        }).expect("sound thread");
        Self { tx }
    }
    pub fn send(&self, id: u64, req: Value) { let _ = self.tx.send((id, req)); }
}
