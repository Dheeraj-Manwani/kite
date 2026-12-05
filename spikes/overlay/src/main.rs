//! Spikes 2 and 5: a native click-through overlay on DirectComposition, paced by the compositor
//! clock, with a spring-driven companion, a morphing card, and QuickJS drawing scripts.
//!
//!   spike-overlay.exe --demo 20            scripted motion + card morph; frame-time report
//!   spike-overlay.exe --follow 30          follow the real cursor; idle CPU and wake-up report
//!   spike-overlay.exe --script draw.js     run a drawing script in QuickJS; script-to-screen timing
//!   --capturable                           skip WDA_EXCLUDEFROMCAPTURE so a screenshot can check the look
//!
//! Prints one JSON object on exit.
use std::cell::RefCell;
use std::rc::Rc;
use std::time::Instant;
use windows::core::{w, Interface, Result};
use windows_numerics::Vector2;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::Input::*;
use windows::Win32::UI::WindowsAndMessaging::*;

extern "system" fn wndproc(h: HWND, m: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        if m == WM_DESTROY {
            PostQuitMessage(0);
            return LRESULT(0);
        }
        DefWindowProcW(h, m, wp, lp)
    }
}

#[derive(Clone, Copy, Default)]
struct Spring { x: f32, v: f32 }
impl Spring {
    fn step(&mut self, target: f32, dt: f32, k: f32, zeta: f32) {
        let c = 2.0 * zeta * k.sqrt();
        let a = k * (target - self.x) - c * self.v;
        self.v += a * dt;
        self.x += self.v * dt;
    }
    fn rest(&self, target: f32) -> bool { (target - self.x).abs() < 0.05 && self.v.abs() < 0.05 }
}

enum Cmd { Stroke(Vec<(f32, f32)>, f32, u32), Circle(f32, f32, f32, u32) }

struct Gfx {
    d2f: ID2D1Factory1,
    dcomp: IDCompositionDesktopDevice,
    round: ID2D1StrokeStyle,
}

fn color(rgb: u32, a: f32) -> D2D1_COLOR_F {
    let c = |s: u32| ((rgb >> s) & 0xff) as f32 / 255.0;
    D2D1_COLOR_F { r: c(16) * a, g: c(8) * a, b: c(0) * a, a } // premultiplied
}

impl Gfx {
    fn surface(&self, w: u32, h: u32) -> Result<IDCompositionSurface> {
        unsafe { self.dcomp.CreateSurface(w, h, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_ALPHA_MODE_PREMULTIPLIED) }
    }
    /// Draw into a whole surface; `f` gets the context and the surface's offset in the atlas.
    fn draw(&self, s: &IDCompositionSurface, f: impl FnOnce(&ID2D1DeviceContext, f32, f32) -> Result<()>) -> Result<()> {
        unsafe {
            let mut off = POINT::default();
            let dc: ID2D1DeviceContext = s.BeginDraw(None, &mut off)?;
            dc.Clear(Some(&color(0, 0.0)));
            let r = f(&dc, off.x as f32, off.y as f32);
            s.EndDraw()?;
            r
        }
    }
    fn companion(&self, s: &IDCompositionSurface) -> Result<()> {
        self.draw(s, |dc, ox, oy| unsafe {
            let fill = dc.CreateSolidColorBrush(&color(0x3b82f6, 0.95), None)?;
            let ring = dc.CreateSolidColorBrush(&color(0xffffff, 1.0), None)?;
            let e = D2D1_ELLIPSE { point: Vector2 { x: ox + 24.0, y: oy + 24.0 }, radiusX: 13.0, radiusY: 13.0 };
            dc.FillEllipse(&e, &fill);
            dc.DrawEllipse(&e, &ring, 2.5, None);
            Ok(())
        })
    }
    fn card(&self, s: &IDCompositionSurface, w: f32, h: f32) -> Result<()> {
        self.draw(s, |dc, ox, oy| unsafe {
            let bg = dc.CreateSolidColorBrush(&color(0x111318, 0.92), None)?;
            let edge = dc.CreateSolidColorBrush(&color(0xffffff, 0.18), None)?;
            let accent = dc.CreateSolidColorBrush(&color(0x3b82f6, 1.0), None)?;
            let (x0, y0) = (ox + (400.0 - w) / 2.0, oy + 4.0);
            let r = D2D1_ROUNDED_RECT { rect: D2D_RECT_F { left: x0, top: y0, right: x0 + w, bottom: y0 + h }, radiusX: 18.0, radiusY: 18.0 };
            dc.FillRoundedRectangle(&r, &bg);
            dc.DrawRoundedRectangle(&r, &edge, 1.0, None);
            let dot = D2D1_ELLIPSE { point: Vector2 { x: x0 + 22.0, y: y0 + h / 2.0 }, radiusX: 6.0, radiusY: 6.0 };
            dc.FillEllipse(&dot, &accent);
            Ok(())
        })
    }
    fn ink(&self, s: &IDCompositionSurface, cmds: &[Cmd]) -> Result<()> {
        self.draw(s, |dc, ox, oy| unsafe {
            for c in cmds {
                match c {
                    Cmd::Stroke(pts, width, rgb) if pts.len() > 1 => {
                        let brush = dc.CreateSolidColorBrush(&color(*rgb, 1.0), None)?;
                        let geo = self.d2f.CreatePathGeometry()?;
                        let sink = geo.Open()?;
                        let p = |&(x, y): &(f32, f32)| Vector2 { x: ox + x, y: oy + y };
                        sink.BeginFigure(p(&pts[0]), D2D1_FIGURE_BEGIN_HOLLOW);
                        let rest: Vec<Vector2> = pts[1..].iter().map(p).collect();
                        sink.AddLines(&rest);
                        sink.EndFigure(D2D1_FIGURE_END_OPEN);
                        sink.Close()?;
                        dc.DrawGeometry(&geo, &brush, *width, &self.round);
                    }
                    Cmd::Circle(x, y, r, rgb) => {
                        let brush = dc.CreateSolidColorBrush(&color(*rgb, 1.0), None)?;
                        let e = D2D1_ELLIPSE { point: Vector2 { x: ox + x, y: oy + y }, radiusX: *r, radiusY: *r };
                        dc.FillEllipse(&e, &brush);
                    }
                    _ => {}
                }
            }
            Ok(())
        })
    }
}

/// Run a drawing script in QuickJS and collect its draw commands.
fn run_script(ctx: &rquickjs::Context, src: &str) -> std::result::Result<Vec<Cmd>, String> {
    let cmds: Rc<RefCell<Vec<Cmd>>> = Rc::default();
    ctx.with(|ctx| -> rquickjs::Result<()> {
        let g = ctx.globals();
        let c = cmds.clone();
        g.set("stroke", rquickjs::Function::new(ctx.clone(), move |pts: Vec<Vec<f64>>, width: f64, rgb: u32| {
            c.borrow_mut().push(Cmd::Stroke(pts.iter().map(|p| (p[0] as f32, p[1] as f32)).collect(), width as f32, rgb));
        })?)?;
        let c = cmds.clone();
        g.set("dot", rquickjs::Function::new(ctx.clone(), move |x: f64, y: f64, r: f64, rgb: u32| {
            c.borrow_mut().push(Cmd::Circle(x as f32, y as f32, r as f32, rgb));
        })?)?;
        ctx.eval::<(), _>(src)
    })
    .map_err(|e| format!("{e:?}"))?;
    Ok(cmds.take())
}

fn cpu_ms() -> f64 {
    unsafe {
        let (mut c, mut e, mut k, mut u) = Default::default();
        let _ = GetProcessTimes(GetCurrentProcess(), &mut c, &mut e, &mut k, &mut u);
        let ft = |f: FILETIME| (((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64) as f64 / 10_000.0;
        ft(k) + ft(u)
    }
}

fn stats(mut xs: Vec<f64>) -> String {
    if xs.is_empty() { return "null".into(); }
    xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p = |q: f64| xs[((xs.len() - 1) as f64 * q).round() as usize];
    format!("{{\"n\":{},\"median\":{:.2},\"p99\":{:.2},\"max\":{:.2}}}", xs.len(), p(0.5), p(0.99), xs[xs.len() - 1])
}

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).map(|i| args.get(i + 1).cloned().unwrap_or_default())
}

fn main() -> Result<()> {
    let demo: Option<f64> = arg("--demo").and_then(|v| v.parse().ok());
    let follow: Option<f64> = arg("--follow").and_then(|v| v.parse().ok());
    let script = arg("--script");
    let capturable = arg("--capturable").is_some();
    let seconds = demo.or(follow).unwrap_or(4.0);
    let started = Instant::now();

    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let (sw, sh) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
        let inst = GetModuleHandleW(None)?;
        let class = w!("KiteSpikeOverlay");
        let wc = WNDCLASSW { lpfnWndProc: Some(wndproc), hInstance: inst.into(), lpszClassName: class, ..Default::default() };
        RegisterClassW(&wc);
        let hwnd = CreateWindowExW(
            WS_EX_NOREDIRECTIONBITMAP | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED,
            class, w!("Kite overlay spike"), WS_POPUP, 0, 0, sw, sh, None, None, Some(inst.into()), None,
        )?;
        SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA)?;
        if !capturable {
            SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)?;
        }
        let rid = RAWINPUTDEVICE { usUsagePage: 0x01, usUsage: 0x02, dwFlags: RIDEV_INPUTSINK, hwndTarget: hwnd };
        RegisterRawInputDevices(&[rid], std::mem::size_of::<RAWINPUTDEVICE>() as u32)?;

        // Device chain: D3D11 -> D2D -> DirectComposition (one device, shared by every visual).
        let mut d3d = None;
        D3D11CreateDevice(None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None,
            D3D11_SDK_VERSION, Some(&mut d3d), None, None)?;
        let dxgi: IDXGIDevice = d3d.unwrap().cast()?;
        let d2f: ID2D1Factory1 = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
        let d2dev = d2f.CreateDevice(&dxgi)?;
        let dcomp: IDCompositionDesktopDevice = DCompositionCreateDevice2(&d2dev)?;
        let round = d2f.cast::<ID2D1Factory>()?.CreateStrokeStyle(&D2D1_STROKE_STYLE_PROPERTIES {
            startCap: D2D1_CAP_STYLE_ROUND, endCap: D2D1_CAP_STYLE_ROUND, dashCap: D2D1_CAP_STYLE_ROUND,
            lineJoin: D2D1_LINE_JOIN_ROUND, miterLimit: 10.0, dashStyle: D2D1_DASH_STYLE_SOLID, dashOffset: 0.0,
        }, None)?;
        let gfx = Gfx { d2f, dcomp, round };
        let target = gfx.dcomp.CreateTargetForHwnd(hwnd, true)?;
        let root = gfx.dcomp.CreateVisual()?;
        target.SetRoot(&root)?;

        let comp_surface = gfx.surface(48, 48)?;
        gfx.companion(&comp_surface)?;
        let comp = gfx.dcomp.CreateVisual()?;
        comp.SetContent(&comp_surface)?;
        root.AddVisual(&comp, true, None)?;

        let card_surface = gfx.surface(400, 132)?;
        let card = gfx.dcomp.CreateVisual()?;
        card.SetContent(&card_surface)?;
        card.SetOffsetX2((sw as f32 - 400.0) / 2.0)?;
        card.SetOffsetY2(24.0)?;
        if demo.is_some() { root.AddVisual(&card, false, None)?; }

        let ink_surface = gfx.surface(900, 600)?;
        let ink = gfx.dcomp.CreateVisual()?;
        ink.SetContent(&ink_surface)?;
        ink.SetOffsetX2(sw as f32 / 2.0 - 450.0)?;
        ink.SetOffsetY2(sh as f32 / 2.0 - 300.0)?;
        root.AddVisual(&ink, false, None)?;
        gfx.dcomp.Commit()?;
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        let setup_ms = started.elapsed().as_secs_f64() * 1000.0;

        // QuickJS runtime is created up front, as the real overlay would at launch.
        let t = Instant::now();
        let js_rt = rquickjs::Runtime::new().unwrap();
        let js = rquickjs::Context::full(&js_rt).unwrap();
        let js_init_ms = t.elapsed().as_secs_f64() * 1000.0;
        let script_src = script.as_ref().map(|p| std::fs::read_to_string(p).expect("script"));
        let mut script_report = String::from("null");

        let (mut sx, mut sy) = (Spring::default(), Spring::default());
        let (mut cw, mut ch) = (Spring { x: 120.0, v: 0.0 }, Spring { x: 44.0, v: 0.0 });
        let mut cur = POINT::default();
        let _ = GetCursorPos(&mut cur);
        sx.x = cur.x as f32 + 18.0;
        sy.x = cur.y as f32 + 18.0;
        let (mut intervals, mut work, mut wakeups, mut frames) = (vec![], vec![], 0u64, 0u64);
        let cpu0 = cpu_ms();
        let t0 = Instant::now();
        let mut last = Instant::now();
        let mut animating = true;
        let mut msg = MSG::default();
        let mut script_done = script_src.is_none();

        'main: loop {
            if animating {
                // Block until the compositor's next frame: no busy loop, no timer drift.
                DCompositionWaitForCompositorClock(None, 100);
            } else {
                // At rest: sleep until input arrives (raw mouse input wakes us); the deadline only ends the spike.
                let left = (seconds - (Instant::now() - t0).as_secs_f64()).max(0.0);
                MsgWaitForMultipleObjects(None, false, (left * 1000.0) as u32 + 1, QS_ALLINPUT);
            }
            wakeups += 1;
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                if msg.message == WM_QUIT { break 'main; }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let now = Instant::now();
            let elapsed = (now - t0).as_secs_f64();
            if elapsed > seconds && script_done { break; }
            let dt_raw = (now - last).as_secs_f64();
            let dt = dt_raw.min(1.0 / 30.0) as f32;
            if animating && wakeups > 2 { intervals.push(dt_raw * 1000.0); }
            last = now;

            // Spike 5: run the drawing script once, 300 ms in, and time it to the screen.
            if !script_done && elapsed > 0.3 {
                let src = script_src.as_ref().unwrap();
                let a = Instant::now();
                let cmds = run_script(&js, src).expect("script failed");
                let b = Instant::now();
                gfx.ink(&ink_surface, &cmds)?;
                gfx.dcomp.Commit()?;
                let c = Instant::now();
                DCompositionWaitForCompositorClock(None, 100);
                let d = Instant::now();
                let ms = |x: Instant, y: Instant| (y - x).as_secs_f64() * 1000.0;
                let points: usize = cmds.iter().map(|c| if let Cmd::Stroke(p, ..) = c { p.len() } else { 1 }).sum();
                script_report = format!(
                    "{{\"commands\":{},\"points\":{},\"eval_ms\":{:.2},\"draw_commit_ms\":{:.2},\"to_next_frame_ms\":{:.2},\"script_to_screen_ms\":{:.2}}}",
                    cmds.len(), points, ms(a, b), ms(b, c), ms(c, d), ms(a, d));
                script_done = true;
                last = Instant::now();
            }

            let w0 = Instant::now();
            let (tx, ty) = if demo.is_some() {
                let t = elapsed as f32;
                (sw as f32 / 2.0 + (sw as f32 * 0.38) * (t * 1.3).sin(), sh as f32 / 2.0 + (sh as f32 * 0.32) * (t * 2.1).sin())
            } else {
                let _ = GetCursorPos(&mut cur);
                (cur.x as f32 + 18.0, cur.y as f32 + 18.0)
            };
            sx.step(tx, dt, 420.0, 0.85);
            sy.step(ty, dt, 420.0, 0.85);
            comp.SetOffsetX2(sx.x - 24.0)?;
            comp.SetOffsetY2(sy.x - 24.0)?;
            let mut moving = !(sx.rest(tx) && sy.rest(ty));
            if demo.is_some() {
                // The notch/card morph: spring between a pill and an open card every 1.2 s, redrawn each frame.
                let open = ((elapsed / 1.2) as u64) % 2 == 1;
                let (tw, th) = if open { (380.0, 124.0) } else { (120.0, 44.0) };
                cw.step(tw, dt, 260.0, 0.78);
                ch.step(th, dt, 260.0, 0.78);
                gfx.card(&card_surface, cw.x.clamp(40.0, 396.0), ch.x.clamp(24.0, 128.0))?;
                moving = true;
            }
            if !animating && !moving { continue; } // woken but nothing moved: no commit, no frame
            gfx.dcomp.Commit()?;
            frames += 1;
            if animating { work.push(w0.elapsed().as_secs_f64() * 1000.0); }
            animating = moving;
        }
        let total_s = t0.elapsed().as_secs_f64();
        let cpu = cpu_ms() - cpu0;
        let fs = gfx.dcomp.GetFrameStatistics()?;
        let rate = fs.currentCompositionRate.Numerator as f64 / fs.currentCompositionRate.Denominator.max(1) as f64;
        let over25 = intervals.iter().filter(|&&x| x > 25.0).count();
        let _ = DestroyWindow(hwnd);
        println!(
            "{{\"name\":\"spike-overlay\",\"mode\":\"{}\",\"screen\":[{},{}],\"refresh_hz\":{:.1},\"setup_ms\":{:.1},\"quickjs_init_ms\":{:.2},\
\"seconds\":{:.1},\"frames\":{},\"wakeups\":{},\"cpu_pct_one_core\":{:.2},\"frame_interval_ms\":{},\"frames_over_25ms\":{},\"work_ms\":{},\"script\":{}}}",
            if demo.is_some() { "demo" } else if follow.is_some() { "follow" } else { "script" },
            sw, sh, rate, setup_ms, js_init_ms, total_s, frames, wakeups, cpu / (total_s * 1000.0) * 100.0,
            stats(intervals), over25, stats(work), script_report
        );
    }
    Ok(())
}
