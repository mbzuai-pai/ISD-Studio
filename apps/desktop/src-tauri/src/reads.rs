//! The reads of a project (`reads_api.py`, `structures_api.py`), which the window names from
//! the list here: it gives the project's number and the query's values, and the path is made
//! in the shell. Nothing is written or asked twice. An answer is handed on as the service
//! wrote it, and a refusal reaches the window as data, as the agent's does.

use crate::agent::{failure, percent_encoded};
use crate::prediction::{refused, request};
use reqwest::{Method, RequestBuilder, StatusCode};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{ipc::Response, AppHandle};

/// Each read, which is also the last part of its path, and what its query may hold.
const READS: [(&str, &[&str]); 4] = [
    ("resolve", &["q"]),
    ("resource", &["ref"]),
    (
        "resources",
        &["kind", "after", "limit", "dataset", "experiment"],
    ),
    ("structure", &["ref", "of"]),
];

/// A structure's time, instead of the usual three minutes: the service reads two files at a
/// time, so this also covers the wait behind the others, and the largest model files take
/// long to read, align and write.
const STRUCTURE_LIMIT: Duration = Duration::from_secs(600);

/// The request that a read is. The project is its number here, though the routes take its
/// UUID too. A value is text or a number and stays one value, whatever it holds; what it may
/// say is the service's to judge.
fn operation(
    read: &str,
    project_id: Option<&Value>,
    query: Option<&Value>,
) -> Result<(Method, String), String> {
    let unsupported = || "Unsupported desktop operation".to_string();
    let (_, names) = READS
        .iter()
        .find(|(name, _)| *name == read)
        .ok_or_else(unsupported)?;
    let project = project_id
        .and_then(Value::as_u64)
        .ok_or("Choose a project")?;
    let empty = serde_json::Map::new();
    let query = match query {
        None => &empty,
        Some(query) => query.as_object().ok_or_else(unsupported)?,
    };
    if query.keys().any(|key| !names.contains(&key.as_str())) {
        return Err(unsupported());
    }
    let mut pairs = Vec::new();
    for name in *names {
        let value = match query.get(*name) {
            None | Some(Value::Null) => continue,
            Some(Value::String(text)) => percent_encoded(text),
            Some(value) => value.as_u64().ok_or_else(unsupported)?.to_string(),
        };
        pairs.push(format!("{name}={value}"));
    }
    let path = format!("/workspace/projects/{project}/{read}");
    let path = match pairs.is_empty() {
        true => path,
        false => format!("{path}?{}", pairs.join("&")),
    };
    Ok((Method::GET, path))
}

fn limited(read: &str, request: RequestBuilder) -> RequestBuilder {
    if read == "structure" {
        request.timeout(STRUCTURE_LIMIT)
    } else {
        request
    }
}

/// Sends a read once, and gives the service's own text, or the `failure`. The text is not
/// parsed here: a model's is tens of megabytes, and the window parses it in any case.
async fn once(
    request: RequestBuilder,
    refused: impl Fn(StatusCode) -> Option<String>,
) -> Result<String, Value> {
    let lost = |_| failure(None, &Value::Null);
    let reply = request.send().await.map_err(lost)?;
    let status = reply.status();
    if let Some(message) = refused(status) {
        return Err(failure(Some(status), &json!({ "detail": message })));
    }
    if status.is_success() {
        reply.text().await.map_err(lost) // cut off: there is no answer
    } else {
        let body = reply.json::<Value>().await;
        Err(failure(Some(status), &body.unwrap_or(Value::Null)))
    }
}

/// One read of a project, by its name in `READS`.
#[tauri::command]
pub async fn workspace_read(
    app: AppHandle,
    read: String,
    project_id: Option<Value>,
    query: Option<Value>,
) -> Result<Response, Value> {
    let unsent = |words: String| failure(None, &json!({ "detail": words }));
    let (method, path) = operation(&read, project_id.as_ref(), query.as_ref()).map_err(unsent)?;
    let builder = limited(&read, request(&app, method, &path).map_err(unsent)?);
    let text = once(builder, |status| refused(&app, status)).await?;
    Ok(Response::new(text)) // text is sent to the window as the JSON it is
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stream::stand_in::service;

    fn asked(read: &str, query: Value) -> Result<(Method, String), String> {
        operation(read, Some(&json!(7)), Some(&query))
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().build().unwrap()
    }

    fn ask(method: Method, url: String) -> Result<String, Value> {
        tauri::async_runtime::block_on(once(client().request(method, url), |status| {
            (status == StatusCode::UNAUTHORIZED).then(|| "refused".into())
        }))
    }

    const OK: &str = "HTTP/1.1 200 OK\r\nContent-Length: 13\r\nConnection: close\r\n\r\n\
                      { \"rev\": 1.0}";

    #[test]
    fn each_read_is_a_get_of_its_own_path() {
        let cases = [
            ("resolve", json!({"q": "x"}), "resolve?q=x"),
            ("resource", json!({"ref": "x"}), "resource?ref=x"),
            (
                "resources",
                json!({"kind": "dataset"}),
                "resources?kind=dataset",
            ),
            (
                "resources",
                json!({"experiment": 5, "dataset": 4, "limit": 3, "after": 2, "kind": "record"}),
                "resources?kind=record&after=2&limit=3&dataset=4&experiment=5",
            ),
            ("structure", json!({"ref": "x"}), "structure?ref=x"),
            (
                "structure",
                json!({"of": "y", "ref": "x"}),
                "structure?ref=x&of=y",
            ),
            (
                "structure",
                json!({"ref": "x", "of": null}),
                "structure?ref=x",
            ),
        ];
        for (read, query, path) in cases {
            let (url, seen) = service(vec![OK]);
            let (method, route) = asked(read, query).unwrap();
            ask(method, format!("{url}{route}")).unwrap();
            let line = seen.lock().unwrap()[0].lines().next().unwrap().to_string();
            assert_eq!(line, format!("GET /workspace/projects/7/{path} HTTP/1.1"));
        }
    }

    #[test]
    fn a_value_stays_one_value() {
        let (url, seen) = service(vec![OK]);
        let odd = "a&of=b#c%26/../d e+f?é";
        let (method, route) = asked("structure", json!({ "ref": odd })).unwrap();
        ask(method, format!("{url}{route}")).unwrap();
        let line = seen.lock().unwrap()[0].lines().next().unwrap().to_string();
        assert_eq!(
            line,
            "GET /workspace/projects/7/structure?ref=\
             a%26of%3Db%23c%2526%2F..%2Fd%20e%2Bf%3F%C3%A9 HTTP/1.1"
        );
    }

    #[test]
    fn what_is_not_a_read_of_a_project_is_refused() {
        for read in ["", "state", "changes", "resource/../changes", "/jobs"] {
            assert!(asked(read, json!({})).is_err(), "{read}");
        }
        for project in [
            None,
            Some(json!(null)),
            Some(json!("7")),
            Some(json!("../jobs")),
            Some(json!(-1)),
            Some(json!(1.5)),
        ] {
            let refused = operation("resource", project.as_ref(), None);
            assert_eq!(refused, Err("Choose a project".into()), "{project:?}");
        }
        for query in [
            json!("ref=x"),
            json!({"ref": "x", "path": "/etc"}),
            json!({"q": "x"}), // another read's
            json!({"ref": ["x"]}),
            json!({"ref": true}),
            json!({"ref": -1}),
        ] {
            assert!(asked("resource", query.clone()).is_err(), "{query}");
        }
    }

    #[test]
    fn an_answer_is_the_services_own_text_and_a_refusal_is_data() {
        let (url, _) = service(vec![
            OK,
            "HTTP/1.1 404 Not Found\r\nContent-Length: 15\r\nConnection: close\r\n\r\n\
             {\"detail\":\"no\"}",
            "HTTP/1.1 422 Unprocessable Entity\r\nContent-Length: 25\r\nConnection: close\r\n\r\n\
             {\"detail\":[{\"msg\":\"no\"}]}",
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\n{\"cut",
        ]);
        let next = || ask(Method::GET, url.clone());
        // not parsed and written again: the spaces and the "1.0" are as they came
        assert_eq!(next(), Ok("{ \"rev\": 1.0}".into()));
        let missing = next().unwrap_err();
        assert_eq!(
            (&missing["status"], &missing["detail"]),
            (&json!(404), &json!("no"))
        );
        let invalid = next().unwrap_err();
        assert_eq!(invalid["status"], 422);
        assert_eq!(
            invalid["detail"],
            "Local runtime returned 422 Unprocessable Entity"
        );
        assert_eq!(next().unwrap_err()["detail"], "refused");
        let cut = next().unwrap_err();
        assert_eq!(cut["status"], Value::Null);
        assert_eq!(cut["detail"], "The local runtime did not answer");
    }

    #[test]
    fn nothing_is_asked_twice() {
        for first in [
            "",
            "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\
             Retry-After: 0\r\n\r\n",
        ] {
            let (url, seen) = service(vec![first, OK]);
            assert!(ask(Method::GET, url).is_err());
            assert_eq!(seen.lock().unwrap().len(), 1, "{first:?}");
        }
    }

    #[test]
    fn a_structure_is_given_longer() {
        let given = |read| {
            let request = limited(read, client().get("http://127.0.0.1:1/"));
            request.build().unwrap().timeout().copied()
        };
        assert_eq!(given("structure"), Some(STRUCTURE_LIMIT));
        assert_eq!(given("resource"), None); // the client's own
    }
}
