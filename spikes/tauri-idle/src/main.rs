//! Spike 1: what Tauri 2 costs at idle.
//!   spike-tauri-idle.exe               tray only, no web view
//!   spike-tauri-idle.exe --window      one web view window stays open
//!   spike-tauri-idle.exe --open-close  a web view opens, then is destroyed after 5 s
#![windows_subsystem = "windows"]
use tauri::tray::TrayIconBuilder;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let window = args.iter().any(|a| a == "--window");
    let open_close = args.iter().any(|a| a == "--open-close");
    tauri::Builder::default()
        .setup(move |app| {
            let icon = app.default_window_icon().cloned().expect("icon");
            let tray = TrayIconBuilder::new().icon(icon).tooltip("Kite spike").build(app)?;
            app.manage(tray); // keep the tray alive for the app's lifetime
            if window || open_close {
                let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Kite spike")
                    .inner_size(480.0, 320.0)
                    .build()?;
                if open_close {
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(5));
                        let _ = w.destroy();
                    });
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("tauri build")
        .run(|_app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if code.is_none() {
                    api.prevent_exit(); // stay alive in the tray after the last window closes
                }
            }
        });
}
