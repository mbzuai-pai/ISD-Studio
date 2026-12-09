#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod prediction;
mod science;

use std::io::{self, BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

struct Runtime {
    child: Child,
    port: u16,
}

impl Drop for Runtime {
    fn drop(&mut self) {
        // EOF also reaches the frozen service when the desktop process disappears.
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(10);
        while matches!(self.child.try_wait(), Ok(None)) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn start_runtime() -> Result<Runtime, Box<dyn std::error::Error>> {
    let binary = std::env::current_exe()?
        .with_file_name(format!("isd-runtime{}", std::env::consts::EXE_SUFFIX));
    let mut command = Command::new(binary);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut runtime = Runtime { child, port: 0 };
    let stdout = runtime.child.stdout.take().expect("piped stdout");
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let result = BufReader::new(stdout).read_line(&mut line).map(|_| line);
        let _ = sender.send(result);
    });
    runtime.port = receiver
        .recv_timeout(Duration::from_secs(120))??
        .trim()
        .parse()?;
    Ok(runtime)
}

type RuntimeState = Mutex<Option<Runtime>>;

fn connect(state: &RuntimeState) -> Result<(u16, u32), Box<dyn std::error::Error>> {
    let mut state = state.lock().map_err(|_| "runtime lock poisoned")?;
    let runtime = match state.as_mut() {
        Some(runtime) => runtime,
        None => state.insert(start_runtime()?),
    };
    let url = format!("http://127.0.0.1:{}/health", runtime.port);
    let health: serde_json::Value = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .build()?
        .get(url)
        .send()?
        .error_for_status()?
        .json()?;
    if health["status"] != "ok" {
        return Err("unexpected response from the local runtime".into());
    }
    Ok((runtime.port, runtime.child.id()))
}

#[tauri::command]
async fn connect_runtime(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (port, child) = connect(&app.state::<RuntimeState>()).map_err(|e| {
            eprintln!("Could not connect to the local runtime: {e}");
            e.to_string()
        })?;
        if smoke_test() {
            println!("ISD_READY {port} {child}");
            let _ = io::stdout().flush();
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn smoke_test() -> bool {
    std::env::args_os().any(|arg| arg == "--smoke-test")
}

fn main() {
    tauri::Builder::default()
        .manage(RuntimeState::default())
        .invoke_handler(tauri::generate_handler![
            connect_runtime,
            prediction::riboloop_status,
            prediction::predict_sequence,
            prediction::export_prediction,
            science::scientific_request,
            science::export_scientific_result,
            science::export_comparison_report
        ])
        .setup(|app| {
            if smoke_test() {
                let window = app
                    .get_webview_window("main")
                    .expect("configured main window");
                std::thread::spawn(move || {
                    let mut line = String::new();
                    let _ = io::stdin().read_line(&mut line);
                    let _ = window.close();
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!())
        .expect("build ISD Studio")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Ok(mut runtime) = app.state::<RuntimeState>().lock() {
                    runtime.take();
                }
            }
        });
}
