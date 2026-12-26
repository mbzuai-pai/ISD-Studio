use crate::RuntimeState;
use reqwest::{ClientBuilder, Method, RequestBuilder, StatusCode};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager};

pub(super) fn request(
    app: &AppHandle,
    method: Method,
    route: &str,
) -> Result<RequestBuilder, String> {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(180));
    to_runtime(app, client, method, route)
}

/// A request for a stream, which has no end to wait for: it is given up when nothing has
/// arrived for three of the service's heartbeats.
pub(super) fn stream_request(app: &AppHandle, route: &str) -> Result<RequestBuilder, String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(45));
    to_runtime(app, client, Method::GET, route)
}

/// A request to the running service that carries the shell's secret.
fn to_runtime(
    app: &AppHandle,
    client: ClientBuilder,
    method: Method,
    route: &str,
) -> Result<RequestBuilder, String> {
    let state = app.state::<RuntimeState>();
    let mut state = state.lock().map_err(|_| "Runtime lock unavailable")?;
    let runtime = state.as_mut().ok_or("Local runtime is disconnected")?;
    // Once the service has exited, another program may hold its port: send it nothing.
    // Callers send the request as soon as it is built, so the check precedes the send
    // by moments; a 401 on that send also ends the use of this runtime (`refused`).
    if !matches!(runtime.child.try_wait(), Ok(None)) {
        return Err("The local runtime has stopped. Restart ISD Studio.".into());
    }
    let client = client
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| error.to_string())?;
    let url = format!("http://127.0.0.1:{}{route}", runtime.port);
    Ok(client.request(method, url).bearer_auth(&runtime.secret))
}

/// A 401 means the program on the runtime's port did not accept the shell's secret.
/// The shell then stops using that runtime, so no second request reaches the port,
/// and the next connection starts a new one.
pub(super) fn refused(app: &AppHandle, status: StatusCode) -> Option<String> {
    if status != StatusCode::UNAUTHORIZED {
        return None;
    }
    let state = app.state::<RuntimeState>();
    let stale = state.lock().ok().and_then(|mut runtime| runtime.take());
    if let Some(runtime) = stale {
        std::thread::spawn(move || drop(runtime));
    }
    let message = "The local runtime refused this window. Restart ISD Studio.";
    Some(message.into())
}

pub(super) async fn response(app: &AppHandle, request: RequestBuilder) -> Result<Value, String> {
    let response = request.send().await.map_err(|error| error.to_string())?;
    let status = response.status();
    if let Some(message) = refused(app, status) {
        return Err(message);
    }
    let body: Value = response.json().await.map_err(|error| error.to_string())?;
    if status.is_success() {
        Ok(body)
    } else {
        Err(body["detail"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| format!("Local runtime returned {status}")))
    }
}

#[tauri::command]
pub async fn riboloop_status(app: AppHandle) -> Result<Value, String> {
    response(&app, request(&app, Method::GET, "/providers/riboloop")?).await
}

#[tauri::command]
pub async fn predict_sequence(app: AppHandle, sequence: String) -> Result<Value, String> {
    let request =
        request(&app, Method::POST, "/predictions")?.json(&json!({ "sequence": sequence }));
    response(&app, request).await
}

pub(super) fn write_export(
    directory: &Path,
    stem: &str,
    extension: &str,
    content: &str,
) -> io::Result<PathBuf> {
    let mut number = 1;
    loop {
        let name = if number == 1 {
            format!("{stem}.{extension}")
        } else {
            format!("{stem}-{number}.{extension}")
        };
        let path = directory.join(name);
        let mut file = match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                number += 1;
                continue;
            }
            Err(error) => return Err(error),
        };
        if let Err(error) = writeln!(file, "{content}") {
            drop(file);
            let _ = fs::remove_file(&path);
            return Err(error);
        }
        return Ok(path);
    }
}

pub(super) fn downloads_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let downloads = app
        .path()
        .download_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Downloads")))
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&downloads).map_err(|error| error.to_string())?;
    Ok(downloads)
}

fn write_prediction(directory: &Path, prediction: &Value) -> io::Result<PathBuf> {
    write_export(
        directory,
        "isd-studio-prediction",
        "json",
        &serde_json::to_string_pretty(prediction)?,
    )
}

#[tauri::command]
pub fn export_prediction(app: AppHandle, prediction: Value) -> Result<PathBuf, String> {
    write_prediction(&downloads_dir(&app)?, &prediction).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn export_preserves_scores_and_an_existing_result() {
        let test_id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("isd-export-{test_id}"));
        fs::create_dir(&dir).unwrap();
        let first = json!({"sequence":"ACGU", "scores":[{"label":"RNA", "probability":0.625}]});
        let path = write_prediction(&dir, &first).unwrap();
        let other = write_prediction(&dir, &json!({"sequence":"UUUU"})).unwrap();
        assert_ne!(path, other);
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap(),
            first
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
