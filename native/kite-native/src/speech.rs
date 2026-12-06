//! Spoken answers (Cartesia's 44.1 kHz mono f32), played from the helper instead of the renderer's Web Audio.
//! Audio starts once 30 ms is queued rather than behind the renderer's fixed 100 ms lead; Windows' own resampler
//! converts to the device rate. While a stream plays, the helper emits about 30 times a second
//!   {"event":"speech","stream":3,"state":"playing","elapsed":1.234,"played":1.6,"level":0.41}
//! where `elapsed` is the audio heard so far (the device latency taken off), and once each "started" and "ended".
//! These drive the kite's mouth and the word-by-word reveal. The output stream pauses when nothing plays.
//!
//! Ops: speech-warm (open the output, paused); speech-start {stream}; speech-chunk {stream, audio: base64 f32le}; speech-done {stream}; speech-stop {stream?}.
use crate::out;
use base64::Engine;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const RATE: f64 = 44_100.0;
const LEAD: usize = 1_323; // 30 ms
const REPORT_EVERY: f64 = 0.033;

#[derive(Default)]
struct State {
    stream: u64,
    queue: VecDeque<f32>,
    flowing: bool,
    done: bool,
    /// Device frames written since the stream began flowing, and real samples among them.
    frames: u64,
    played: u64,
    /// (device frame, real samples played) at the start of each recent callback: maps what's audible to the answer.
    marks: VecDeque<(u64, u64)>,
    started: bool,
    ended: bool,
    reported_at: f64,
    level_sum: f32,
    level_count: u32,
    level: f32,
}

impl State {
    fn reset(&mut self, stream: u64) { *self = State { stream, ..State::default() }; }
    /// Real samples heard by now, given the frames still between the callback and the speaker.
    fn heard(&self, latency_frames: f64) -> f64 {
        let audible = self.frames as f64 - latency_frames;
        let mut heard = 0.0;
        for (i, &(frame, played)) in self.marks.iter().enumerate() {
            if (frame as f64) > audible { break; }
            let next = self.marks.get(i + 1).copied().unwrap_or((self.frames, self.played));
            heard = played as f64 + (audible - frame as f64).min((next.1 - played) as f64);
        }
        heard
    }
}

struct Output { stream: cpal::Stream, state: Arc<Mutex<State>>, broken: Arc<AtomicBool> }

fn open() -> Result<Output, &'static str> {
    let device = cpal::default_host().default_output_device().ok_or("ENOAUDIO")?;
    let channels = device.default_output_config().map_err(|_| "ENOAUDIO")?.channels().max(1);
    // Shared-mode WASAPI converts 44.1 kHz to the device's own rate (cpal sets AUTOCONVERTPCM for output).
    let config = cpal::StreamConfig { channels, sample_rate: RATE as u32, buffer_size: cpal::BufferSize::Default };
    let state = Arc::new(Mutex::new(State::default()));
    let broken = Arc::new(AtomicBool::new(false));
    let (s, b) = (state.clone(), broken.clone());
    let channels = channels as usize;
    let stream = device.build_output_stream(config, move |data: &mut [f32], info: &cpal::OutputCallbackInfo| {
        let ts = info.timestamp();
        let latency = ts.playback.saturating_duration_since(ts.callback).as_secs_f64() * RATE;
        let mut s = s.lock().unwrap();
        if s.stream == 0 || s.ended { data.fill(0.0); return; }
        if !s.flowing {
            if s.done && s.queue.is_empty() { // an answer with no audio
                s.ended = true; data.fill(0.0);
                out::send(json!({ "event": "speech", "stream": s.stream, "state": "ended", "elapsed": 0, "played": 0, "level": 0 }).to_string());
                return;
            }
            if s.queue.len() < LEAD && !s.done { data.fill(0.0); return; }
            s.flowing = true;
        }
        let mark = (s.frames, s.played);
        s.marks.push_back(mark);
        while s.marks.len() > 200 { s.marks.pop_front(); }
        for frame in data.chunks_mut(channels) {
            let v = match s.queue.pop_front() { Some(v) => { s.played += 1; s.level_sum += v * v; s.level_count += 1; v } None => 0.0 };
            frame.fill(v);
            s.frames += 1;
        }
        if s.level_count >= 1_024 { s.level = ((s.level_sum / s.level_count as f32).sqrt() * 7.0).min(1.0); s.level_sum = 0.0; s.level_count = 0; }
        // What is audible now: the samples written before this callback, minus the frames still in the pipeline.
        let frames_now = s.frames;
        s.frames = mark.0;
        let heard = s.heard(latency);
        s.frames = frames_now;
        let (stream, elapsed, played) = (s.stream, heard / RATE, s.played as f64 / RATE);
        let send = |state: &str, level: f32| out::send(json!({ "event": "speech", "stream": stream, "state": state,
            "elapsed": (elapsed * 1000.0).round() / 1000.0, "played": (played * 1000.0).round() / 1000.0, "level": (level * 1000.0).round() / 1000.0 }).to_string());
        if !s.started && heard > 0.0 { s.started = true; send("started", s.level); }
        if s.done && s.queue.is_empty() && heard >= s.played as f64 { s.ended = true; send("ended", 0.0); return; }
        if elapsed - s.reported_at >= REPORT_EVERY || elapsed < s.reported_at { s.reported_at = elapsed; send("playing", s.level); }
    }, move |_| b.store(true, Ordering::Relaxed), None).map_err(|_| "ENOAUDIO")?;
    stream.pause().ok();
    Ok(Output { stream, state, broken })
}

pub struct Worker { tx: Sender<(u64, Value)> }

impl Worker {
    pub fn start() -> Self {
        let (tx, rx) = channel::<(u64, Value)>();
        std::thread::Builder::new().name("speech".into()).spawn(move || {
            let mut output: Option<Output> = None;
            let mut running = false;
            loop {
                let (id, req) = match rx.recv_timeout(Duration::from_millis(250)) {
                    Ok(m) => m,
                    Err(RecvTimeoutError::Timeout) => {
                        // Nothing left to play: pause so the stream stops waking the CPU.
                        if running { if let Some(o) = &output { let s = o.state.lock().unwrap(); if s.ended || s.stream == 0 { drop(s); o.stream.pause().ok(); running = false; } } }
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                };
                let stream = req.get("stream").and_then(Value::as_u64).unwrap_or(0);
                let op = req.get("op").and_then(Value::as_str).unwrap_or("");
                match op {
                    "speech-warm" | "speech-start" => {
                        if op == "speech-start" && stream == 0 { out::fail(id, "EARGS"); continue; }
                        if output.as_ref().is_some_and(|o| o.broken.load(Ordering::Relaxed)) { output = None; running = false; } // device changed
                        if output.is_none() { match open() { Ok(o) => output = Some(o), Err(code) => { out::fail(id, code); continue; } } }
                        let o = output.as_ref().unwrap();
                        if op == "speech-warm" { out::reply(id, json!({})); continue; }
                        o.state.lock().unwrap().reset(stream);
                        if o.stream.play().is_err() { output = None; running = false; out::fail(id, "ENOAUDIO"); continue; }
                        running = true;
                        out::reply(id, json!({}));
                    }
                    op @ ("speech-chunk" | "speech-done") => {
                        let Some(o) = output.as_ref() else { out::fail(id, "EIDLE"); continue };
                        let mut s = o.state.lock().unwrap();
                        if s.stream != stream || s.ended { drop(s); out::fail(id, "EIDLE"); continue; }
                        if op == "speech-done" { s.done = true; drop(s); out::reply(id, json!({})); continue; }
                        let bytes = req.get("audio").and_then(Value::as_str).and_then(|a| base64::engine::general_purpose::STANDARD.decode(a).ok());
                        match bytes {
                            Some(b) if !b.is_empty() && b.len() % 4 == 0 => {
                                s.queue.extend(b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])));
                                drop(s); out::reply(id, json!({}));
                            }
                            _ => { drop(s); out::fail(id, "EARGS"); }
                        }
                    }
                    "speech-stop" => {
                        if let Some(o) = output.as_ref() {
                            let mut s = o.state.lock().unwrap();
                            if stream == 0 || s.stream == stream { s.reset(0); drop(s); o.stream.pause().ok(); running = false; }
                        }
                        out::reply(id, json!({}));
                    }
                    _ => out::fail(id, "EOP"),
                }
            }
        }).expect("speech thread");
        Self { tx }
    }
    pub fn send(&self, id: u64, req: Value) { let _ = self.tx.send((id, req)); }
}
