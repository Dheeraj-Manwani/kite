//! Spike 3: Desktop Duplication kept warm; hotkey-to-frame time.
//!
//! The duplication object is created once and kept alive. There is no polling loop, so it costs
//! nothing at idle: on each request we take the newest accumulated frame with AcquireNextFrame(0),
//! or reuse our GPU copy of the last one when the screen has not changed since.
//!
//!   spike-capture.exe [--runs 50] [--gap-ms 200] [--save out.png]
//! Prints one JSON object with timings in milliseconds.
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::*;

struct Capturer {
    device: ID3D11Device,
    ctx: ID3D11DeviceContext,
    output: IDXGIOutput1,
    dup: IDXGIOutputDuplication,
    cached: Option<ID3D11Texture2D>,
    staging: Option<ID3D11Texture2D>,
    has_image: bool,
    width: u32,
    height: u32,
}

struct Frame {
    bgra: Vec<u8>,
    width: u32,
    height: u32,
    fresh: bool,
}

impl Capturer {
    fn new() -> windows::core::Result<Self> {
        unsafe {
            let mut device = None;
            let mut ctx = None;
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(&[D3D_FEATURE_LEVEL_11_0]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut ctx),
            )?;
            let device = device.unwrap();
            let ctx = ctx.unwrap();
            let adapter = device.cast::<IDXGIDevice>()?.GetAdapter()?;
            let output: IDXGIOutput1 = adapter.EnumOutputs(0)?.cast()?;
            let dup = output.DuplicateOutput(&device)?;
            let desc = dup.GetDesc();
            Ok(Self { device, ctx, output, dup, cached: None, staging: None, has_image: false, width: desc.ModeDesc.Width, height: desc.ModeDesc.Height })
        }
    }

    fn recreate(&mut self) -> windows::core::Result<()> {
        unsafe { self.dup = self.output.DuplicateOutput(&self.device)?; }
        self.cached = None;
        self.has_image = false;
        Ok(())
    }

    fn textures(&mut self, src: &ID3D11Texture2D) -> windows::core::Result<()> {
        if self.cached.is_some() { return Ok(()); }
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            src.GetDesc(&mut desc);
            self.width = desc.Width;
            self.height = desc.Height;
            desc.MipLevels = 1;
            desc.ArraySize = 1;
            desc.BindFlags = 0;
            desc.MiscFlags = 0;
            desc.CPUAccessFlags = 0;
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

    /// The newest desktop image as tightly packed BGRA.
    fn grab(&mut self) -> windows::core::Result<Frame> {
        let mut fresh = false;
        unsafe {
            // Take the newest accumulated update. A frame with LastPresentTime == 0 is a pointer-only
            // update whose texture holds no new desktop image (the first one can even be black), so
            // only frames with a present time replace the cached copy. A timeout means nothing changed.
            let mut tries = 0;
            loop {
                let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
                let mut resource = None;
                let timeout = if self.has_image { 0 } else { 250 };
                match self.dup.AcquireNextFrame(timeout, &mut info, &mut resource) {
                    Ok(()) => {
                        if info.LastPresentTime != 0 {
                            let tex: ID3D11Texture2D = resource.unwrap().cast()?;
                            self.textures(&tex)?;
                            self.ctx.CopyResource(self.cached.as_ref().unwrap(), &tex);
                            self.has_image = true;
                            fresh = true;
                        }
                        self.dup.ReleaseFrame()?;
                    }
                    Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {}
                    Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => {
                        self.recreate()?;
                        return self.grab();
                    }
                    Err(e) => return Err(e),
                }
                if self.has_image { break; }
                tries += 1;
                if tries > 40 { return Err(DXGI_ERROR_WAIT_TIMEOUT.into()); }
            }
            let staging = self.staging.as_ref().unwrap();
            self.ctx.CopyResource(staging, self.cached.as_ref().unwrap());
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.ctx.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let (w, h) = (self.width as usize, self.height as usize);
            let mut bgra = vec![0u8; w * h * 4];
            let src = std::slice::from_raw_parts(mapped.pData as *const u8, mapped.RowPitch as usize * h);
            for y in 0..h {
                let row = &src[y * mapped.RowPitch as usize..][..w * 4];
                bgra[y * w * 4..][..w * 4].copy_from_slice(row);
            }
            self.ctx.Unmap(staging, 0);
            Ok(Frame { bgra, width: self.width, height: self.height, fresh })
        }
    }
}

fn encode_png(f: &Frame) -> Vec<u8> {
    let mut rgba = f.bgra.clone();
    for px in rgba.chunks_exact_mut(4) {
        px.swap(0, 2);
        px[3] = 255;
    }
    let mut out = Vec::with_capacity(f.bgra.len() / 4);
    let mut enc = png::Encoder::new(&mut out, f.width, f.height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.set_compression(png::Compression::Fast);
    let mut w = enc.write_header().unwrap();
    w.write_image_data(&rgba).unwrap();
    drop(w);
    out
}

fn encode_jpeg(f: &Frame) -> Vec<u8> {
    let mut out = Vec::with_capacity(f.bgra.len() / 10);
    let enc = jpeg_encoder::Encoder::new(&mut out, 85);
    enc.encode(&f.bgra, f.width as u16, f.height as u16, jpeg_encoder::ColorType::Bgra).unwrap();
    out
}

fn stats(mut xs: Vec<f64>) -> String {
    xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p = |q: f64| xs[((xs.len() - 1) as f64 * q).round() as usize];
    format!("{{\"median\":{:.2},\"p95\":{:.2},\"max\":{:.2}}}", p(0.5), p(0.95), xs[xs.len() - 1])
}

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn main() -> windows::core::Result<()> {
    let runs: usize = arg("--runs").and_then(|v| v.parse().ok()).unwrap_or(50);
    let gap = Duration::from_millis(arg("--gap-ms").and_then(|v| v.parse().ok()).unwrap_or(200));

    let t = Instant::now();
    let mut cap = Capturer::new()?;
    let create_ms = t.elapsed().as_secs_f64() * 1000.0;
    let t = Instant::now();
    let first = cap.grab()?;
    let first_ms = t.elapsed().as_secs_f64() * 1000.0;
    if let Some(path) = arg("--save") {
        std::fs::write(path, encode_png(&first)).unwrap();
    }

    let (mut frame, mut png, mut jpeg, mut png_total, mut jpeg_total) = (vec![], vec![], vec![], vec![], vec![]);
    let (mut fresh, mut png_bytes, mut jpeg_bytes) = (0, 0, 0);
    for _ in 0..runs {
        std::thread::sleep(gap);
        let t0 = Instant::now();
        let f = cap.grab()?;
        let t1 = Instant::now();
        let p = encode_png(&f);
        let t2 = Instant::now();
        let j = encode_jpeg(&f);
        let t3 = Instant::now();
        let ms = |a: Instant, b: Instant| (b - a).as_secs_f64() * 1000.0;
        frame.push(ms(t0, t1));
        png.push(ms(t1, t2));
        jpeg.push(ms(t2, t3));
        png_total.push(ms(t0, t2));
        jpeg_total.push(ms(t0, t1) + ms(t2, t3));
        fresh += f.fresh as usize;
        png_bytes = p.len();
        jpeg_bytes = j.len();
    }
    println!(
        "{{\"name\":\"spike-capture\",\"width\":{},\"height\":{},\"runs\":{},\"fresh_frames\":{},\"create_ms\":{:.1},\"first_grab_ms\":{:.1},\
\"frame_ms\":{},\"png_encode_ms\":{},\"jpeg_encode_ms\":{},\"hotkey_to_png_ms\":{},\"hotkey_to_jpeg_ms\":{},\"png_kb\":{},\"jpeg_kb\":{}}}",
        cap.width, cap.height, runs, fresh, create_ms, first_ms,
        stats(frame), stats(png), stats(jpeg), stats(png_total), stats(jpeg_total), png_bytes / 1024, jpeg_bytes / 1024
    );
    Ok(())
}
