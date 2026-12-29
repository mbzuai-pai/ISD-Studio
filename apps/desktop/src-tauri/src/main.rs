#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent;
mod prediction;
mod reads;
mod science;
mod stream;

use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

/// Menu item that opens the licences and third-party notices shipped in the package.
const NOTICES_MENU_ID: &str = "third-party-notices";

/// Tells the service that the shell's own secret follows the service's on its stdin.
const DESKTOP_ARGUMENT: &str = "--desktop";

/// The service the shell started. `secret` is the shell's own: the service takes a request
/// that carries it as the person's. It stays in this process and the service's, and never
/// reaches the webview, arguments, environment, files or logs.
struct Runtime {
    child: Child,
    port: u16,
    secret: String,
}

/// A per-launch service secret: 32 bytes from the operating system's secure random
/// source, as 64 lowercase hexadecimal characters.
fn new_secret() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    if let Err(error) = getrandom::fill(&mut bytes) {
        return Err(format!("no secure random source: {error}"));
    }
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// What the service reads from its stdin when it starts, one secret to a line: the
/// service's, which it records for this person's other clients, and then the shell's own.
fn launch_lines(service: &str, shell: &str) -> String {
    format!("{service}\n{shell}\n")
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
    let (service_secret, secret) = (new_secret()?, new_secret()?);
    let child = command
        .arg(DESKTOP_ARGUMENT)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut runtime = Runtime {
        child,
        port: 0,
        secret,
    };
    // The secrets go to the service over its private stdin pipe, which stays open
    // afterwards: its end tells the service to stop.
    let stdin = runtime.child.stdin.as_mut().expect("piped stdin");
    stdin.write_all(launch_lines(&service_secret, &runtime.secret).as_bytes())?;
    stdin.flush()?;
    let stdout = runtime.child.stdout.take().expect("piped stdout");
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let result = BufReader::new(stdout).read_line(&mut line).map(|_| line);
        let _ = sender.send(result);
    });
    let line = receiver.recv_timeout(Duration::from_secs(120))??;
    let line = line.trim();
    // A service that cannot start explains why on the line where its port would be.
    runtime.port = match line.parse() {
        Ok(port) => port,
        Err(_) => match line.strip_prefix("ISD_RUNTIME_ERROR ") {
            Some(reason) => return Err(reason.into()),
            None => return Err("the local runtime did not start".into()),
        },
    };
    Ok(runtime)
}

type RuntimeState = Mutex<Option<Runtime>>;

fn connect(state: &RuntimeState) -> Result<(u16, u32), Box<dyn std::error::Error>> {
    let mut state = state.lock().map_err(|_| "runtime lock poisoned")?;
    // A runtime that has exited may have left its port to another program: replace it
    // before anything is sent. The new service removes the old one's record.
    let exited = match state.as_mut() {
        Some(runtime) => !matches!(runtime.child.try_wait(), Ok(None)),
        None => false,
    };
    if exited {
        state.take();
    }
    let runtime = match state.as_mut() {
        Some(runtime) => runtime,
        None => state.insert(start_runtime()?),
    };
    let (port, child) = (runtime.port, runtime.child.id());
    let url = format!("http://127.0.0.1:{port}/status");
    let reply = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()?
        .get(url)
        .bearer_auth(&runtime.secret)
        .send()?;
    if reply.status() == reqwest::StatusCode::UNAUTHORIZED {
        // Not this shell's service: stop using it; the next connection starts anew.
        state.take();
        return Err("the local runtime did not accept the shell's secret".into());
    }
    let health: serde_json::Value = reply.error_for_status()?.json()?;
    if health["status"] != "ok" {
        return Err("unexpected response from the local runtime".into());
    }
    Ok((port, child))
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

/// Receives the result of a packaging check started through the --smoke-test protocol.
#[tauri::command]
fn report_package_check(report: serde_json::Value) -> Result<(), String> {
    if !smoke_test() {
        return Err("Package checks require --smoke-test".into());
    }
    println!("ISD_CHECK {report}");
    io::stdout().flush().map_err(|e| e.to_string())
}

/// The licence texts, notices and covered source bundled as the `notices` resource.
fn notices_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let file = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("notices")
        .join("THIRD-PARTY-NOTICES.txt");
    if file.is_file() {
        Ok(file)
    } else {
        Err("The licence and notice files are missing from this installation.".into())
    }
}

fn open_with_system(path: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(windows)]
    let mut command = Command::new("explorer.exe");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = Command::new("xdg-open");
    let mut child = command.arg(path).spawn()?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

fn open_notices_file(app: &tauri::AppHandle) -> Result<(), String> {
    open_with_system(&notices_file(app)?).map_err(|e| e.to_string())
}

/// Opens the licences and third-party notices in the system's default viewer.
#[tauri::command]
fn open_notices(app: tauri::AppHandle) -> Result<(), String> {
    open_notices_file(&app)
}

/// The default macOS menu with a Help item for the licences and notices.
#[cfg(target_os = "macos")]
fn menu_with_notices(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, HELP_SUBMENU_ID};
    let menu = Menu::default(app)?;
    if let Some(help) = menu.get(HELP_SUBMENU_ID) {
        if let Some(help) = help.as_submenu() {
            help.append(&MenuItem::with_id(
                app,
                NOTICES_MENU_ID,
                "Licences and Third-Party Notices",
                true,
                None::<&str>,
            )?)?;
        }
    }
    Ok(menu)
}

/// Runs a fixed packaging check in the webview for each phase the test driver writes
/// to stdin. Any other line, or the driver closing stdin, closes the window. A closed
/// stdin is reported, because the shell then exits with code 0 as if asked to.
fn serve_package_checks(window: tauri::WebviewWindow) {
    let script = include_str!("package_check.js");
    let mut stdin = io::stdin().lock();
    let mut input = String::new();
    loop {
        input.clear();
        if !matches!(stdin.read_line(&mut input), Ok(read) if read > 0) {
            eprintln!("--smoke-test: the test driver closed stdin; closing the window");
            break;
        }
        let phase = match input.trim() {
            phase @ ("check-cold" | "check-installed" | "check-offline") => phase,
            _ => break,
        };
        if let Err(error) = window.eval(format!("{script}(\"{phase}\")")) {
            eprintln!("Could not run the packaging check: {error}");
            break;
        }
    }
    let _ = window.close();
}

fn main() {
    let builder = tauri::Builder::default()
        .manage(RuntimeState::default())
        .manage(stream::Streams::default())
        .invoke_handler(tauri::generate_handler![
            connect_runtime,
            report_package_check,
            open_notices,
            agent::agent_request,
            reads::workspace_read,
            prediction::riboloop_status,
            prediction::predict_sequence,
            prediction::export_prediction,
            science::scientific_request,
            science::export_scientific_result,
            science::export_comparison_report,
            stream::stream_open,
            stream::stream_close
        ]);
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu_with_notices);
    builder
        .on_menu_event(|app, event| {
            if event.id() == NOTICES_MENU_ID {
                if let Err(error) = open_notices_file(app) {
                    eprintln!("Could not open the notices: {error}");
                }
            }
        })
        .setup(|app| {
            if smoke_test() {
                let window = app
                    .get_webview_window("main")
                    .expect("configured main window");
                std::thread::spawn(move || serve_package_checks(window));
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

#[cfg(test)]
mod tests {
    use super::{launch_lines, new_secret};

    fn is_secret(value: &str) -> bool {
        let digits = "0123456789abcdef";
        value.len() == 64 && value.chars().all(|c| digits.contains(c))
    }

    #[test]
    fn the_service_reads_its_secret_first_and_the_shells_second() {
        assert_eq!(launch_lines("first", "second"), "first\nsecond\n");
    }

    #[test]
    fn secrets_are_64_lowercase_hex_characters_and_differ() {
        let first = new_secret().unwrap();
        let second = new_secret().unwrap();
        assert!(is_secret(&first) && is_secret(&second));
        assert!(first != second);
    }
}
