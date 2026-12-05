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

fn encode_png(bgra: &[u8], width: u32, height: u32) -> Vec<u8> {
    let mut rgba = bgra.to_vec();
    for px in rgba.chunks_exact_mut(4) { px.swap(0, 2); px[3] = 255; }
    let mut buf = Vec::with_capacity(bgra.len() / 4);
    let mut enc = png::Encoder::new(&mut buf, width, height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(png::Compression::Fast);
    let mut w = enc.write_header().expect("png header");
    w.write_image_data(&rgba).expect("png data");
    drop(w);
    buf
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
