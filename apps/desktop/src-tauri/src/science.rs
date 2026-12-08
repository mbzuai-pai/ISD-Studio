use crate::prediction::{downloads_dir, request, response, write_export};
use reqwest::Method;
use serde_json::Value;
use std::path::PathBuf;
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
    response(r).await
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
