//! Push-to-talk microphone. Records the default input device, downmixes to mono, resamples to 16 kHz and encodes
//! Ogg/Opus (32 kbps, VoIP) while the user speaks, so the upload is ready the moment the key comes up: about an eighth
//! of the WAV size and half the WebM size, which is what Groq's transcription time follows.
//!
//! The input stream is opened once ("mic-warm" or the first press) and paused between presses, so the microphone is
//! only in use (and Windows only shows it in use) while the key is held. While recording, the helper emits
//!   {"event":"mic-level","take":7,"level":0.42}
//! about 30 times a second for the kite's listening animation.
//!
//! Ops: mic-warm; record-start {take}; record-stop -> {audio: base64 Ogg, peak, durationMs, take}; record-cancel.
use crate::out;
use base64::Engine;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use opus_pure::{Application, OggOpusWriter, OpusEncoder, OpusHead, MAX_PACKET_BYTES};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;

const RATE: u32 = 16_000;
const FRAME: usize = 320; // 20 ms
const BITRATE: i32 = 32_000;
const LEVEL_WINDOW: usize = 512; // 32 ms at 16 kHz

enum Msg { Req(u64, Value), Audio(u64, Vec<f32>) }

/// Windowed-sinc low-pass at the device rate, then linear interpolation down to 16 kHz.
struct Resampler { step: f64, taps: Vec<f32>, buf: Vec<f32>, pos: f64 }

impl Resampler {
    fn new(rate: u32) -> Self {
        let step = rate as f64 / RATE as f64;
        let taps = if step <= 1.0 { vec![1.0] } else {
            let (n, fc) = (63usize, 7_200.0 / rate as f64); // cutoff below 8 kHz Nyquist, in cycles per input sample
            let m = (n - 1) as f64 / 2.0;
            let mut taps: Vec<f32> = (0..n).map(|k| {
                let x = k as f64 - m;
                let sinc = if x == 0.0 { 2.0 * fc } else { (std::f64::consts::TAU * fc * x).sin() / (std::f64::consts::PI * x) };
                let w = 0.42 - 0.5 * (std::f64::consts::TAU * k as f64 / (n - 1) as f64).cos() + 0.08 * (2.0 * std::f64::consts::TAU * k as f64 / (n - 1) as f64).cos();
                (sinc * w) as f32
            }).collect();
            let sum: f32 = taps.iter().sum();
            taps.iter_mut().for_each(|t| *t /= sum);
            taps
        };
        let history = taps.len() - 1;
        Self { step, buf: vec![0.0; history], pos: history as f64, taps }
    }
    fn fir(&self, i: usize) -> f32 { self.taps.iter().enumerate().map(|(k, t)| t * self.buf[i - k]).sum() }
    fn push(&mut self, input: &[f32], out: &mut Vec<f32>) {
        self.buf.extend_from_slice(input);
        loop {
            let i = self.pos.floor() as usize;
            if i + 1 >= self.buf.len() { break; }
            let frac = (self.pos - i as f64) as f32;
            let (a, b) = (self.fir(i), self.fir(i + 1));
            out.push(a + (b - a) * frac);
            self.pos += self.step;
        }
        let keep_from = (self.pos.floor() as usize).saturating_sub(self.taps.len() - 1).min(self.buf.len());
        self.buf.drain(..keep_from);
        self.pos -= keep_from as f64;
    }
}

struct Take {
    id: u64,
    resampler: Resampler,
    encoder: OpusEncoder,
    ogg: OggOpusWriter<Vec<u8>>,
    packet: Vec<u8>,
    pending: Vec<f32>,
    samples: u64,
    level_sum: f32,
    level_count: usize,
    peak: f32,
}

impl Take {
    fn new(id: u64, rate: u32) -> Result<Self, &'static str> {
        let mut encoder = OpusEncoder::new(RATE as i32, 1, Application::Voip).map_err(|_| "EENCODE")?;
        encoder.bitrate_bps = BITRATE;
        let head = OpusHead::for_encoder(&encoder, RATE);
        let ogg = OggOpusWriter::new(Vec::with_capacity(64 * 1024), head).map_err(|_| "EENCODE")?;
        Ok(Self { id, resampler: Resampler::new(rate), encoder, ogg, packet: vec![0; MAX_PACKET_BYTES], pending: Vec::with_capacity(4 * FRAME),
            samples: 0, level_sum: 0.0, level_count: 0, peak: 0.0 })
    }
    fn push(&mut self, mono: &[f32]) -> Result<(), &'static str> {
        let start = self.pending.len();
        self.resampler.push(mono, &mut self.pending);
        for i in start..self.pending.len() {
            let v = self.pending[i];
            self.level_sum += v * v; self.level_count += 1;
            if self.level_count == LEVEL_WINDOW {
                let rms = (self.level_sum / LEVEL_WINDOW as f32).sqrt();
                self.peak = self.peak.max(rms);
                out::send(json!({ "event": "mic-level", "take": self.id, "level": ((rms * 7.0).min(1.0) * 1000.0).round() / 1000.0 }).to_string());
                self.level_sum = 0.0; self.level_count = 0;
            }
        }
        let mut used = 0;
        while self.pending.len() - used >= FRAME {
            self.encode(used)?;
            used += FRAME;
        }
        self.pending.drain(..used);
        Ok(())
    }
    fn encode(&mut self, at: usize) -> Result<(), &'static str> {
        let n = self.encoder.encode(&self.pending[at..at + FRAME], FRAME, &mut self.packet).map_err(|_| "EENCODE")?;
        self.ogg.write_packet(&self.packet[..n]).map_err(|_| "EENCODE")?;
        self.samples += FRAME as u64;
        Ok(())
    }
    fn finish(mut self) -> Result<Value, &'static str> {
        let spoken = self.samples + self.pending.len() as u64;
        // Pad the last partial frame, then one more of silence so the encoder's lookahead is flushed.
        self.pending.resize(2 * FRAME, 0.0);
        self.encode(0)?; self.encode(FRAME)?;
        let ogg = self.ogg.finish().map_err(|_| "EENCODE")?;
        Ok(json!({
            "take": self.id,
            "audio": base64::engine::general_purpose::STANDARD.encode(&ogg),
            "bytes": ogg.len(),
            "peak": (self.peak * 10_000.0).round() / 10_000.0,
            "durationMs": spoken * 1000 / RATE as u64,
        }))
    }
}

struct Input { stream: cpal::Stream, rate: u32, device: Option<cpal::DeviceId>, broken: Arc<AtomicBool> }

/// Whether Windows' privacy settings block desktop apps (or every app) from the microphone.
fn denied() -> bool {
    use windows::core::w;
    use windows::Win32::System::Registry::*;
    let deny = |root: HKEY, path: windows::core::PCWSTR| unsafe {
        let mut buf = [0u16; 16];
        let mut size = std::mem::size_of_val(&buf) as u32;
        RegGetValueW(root, path, w!("Value"), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as *mut _), Some(&mut size)).is_ok()
            && String::from_utf16_lossy(&buf[..(size as usize / 2).saturating_sub(1)]).eq_ignore_ascii_case("Deny")
    };
    let store = w!("Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone");
    let desktop = w!("Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone\\NonPackaged");
    deny(HKEY_LOCAL_MACHINE, store) || deny(HKEY_CURRENT_USER, store) || deny(HKEY_CURRENT_USER, desktop)
}

fn build<T>(device: &cpal::Device, config: cpal::StreamConfig, tx: Sender<Msg>, take: Arc<AtomicU64>, broken: Arc<AtomicBool>) -> Result<cpal::Stream, cpal::Error>
where T: SizedSample + Send + 'static, f32: FromSample<T> {
    let channels = config.channels.max(1) as usize;
    device.build_input_stream(config, move |data: &[T], _| {
        let id = take.load(Ordering::Relaxed);
        if id == 0 { return; }
        let scale = 1.0 / channels as f32;
        let mono: Vec<f32> = data.chunks(channels).map(|frame| frame.iter().map(|&s| f32::from_sample_(s)).sum::<f32>() * scale).collect();
        let _ = tx.send(Msg::Audio(id, mono));
    }, move |_| broken.store(true, Ordering::Relaxed), None)
}

fn open(tx: &Sender<Msg>, take: &Arc<AtomicU64>) -> Result<Input, &'static str> {
    let fail = |e: Option<cpal::Error>| if denied() || e.is_some_and(|e| e.kind() == cpal::ErrorKind::PermissionDenied) { "EDENIED" } else { "ENOMIC" };
    let device = cpal::default_host().default_input_device().ok_or_else(|| fail(None))?;
    let supported = device.default_input_config().map_err(|e| fail(Some(e)))?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let broken = Arc::new(AtomicBool::new(false));
    let (tx, take2, b) = (tx.clone(), take.clone(), broken.clone());
    let stream = match format {
        cpal::SampleFormat::F32 => build::<f32>(&device, config.clone(), tx, take2, b),
        cpal::SampleFormat::I16 => build::<i16>(&device, config.clone(), tx, take2, b),
        cpal::SampleFormat::I32 => build::<i32>(&device, config.clone(), tx, take2, b),
        _ => return Err("ENOMIC"),
    }.map_err(|e| fail(Some(e)))?;
    stream.pause().ok();
    Ok(Input { stream, rate: config.sample_rate, device: device.id().ok(), broken })
}

pub struct Worker { tx: Sender<Msg> }

impl Worker {
    pub fn start() -> Self {
        let (tx, rx) = channel::<Msg>();
        let own = tx.clone();
        std::thread::Builder::new().name("mic".into()).spawn(move || {
            let recording = Arc::new(AtomicU64::new(0));
            let mut input: Option<Input> = None;
            let mut take: Option<Take> = None;
            let stop = |input: &Option<Input>, recording: &AtomicU64| {
                recording.store(0, Ordering::Relaxed);
                if let Some(i) = input { i.stream.pause().ok(); }
            };
            for msg in rx {
                let (id, req) = match msg {
                    Msg::Audio(owner, mono) => {
                        if let Some(t) = take.as_mut().filter(|t| t.id == owner) {
                            if t.push(&mono).is_err() { take = None; stop(&input, &recording); }
                        }
                        continue;
                    }
                    Msg::Req(id, req) => (id, req),
                };
                match req.get("op").and_then(Value::as_str).unwrap_or("") {
                    op @ ("mic-warm" | "record-start") => {
                        let started = out::now_ms();
                        take = None; stop(&input, &recording);
                        // A device that failed, or a new default microphone, means a new stream.
                        let stale = input.as_ref().is_some_and(|i| i.broken.load(Ordering::Relaxed)
                            || (op == "record-start" && cpal::default_host().default_input_device().and_then(|d| d.id().ok()) != i.device));
                        if stale { input = None; }
                        if input.is_none() {
                            match open(&own, &recording) { Ok(i) => input = Some(i), Err(code) => { out::fail(id, code); continue; } }
                        }
                        let i = input.as_ref().unwrap();
                        if op == "mic-warm" { out::reply(id, json!({ "rate": i.rate, "warmMs": (out::now_ms() - started).round() })); continue; }
                        let Some(owner) = req.get("take").and_then(Value::as_u64).filter(|&t| t != 0) else { out::fail(id, "EARGS"); continue };
                        match Take::new(owner, i.rate) {
                            Ok(t) => take = Some(t),
                            Err(code) => { out::fail(id, code); continue; }
                        }
                        recording.store(owner, Ordering::Relaxed);
                        if i.stream.play().is_err() { take = None; recording.store(0, Ordering::Relaxed); input = None; out::fail(id, "ENOMIC"); continue; }
                        out::reply(id, json!({ "startMs": ((out::now_ms() - started) * 10.0).round() / 10.0 }));
                    }
                    "record-stop" => {
                        stop(&input, &recording);
                        // Audio already queued ahead of this request belongs to the take; anything after it is dropped.
                        match take.take() {
                            Some(t) => {
                                let started = out::now_ms();
                                match t.finish() {
                                    Ok(mut v) => { v["finishMs"] = json!(((out::now_ms() - started) * 10.0).round() / 10.0); out::reply(id, v) }
                                    Err(code) => out::fail(id, code),
                                }
                            }
                            None => out::fail(id, "EIDLE"),
                        }
                    }
                    "record-cancel" => { take = None; stop(&input, &recording); out::reply(id, json!({})); }
                    _ => out::fail(id, "EOP"),
                }
            }
        }).expect("mic thread");
        Self { tx }
    }
    pub fn send(&self, id: u64, req: Value) { let _ = self.tx.send(Msg::Req(id, req)); }
}
