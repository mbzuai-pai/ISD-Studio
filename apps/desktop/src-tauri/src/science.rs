use crate::prediction::{downloads_dir, refused, request, response, write_export};
use reqwest::Method;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

/// Only named local operations are exposed to the webview. Resource IDs are numeric;
/// search values are encoded as query parameters, never appended to the URL path.
#[tauri::command]
pub async fn scientific_request(
    app: AppHandle,
    action: String,
    project_id: Option<u64>,
    dataset_id: Option<u64>,
    job_id: Option<u64>,
    artifact_id: Option<u64>,
    query: Option<Value>,
    body: Option<Value>,
) -> Result<Value, String> {
    let project = || project_id.ok_or_else(|| "Choose a project".to_string());
    let job = || job_id.ok_or_else(|| "Choose a job".to_string());
    let (method, route) = match action.as_str() {
        "projects" => (Method::GET, "/workspace/projects".into()),
        "new_project" => (Method::POST, "/workspace/projects".into()),
        "project" => (Method::GET, format!("/workspace/projects/{}", project()?)),
        "import_dataset" => {
            if !body.as_ref().is_some_and(|b| {
                b["text"].is_string() && b["filename"].is_string() && b.get("path").is_none()
            }) {
                return Err("Choose a FASTA, CSV or TSV file to import".into());
            }
            (
                Method::POST,
                format!("/workspace/projects/{}/datasets", project()?),
            )
        }
        "records" => (
            Method::GET,
            format!(
                "/workspace/projects/{}/datasets/{}/records",
                project()?,
                dataset_id.ok_or("Choose a dataset")?
            ),
        ),
        "changes" => (
            Method::GET,
            format!("/workspace/projects/{}/changes", project()?),
        ),
        "state" => (
            Method::GET,
            format!("/workspace/projects/{}/state", project()?),
        ),
        "resolve" => (
            Method::GET,
            format!("/workspace/projects/{}/resolve", project()?),
        ),
        "resource" => (
            Method::GET,
            format!("/workspace/projects/{}/resource", project()?),
        ),
        "resources" => (
            Method::GET,
            format!("/workspace/projects/{}/resources", project()?),
        ),
        "probe" => (
            Method::GET,
            format!(
                "/bench/projects/{}/probes/{}",
                project()?,
                artifact_id.ok_or("Choose a saved probe")?
            ),
        ),
        "models" => (Method::GET, "/models".into()),
        "workflows" => (Method::GET, "/models/workflows".into()),
        "heads" => (Method::GET, "/models/heads".into()),
        "devices" => (Method::GET, "/devices".into()),
        "jobs" => (Method::GET, "/jobs".into()),
        "submit" => (Method::POST, "/jobs".into()),
        "job" => (Method::GET, format!("/jobs/{}", job()?)),
        "cancel" => (Method::POST, format!("/jobs/{}/cancel", job()?)),
        "split" => (Method::POST, "/bench/splits".into()),
        "atlas" => (Method::GET, "/atlas".into()),
        "features" => (Method::GET, "/atlas/features".into()),
        _ => return Err("Unsupported desktop operation".into()),
    };
    let mut r = request(&app, method, &route)?;
    if let Some(query) = query {
        r = r.query(&query);
    }
    if let Some(body) = body {
        r = r.json(&body);
    }
    response(&app, r).await
}

#[tauri::command]
pub fn export_scientific_result(
    app: AppHandle,
    format: String,
    content: String,
) -> Result<PathBuf, String> {
    if !matches!(format.as_str(), "json" | "csv" | "tsv") {
        return Err("Unsupported export format".into());
    }
    write_export(
        &downloads_dir(&app)?,
        "isd-studio-results",
        &format,
        &content,
    )
    .map_err(|error| error.to_string())
}

/// The files of one comparison report, in the order of the command's IDs: the name
/// report.md links to, and the media type the runtime serves it with.
const REPORT_FILES: [(&str, &str); 4] = [
    ("report.md", "text/markdown"),
    ("metrics.json", "application/json"),
    ("predictions.csv", "text/csv"),
    ("figure.svg", "image/svg+xml"),
];

/// The largest report file the command saves. Comparison reports are small (predictions.csv
/// has one row per held-out record); anything larger is refused rather than written.
const REPORT_LIMIT_MIB: usize = 64;

/// Saves the four files of one comparison report in a new folder in Downloads, under the
/// names report.md links to. Each file is read from the fixed reports route by numeric ID
/// and must have the media type of its slot and at most `REPORT_LIMIT_MIB`.
#[tauri::command]
pub async fn export_comparison_report(
    app: AppHandle,
    project_id: u64,
    report_id: u64,
    metrics_id: u64,
    predictions_id: u64,
    figure_id: u64,
) -> Result<PathBuf, String> {
    let ids = [report_id, metrics_id, predictions_id, figure_id];
    let mut files = Vec::new();
    for (artifact_id, (name, media)) in ids.into_iter().zip(REPORT_FILES) {
        let route = format!("/bench/projects/{project_id}/reports/{artifact_id}");
        let builder = request(&app, Method::GET, &route)?;
        let mut reply = builder.send().await.map_err(|error| error.to_string())?;
        let status = reply.status();
        if let Some(message) = refused(&app, status) {
            return Err(message);
        }
        if !status.is_success() {
            let body: Value = reply.json().await.unwrap_or(Value::Null);
            let detail = body["detail"].as_str().map(str::to_owned);
            return Err(detail.unwrap_or_else(|| format!("Local runtime returned {status}")));
        }
        let served = reply.headers().get(reqwest::header::CONTENT_TYPE);
        let served = served.and_then(|kind| kind.to_str().ok()).unwrap_or("");
        if !served.starts_with(media) {
            return Err(format!(
                "Artifact {artifact_id} is not this report's {name}"
            ));
        }
        let mut content = Vec::new();
        while let Some(chunk) = reply.chunk().await.map_err(|error| error.to_string())? {
            if content.len() + chunk.len() > REPORT_LIMIT_MIB * 1024 * 1024 {
                return Err(format!(
                    "{name} is larger than {REPORT_LIMIT_MIB} MiB; nothing was saved"
                ));
            }
            content.extend_from_slice(&chunk);
        }
        files.push((name, content));
    }
    let folder = downloads_dir(&app)?;
    write_folder(&folder, "isd-studio-comparison", &files).map_err(|error| error.to_string())
}

/// Creates `stem` in `directory`, or `stem-2`, `stem-3`... when that name is taken, and
/// writes each file into it. If a write fails, the new folder is removed again, and if that
/// fails too, the error says so.
fn write_folder(
    directory: &Path,
    stem: &str,
    files: &[(&str, Vec<u8>)],
) -> std::io::Result<PathBuf> {
    let mut number = 1;
    let folder = loop {
        let name = if number == 1 {
            stem.to_string()
        } else {
            format!("{stem}-{number}")
        };
        let path = directory.join(name);
        match std::fs::create_dir(&path) {
            Ok(()) => break path,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => number += 1,
            Err(error) => return Err(error),
        }
    };
    for (name, content) in files {
        if let Err(error) = std::fs::write(folder.join(name), content) {
            if let Err(cleanup) = std::fs::remove_dir_all(&folder) {
                let place = folder.display();
                let message = format!("{error}; could not remove {place}: {cleanup}");
                return Err(std::io::Error::new(error.kind(), message));
            }
            return Err(error);
        }
    }
    Ok(folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn report_files_keep_their_names_in_a_new_folder() {
        let test_id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("isd-report-{test_id}"));
        std::fs::create_dir(&dir).unwrap();
        let files = [
            ("report.md", b"# Report\n".to_vec()),
            ("figure.svg", b"<svg/>".to_vec()),
        ];
        let first = write_folder(&dir, "isd-studio-comparison", &files).unwrap();
        let second = write_folder(&dir, "isd-studio-comparison", &files).unwrap();
        assert_eq!(first, dir.join("isd-studio-comparison"));
        assert_eq!(second, dir.join("isd-studio-comparison-2"));
        let report = std::fs::read(second.join("report.md")).unwrap();
        assert_eq!(report, b"# Report\n");
        let figure = std::fs::read(first.join("figure.svg")).unwrap();
        assert_eq!(figure, b"<svg/>");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_write_removes_the_new_folder() {
        let test_id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("isd-report-fail-{test_id}"));
        std::fs::create_dir(&dir).unwrap();
        let files = [("missing/report.md", Vec::<u8>::new())];
        assert!(write_folder(&dir, "broken", &files).is_err());
        assert!(!dir.join("broken").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
