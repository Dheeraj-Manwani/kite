//! Screen capture with DXGI Desktop Duplication, kept warm.
//!
//! One duplication per display, created on first use and kept alive, with no polling loop (zero idle
//! cost). A request takes the newest accumulated desktop image with AcquireNextFrame(0), or reuses
//! the GPU copy of the last image when nothing changed since. Each display is duplicated on a D3D
//! device of the adapter that drives it, so hybrid-GPU laptops work.
//!
//! Errors Kite can fall back on (to Electron's desktopCapturer): ENODISPLAY, EROTATED, ESECURE,
//! EUNSUPPORTED, ECAPTURE.
use crate::out;
use base64::Engine;
use serde_json::{json, Value};
use std::sync::mpsc::{channel, Sender};
use std::time::Instant;

pub struct Worker { tx: Sender<(u64, Value)> }

impl Worker {
    pub fn start() -> Self {
        let (tx, rx) = channel::<(u64, Value)>();
        std::thread::Builder::new().name("capture".into()).spawn(move || {
            #[cfg(windows)]
            let mut state = imp::State::default();
            for (id, req) in rx {
                #[cfg(windows)]
                {
                    let op = req.get("op").and_then(Value::as_str).unwrap_or("");
                    let rect = req.get("rect").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_i64).map(|v| v as i32).collect::<Vec<_>>());
                    let rect = rect.filter(|r| r.len() == 4).map(|r| [r[0], r[1], r[2], r[3]]);
                    match (op, rect) {
                        ("warm", r) => match state.warm(r) { Ok(()) => out::reply(id, json!({})), Err(code) => out::fail(id, code) },
                        ("displays", _) => match state.displays() { Ok(list) => out::reply(id, json!({ "displays": list })), Err(code) => out::fail(id, code) },
                        ("capture", Some(r)) => match state.capture(r) {
                            Ok(shot) => out::reply(id, shot),
                            Err(code) => out::fail(id, code),
                        },
                        _ => out::fail(id, "EARGS"),
                    }
                }
                #[cfg(not(windows))]
                { let _ = req; out::fail(id, "EUNSUPPORTED"); }
            }
        }).expect("capture thread");
        Self { tx }
    }
    pub fn send(&self, id: u64, req: Value) { let _ = self.tx.send((id, req)); }
}

/// RGB PNG, encoded on several cores: the image is cut into bands of rows, each band is filtered (Up) and deflated on
/// its own thread, and the raw deflate streams are joined with sync flushes into one zlib stream (as pigz does).
/// About twice as fast as one-core encoding of the same screen, and 25-45% smaller than the RGBA it replaced.
fn encode_png(bgra: &[u8], width: u32, height: u32) -> Vec<u8> {
    const LEVEL: u32 = 2;
    let (w, h) = (width as usize, height as usize);
    let stride = w * 3 + 1;
    let bands = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8).min(h.max(1));
    let rows_per = h.div_ceil(bands);
    let rgb_row = |y: usize, out: &mut [u8]| {
        for (dst, src) in out.chunks_exact_mut(3).zip(bgra[y * w * 4..(y + 1) * w * 4].chunks_exact(4)) { dst[0] = src[2]; dst[1] = src[1]; dst[2] = src[0]; }
    };
    let parts: Vec<(Vec<u8>, u32, u64)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..bands).map(|band| scope.spawn(move || {
            let (r0, r1) = (band * rows_per, ((band + 1) * rows_per).min(h));
            if r0 >= r1 { return (Vec::new(), 1, 0); }
            let mut raw = vec![0u8; (r1 - r0) * stride];
            let (mut prev, mut cur) = (vec![0u8; w * 3], vec![0u8; w * 3]);
            if r0 > 0 { rgb_row(r0 - 1, &mut prev); }
            for (i, y) in (r0..r1).enumerate() {
                rgb_row(y, &mut cur);
                let row = &mut raw[i * stride..(i + 1) * stride];
                row[0] = 2; // Up
                for ((d, c), p) in row[1..].iter_mut().zip(&cur).zip(&prev) { *d = c.wrapping_sub(*p); }
                std::mem::swap(&mut prev, &mut cur);
            }
            let mut adler = simd_adler32::Adler32::new();
            adler.write(&raw);
            let last = r1 == h;
            let flush = if last { flate2::FlushCompress::Finish } else { flate2::FlushCompress::Sync };
            let mut z = flate2::Compress::new(flate2::Compression::new(LEVEL), false);
            let mut out = Vec::with_capacity(raw.len() / 2 + 4096);
            loop {
                out.reserve(raw.len() / 4 + 4096);
                let consumed = z.total_in() as usize;
                let status = z.compress_vec(&raw[consumed..], &mut out, flush).expect("deflate");
                // Done once the stream ends (last band) or all input is in and the flush fit in the buffer.
                if status == flate2::Status::StreamEnd || (!last && z.total_in() as usize == raw.len() && out.len() < out.capacity()) { break; }
            }
            (out, adler.finish(), raw.len() as u64)
        })).collect();
        handles.into_iter().map(|t| t.join().expect("png band")).collect()
    });
    let mut zlib = Vec::with_capacity(parts.iter().map(|p| p.0.len()).sum::<usize>() + 6);
    zlib.extend_from_slice(&[0x78, 0x01]);
    let mut adler = 1u32;
    for (data, sum, len) in &parts { zlib.extend_from_slice(data); if *len > 0 { adler = adler_combine(adler, *sum, *len); } }
    zlib.extend_from_slice(&adler.to_be_bytes());
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes()); ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]); // 8-bit RGB, deflate, adaptive filtering, no interlace
    png_chunk(&mut png, b"IHDR", &ihdr);
    for part in zlib.chunks(1 << 20) { png_chunk(&mut png, b"IDAT", part); }
    png_chunk(&mut png, b"IEND", &[]);
    png
}

fn png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let mut crc = crc32fast::Hasher::new();
    crc.update(kind); crc.update(data);
    out.extend_from_slice(kind); out.extend_from_slice(data);
    out.extend_from_slice(&crc.finalize().to_be_bytes());
}

/// zlib's adler32_combine: the checksum of A followed by B, from both checksums and B's length.
fn adler_combine(a: u32, b: u32, len_b: u64) -> u32 {
    const BASE: u64 = 65521;
    let rem = len_b % BASE;
    let mut sum1 = (a & 0xffff) as u64;
    let mut sum2 = (rem * sum1) % BASE;
    sum1 += (b & 0xffff) as u64 + BASE - 1;
    sum2 += ((a >> 16) & 0xffff) as u64 + ((b >> 16) & 0xffff) as u64 + BASE - rem;
    if sum1 >= BASE { sum1 -= BASE; }
    if sum1 >= BASE { sum1 -= BASE; }
    if sum2 >= BASE << 1 { sum2 -= BASE << 1; }
    if sum2 >= BASE { sum2 -= BASE; }
    ((sum2 << 16) | sum1) as u32
}

#[cfg(test)]
mod tests {
    #[test]
    fn png_round_trips_losslessly() {
        let (w, h) = (257u32, 61u32);
        let mut bgra = vec![0u8; (w * h * 4) as usize];
        let mut seed = 7u32;
        for px in bgra.chunks_exact_mut(4) { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; px[0] = seed as u8; px[1] = (seed >> 8) as u8; px[2] = (seed >> 16) as u8; px[3] = 255; }
        let png_bytes = super::encode_png(&bgra, w, h);
        let mut reader = png::Decoder::new(std::io::Cursor::new(png_bytes)).read_info().unwrap();
        let mut rgb = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut rgb).unwrap();
        for (p, q) in rgb.chunks_exact(3).zip(bgra.chunks_exact(4)) { assert_eq!(p, &[q[2], q[1], q[0]]); }
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::core::Interface;
    use windows::Win32::Foundation::{E_ACCESSDENIED, HMODULE, RECT};
    use windows::Win32::Graphics::Direct3D::*;
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::*;

    struct Output {
        rect: RECT,
        device: ID3D11Device,
        ctx: ID3D11DeviceContext,
        output: IDXGIOutput1,
        dup: Option<IDXGIOutputDuplication>,
        cached: Option<ID3D11Texture2D>,
        staging: Option<ID3D11Texture2D>,
        has_image: bool,
        width: u32,
        height: u32,
    }

    #[derive(Default)]
    pub struct State { outputs: Vec<Output> }

    fn code(e: &windows::core::Error) -> &'static str {
        let c = e.code();
        if c == E_ACCESSDENIED { "ESECURE" } // secure desktop: UAC prompt, lock screen
        else if c == DXGI_ERROR_UNSUPPORTED || c == DXGI_ERROR_NOT_CURRENTLY_AVAILABLE { "EUNSUPPORTED" }
        else { "ECAPTURE" }
    }

    fn enumerate() -> windows::core::Result<Vec<Output>> {
        let mut found = vec![];
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
            let mut i = 0;
            while let Ok(adapter) = factory.EnumAdapters1(i) {
                i += 1;
                let mut device: Option<(ID3D11Device, ID3D11DeviceContext)> = None;
                let mut j = 0;
                while let Ok(output) = adapter.EnumOutputs(j) {
                    j += 1;
                    let desc = output.GetDesc()?;
                    if !desc.AttachedToDesktop.as_bool() { continue; }
                    if device.is_none() {
                        let (mut d, mut c) = (None, None);
                        D3D11CreateDevice(&adapter, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                            Some(&[D3D_FEATURE_LEVEL_11_0]), D3D11_SDK_VERSION, Some(&mut d), None, Some(&mut c))?;
                        device = Some((d.unwrap(), c.unwrap()));
                    }
                    let (d, c) = device.clone().unwrap();
                    found.push(Output { rect: desc.DesktopCoordinates, device: d, ctx: c, output: output.cast()?, dup: None,
                        cached: None, staging: None, has_image: false, width: 0, height: 0 });
                }
            }
        }
        Ok(found)
    }

    fn matches(r: &RECT, want: [i32; 4]) -> bool {
        let [x, y, w, h] = want;
        (r.left - x).abs() <= 2 && (r.top - y).abs() <= 2 && (r.right - r.left - w).abs() <= 2 && (r.bottom - r.top - h).abs() <= 2
    }

    impl Output {
        fn ensure_dup(&mut self) -> windows::core::Result<()> {
            if self.dup.is_none() {
                let dup = unsafe { self.output.DuplicateOutput(&self.device)? };
                let desc = unsafe { dup.GetDesc() };
                if desc.Rotation != windows::Win32::Graphics::Dxgi::Common::DXGI_MODE_ROTATION_IDENTITY
                    && desc.Rotation != windows::Win32::Graphics::Dxgi::Common::DXGI_MODE_ROTATION_UNSPECIFIED {
                    return Err(windows::core::Error::from(DXGI_ERROR_UNSUPPORTED)); // rotated displays: desktopCapturer handles them
                }
                self.dup = Some(dup);
                self.cached = None;
                self.has_image = false;
            }
            Ok(())
        }

        fn textures(&mut self, src: &ID3D11Texture2D) -> windows::core::Result<()> {
            if self.cached.is_some() { return Ok(()); }
            unsafe {
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                src.GetDesc(&mut desc);
                self.width = desc.Width;
                self.height = desc.Height;
                desc.MipLevels = 1; desc.ArraySize = 1; desc.BindFlags = 0; desc.MiscFlags = 0; desc.CPUAccessFlags = 0;
                desc.Usage = D3D11_USAGE_DEFAULT;
                let mut cached = None;
                self.device.CreateTexture2D(&desc, None, Some(&mut cached))?;
                desc.Usage = D3D11_USAGE_STAGING;
                desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
                let mut staging = None;
                self.device.CreateTexture2D(&desc, None, Some(&mut staging))?;
                self.cached = cached;
                self.staging = staging;
            }
            Ok(())
        }

        /// Bring the cached copy up to date. A frame with LastPresentTime == 0 only moved the pointer
        /// (its texture can even be black), so only frames with a present time replace the copy.
        fn refresh(&mut self) -> windows::core::Result<bool> {
            self.ensure_dup()?;
            let mut fresh = false;
            let mut tries = 0;
            loop {
                let dup = self.dup.clone().unwrap();
                let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
                let mut resource = None;
                let timeout = if self.has_image { 0 } else { 250 };
                match unsafe { dup.AcquireNextFrame(timeout, &mut info, &mut resource) } {
                    Ok(()) => {
                        if info.LastPresentTime != 0 {
                            let tex: ID3D11Texture2D = resource.unwrap().cast()?;
                            self.textures(&tex)?;
                            unsafe { self.ctx.CopyResource(self.cached.as_ref().unwrap(), &tex) };
                            self.has_image = true;
                            fresh = true;
                        }
                        unsafe { dup.ReleaseFrame()? };
                    }
                    Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {}
                    Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST || e.code() == DXGI_ERROR_INVALID_CALL => {
                        // Mode change, desktop switch or full-screen app: start a new duplication.
                        self.dup = None;
                        self.ensure_dup()?;
                    }
                    Err(e) => return Err(e),
                }
                if self.has_image { return Ok(fresh); }
                tries += 1;
                if tries > 12 { return Err(windows::core::Error::from(DXGI_ERROR_WAIT_TIMEOUT)); }
            }
        }

        fn read(&mut self) -> windows::core::Result<Vec<u8>> {
            unsafe {
                let staging = self.staging.as_ref().unwrap();
                self.ctx.CopyResource(staging, self.cached.as_ref().unwrap());
                let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                self.ctx.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
                let (w, h, pitch) = (self.width as usize, self.height as usize, mapped.RowPitch as usize);
                let src = std::slice::from_raw_parts(mapped.pData as *const u8, pitch * h);
                let mut bgra = vec![0u8; w * h * 4];
                for y in 0..h { bgra[y * w * 4..][..w * 4].copy_from_slice(&src[y * pitch..][..w * 4]); }
                self.ctx.Unmap(staging, 0);
                Ok(bgra)
            }
        }
    }

    impl State {
        fn find(&mut self, rect: [i32; 4]) -> Result<usize, &'static str> {
            if let Some(i) = self.outputs.iter().position(|o| matches(&o.rect, rect)) { return Ok(i); }
            // Displays changed (plugged, unplugged, rearranged): enumerate again once.
            self.outputs = enumerate().map_err(|e| code(&e))?;
            self.outputs.iter().position(|o| matches(&o.rect, rect)).ok_or("ENODISPLAY")
        }

        /// Physical desktop rectangles of the attached displays, as [x, y, width, height].
        pub fn displays(&mut self) -> Result<Vec<[i32; 4]>, &'static str> {
            self.outputs = enumerate().map_err(|e| code(&e))?;
            Ok(self.outputs.iter().map(|o| [o.rect.left, o.rect.top, o.rect.right - o.rect.left, o.rect.bottom - o.rect.top]).collect())
        }

        pub fn warm(&mut self, rect: Option<[i32; 4]>) -> Result<(), &'static str> {
            if self.outputs.is_empty() { self.outputs = enumerate().map_err(|e| code(&e))?; }
            let picks: Vec<usize> = match rect { Some(r) => vec![self.find(r)?], None => (0..self.outputs.len()).collect() };
            for i in picks { self.outputs[i].refresh().map_err(|e| code(&e))?; }
            Ok(())
        }

        pub fn capture(&mut self, rect: [i32; 4]) -> Result<Value, &'static str> {
            let t0 = Instant::now();
            let i = self.find(rect)?;
            let o = &mut self.outputs[i];
            let fresh = match o.refresh() {
                Ok(f) => f,
                Err(_) => { o.dup = None; o.refresh().map_err(|e| code(&e))? } // one retry on a new duplication
            };
            let bgra = o.read().map_err(|e| code(&e))?;
            let (w, h) = (o.width, o.height);
            let t1 = Instant::now();
            let png = encode_png(&bgra, w, h);
            let t2 = Instant::now();
            let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
            let ms = |a: Instant, b: Instant| ((b - a).as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
            Ok(json!({ "png": b64, "width": w, "height": h, "fresh": fresh, "frameMs": ms(t0, t1), "encodeMs": ms(t1, t2), "totalMs": ms(t0, Instant::now()) }))
        }
    }
}
