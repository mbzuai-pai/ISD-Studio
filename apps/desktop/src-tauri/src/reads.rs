//! The reads of a project (`reads_api.py`, `structures_api.py`, `figures_api.py`,
//! `tables_api.py`, `text_api.py`, `arrays_api.py`, `sequences_api.py`, `files_api.py`),
//! which the window names from the list here: it gives the project's number and the query's
//! values, and the path is made in the shell. Nothing is written or asked twice. An answer is
//! handed on as the service wrote it, and a refusal reaches the window as data, as the
//! agent's does.

use crate::agent::{failure, percent_encoded};
use crate::prediction::{refused, request};
use reqwest::{Method, RequestBuilder, StatusCode};
use serde_json::{json, value::RawValue, Value};
use std::time::Duration;
use tauri::{ipc::Response, AppHandle};

/// Each read, which is also the end of its path, and what its query may hold.
const READS: [(&str, &[&str]); 14] = [
    (
        "array",
        &[
            "ref", "name", "at", "from", "limit", "left", "across", "down", "along", "summary",
        ],
    ),
    ("arrays", &["ref"]),
    ("figure", &["ref"]),
    ("files", &["folder", "after", "limit", "find"]),
    ("picture", &["ref", "path"]),
    ("resolve", &["q", "complete", "near"]),
    ("resource", &["ref"]),
    (
        "resources",
        &["kind", "after", "limit", "dataset", "experiment"],
    ),
    (
        "sequences",
        &["ref", "from", "limit", "left", "across", "find"],
    ),
    (
        "sequences/find",
        &["ref", "what", "nth", "both", "after", "until", "limit"],
    ),
    ("structure", &["ref", "of"]),
    (
        "table",
        &[
            "ref", "from", "limit", "sort", "down", "find", "row", "whole", "places",
        ],
    ),
    (
        "text",
        &["ref", "from", "limit", "find", "near", "only", "whole"],
    ),
    ("versions", &["ref"]),
];

/// The time of a structure, of arrays or of sequences, instead of the usual three minutes:
/// the service makes such answers two at a time, and large summaries of arrays one at a time,
/// so this also covers the wait behind the others. The largest model files take long to read,
/// align and write, the largest arrays to sum, and the largest sequence files to look through.
const LONG_LIMIT: Duration = Duration::from_secs(600);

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
    if matches!(
        read,
        "structure" | "array" | "arrays" | "sequences" | "sequences/find"
    ) {
        request.timeout(LONG_LIMIT)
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
    if !status.is_success() {
        let body = reply.json::<Value>().await;
        return Err(failure(Some(status), &body.unwrap_or(Value::Null)));
    }
    // Cut off, there is no answer.
    let text = reply.text().await.map_err(lost)?;
    // What the window cannot parse, Tauri there sends for a second time by another way, and
    // keeps to that way. So it is looked over here, which keeps nothing of it; a 204's empty
    // text fails too.
    if serde_json::from_str::<&RawValue>(&text).is_err() {
        return Err(failure(None, &Value::Null));
    }
    Ok(text)
}

/// What a read needs of the shell, so that it can be tested without the app.
trait Shell {
    fn request(&self, method: Method, path: &str) -> Result<RequestBuilder, String>;
    fn refused(&self, status: StatusCode) -> Option<String>;
}

impl Shell for AppHandle {
    fn request(&self, method: Method, path: &str) -> Result<RequestBuilder, String> {
        request(self, method, path)
    }

    fn refused(&self, status: StatusCode) -> Option<String> {
        refused(self, status)
    }
}

/// The request of a read as it is sent: to the service, with the time it is given.
fn prepared(
    shell: &impl Shell,
    read: &str,
    project_id: Option<&Value>,
    query: Option<&Value>,
) -> Result<RequestBuilder, Value> {
    let unsent = |words: String| failure(None, &json!({ "detail": words }));
    let (method, path) = operation(read, project_id, query).map_err(unsent)?;
    let request = shell.request(method, &path).map_err(unsent)?;
    Ok(limited(read, request))
}

async fn answer(
    shell: &impl Shell,
    read: &str,
    project_id: Option<&Value>,
    query: Option<&Value>,
) -> Result<String, Value> {
    let request = prepared(shell, read, project_id, query)?;
    once(request, |status| shell.refused(status)).await
}

/// One read of a project, by its name in `READS`.
#[tauri::command]
pub async fn workspace_read(
    app: AppHandle,
    read: String,
    project_id: Option<Value>,
    query: Option<Value>,
) -> Result<Response, Value> {
    let text = answer(&app, &read, project_id.as_ref(), query.as_ref()).await?;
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
            (
                "resolve",
                json!({"complete": 20, "q": "@RNA-0"}),
                "resolve?q=%40RNA-0&complete=20",
            ),
            (
                "resolve",
                json!({"near": 1, "complete": 20, "q": "@RNA-13"}),
                "resolve?q=%40RNA-13&complete=20&near=1",
            ),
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
            ("arrays", json!({"ref": "x"}), "arrays?ref=x"),
            (
                "array",
                json!({"ref": "x", "name": ""}),
                "array?ref=x&name=",
            ),
            (
                "array",
                json!({"summary": 0, "along": 40, "down": 10, "across": 5120, "left": 40, "limit": 1280, "from": 400, "at": "3,0", "name": "layer.0/q &", "ref": "x"}),
                "array?ref=x&name=layer.0%2Fq%20%26&at=3%2C0&from=400&limit=1280&left=40&across=5120&down=10&along=40&summary=0",
            ),
            ("figure", json!({"ref": "x"}), "figure?ref=x"),
            ("files", json!({}), "files"),
            (
                "files",
                json!({"limit": 1000, "after": "AGE", "folder": "data/a b&c"}),
                "files?folder=data%2Fa%20b%26c&after=AGE&limit=1000",
            ),
            (
                "files",
                json!({"find": "fold change", "limit": 20}),
                "files?limit=20&find=fold%20change",
            ),
            (
                "picture",
                json!({"path": "a b/Loss #1?.png", "ref": "x"}),
                "picture?ref=x&path=a%20b%2FLoss%20%231%3F.png",
            ),
            ("table", json!({"ref": "x"}), "table?ref=x"),
            (
                "table",
                json!({"find": "RNA-200 &", "down": 1, "sort": 0, "limit": 500, "from": 400, "ref": "x"}),
                "table?ref=x&from=400&limit=500&sort=0&down=1&find=RNA-200%20%26",
            ),
            (
                "table",
                json!({"whole": 1, "row": 7, "ref": "x"}),
                "table?ref=x&row=7&whole=1",
            ),
            (
                "table",
                json!({"places": "17,121,64", "ref": "x"}),
                "table?ref=x&places=17%2C121%2C64",
            ),
            ("text", json!({"ref": "x"}), "text?ref=x"),
            (
                "text",
                json!({"whole": 1, "find": "loss =", "limit": 10000, "from": 7, "ref": "x"}),
                "text?ref=x&from=7&limit=10000&find=loss%20%3D&whole=1",
            ),
            (
                "text",
                json!({"only": 1, "near": 2000000, "find": "loss", "ref": "x"}),
                "text?ref=x&find=loss&near=2000000&only=1",
            ),
            ("versions", json!({"ref": "x"}), "versions?ref=x"),
            (
                "sequences",
                json!({"find": "RNA 1", "across": 60, "left": 1000000, "limit": 200, "from": 5, "ref": "x"}),
                "sequences?ref=x&from=5&limit=200&left=1000000&across=60&find=RNA%201",
            ),
            (
                "sequences/find",
                json!({"limit": 1000, "until": "3:400", "after": "3:120", "both": 1, "nth": 3, "what": "GGNNYA*", "ref": "x"}),
                "sequences/find?ref=x&what=GGNNYA%2A&nth=3&both=1&after=3%3A120&until=3%3A400&limit=1000",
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
        assert!(asked("figure", json!({"ref": "x", "of": "y"})).is_err()); // a structure's
        assert!(asked("files", json!({"ref": "x"})).is_err()); // a folder is no reference
        assert!(asked("files", json!({"limit": "x", "folder": 1.5})).is_err());
        assert!(asked("arrays", json!({"ref": "x", "name": "y"})).is_err()); // one array's
        for query in [
            json!({"ref": "x", "from": -1}),
            json!({"ref": "x", "at": [3, 0]}), // text is what is sent
            json!({"ref": "x", "sort": 0}),    // a table's
            json!({"ref": "x", "summary": false}), // 0 is what is sent
        ] {
            assert!(asked("array", query.clone()).is_err(), "{query}");
        }
        for query in [
            json!({"ref": "x", "both": 1}), // a search's
            json!({"ref": "x", "until": "1:2"}),
            json!({"ref": "x", "across": -1}),
        ] {
            assert!(asked("sequences", query.clone()).is_err(), "{query}");
        }
        for query in [
            json!({"ref": "x", "find": "a"}), // the other's
            json!({"ref": "x", "both": true}),
        ] {
            assert!(asked("sequences/find", query.clone()).is_err(), "{query}");
        }
        assert!(asked("sequences/../changes", json!({})).is_err());
        assert!(asked("figure", json!({"ref": "x", "path": "y"})).is_err()); // a picture's
        assert!(asked("picture", json!({"ref": "x", "path": 1.5})).is_err());
        for query in [
            json!({"ref": "x", "down": true}), // a number is what is sent
            json!({"ref": "x", "sort": -1}),
            json!({"ref": "x", "sort": 1.5}),
            json!({"ref": "x", "of": "y"}),
        ] {
            assert!(asked("table", query.clone()).is_err(), "{query}");
        }
        for query in [
            json!({"ref": "x", "whole": true}),
            json!({"ref": "x", "only": true}),
            json!({"ref": "x", "near": -1}),
            json!({"ref": "x", "sort": 0}), // a table's
        ] {
            assert!(asked("text", query.clone()).is_err(), "{query}");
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

    /// The shell's part, for a service at this address.
    struct Stand(String);

    impl Shell for Stand {
        fn request(&self, method: Method, path: &str) -> Result<RequestBuilder, String> {
            Ok(client().request(method, format!("{}{path}", self.0)))
        }

        fn refused(&self, status: StatusCode) -> Option<String> {
            (status == StatusCode::UNAUTHORIZED).then(|| "the shell's words".into())
        }
    }

    #[test]
    fn the_large_reads_are_given_longer() {
        let shell = Stand("http://127.0.0.1:1".into());
        let given = |read| {
            let request = prepared(&shell, read, Some(&json!(7)), None).unwrap();
            request.build().unwrap().timeout().copied()
        };
        for read in [
            "structure",
            "array",
            "arrays",
            "sequences",
            "sequences/find",
        ] {
            assert_eq!(given(read), Some(LONG_LIMIT), "{read}");
        }
        assert_eq!(given("resource"), None); // the client's own
        assert_eq!(given("figure"), None);
    }

    #[test]
    fn a_refused_call_is_the_shells_to_handle() {
        let (url, _) = service(vec![
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ]);
        let shell = Stand(url);
        let project = json!(7);
        let read = answer(&shell, "resource", Some(&project), None);
        let refusal = tauri::async_runtime::block_on(read).unwrap_err();
        assert_eq!(refusal["status"], 401);
        assert_eq!(refusal["detail"], "the shell's words");
    }

    #[test]
    fn what_is_no_json_is_no_answer() {
        for reply in [
            "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>",
        ] {
            let (url, _) = service(vec![reply]);
            let failed = ask(Method::GET, url).unwrap_err();
            assert_eq!(failed["status"], Value::Null, "{reply:?}");
            assert_eq!(failed["detail"], "The local runtime did not answer");
        }
    }
}
