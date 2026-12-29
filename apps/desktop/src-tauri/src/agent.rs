//! The agent's operations (ADR 0002, section 1; `agent_api.py`), which the window names from
//! the list here: it gives IDs and a body, and the path is made in the shell. A refusal
//! reaches the window as data. Nothing is asked twice: whether to send a message or an
//! answer again, with the same ID, is for the window to decide.

use crate::prediction::{refused, request};
use reqwest::{Method, RequestBuilder, StatusCode};
use serde_json::{json, Value};
use tauri::AppHandle;

/// What the window is told when something was not done: the status, and the `code`, `detail`
/// and `record` of the service's `AgentError`. A refusal of another kind has no code, and
/// there is no status where the shell sent nothing or no answer came.
pub fn failure(status: Option<StatusCode>, body: &Value) -> Value {
    let detail = match (body["detail"].as_str(), status) {
        (Some(detail), _) => detail.to_owned(),
        (None, Some(status)) => format!("Local runtime returned {status}"),
        (None, None) => "The local runtime did not answer".into(),
    };
    json!({
        "status": status.map(|status| status.as_u16()),
        "code": body["code"].as_str(),
        "detail": detail,
        "record": body["record"],
    })
}

/// An ID as one segment of a path. One that could name another place is refused.
pub fn segment(id: Option<&str>, what: &str) -> Result<String, String> {
    let id = id.ok_or_else(|| format!("Choose {what}"))?;
    if matches!(id, "" | "." | "..") || id.chars().any(|c| c == '/' || c.is_control()) {
        return Err(format!("That is not the ID of {what}"));
    }
    Ok(percent_encoded(id))
}

/// Text with all but the unreserved characters percent-encoded, so that it can end neither a
/// segment of a path nor a value of a query.
pub fn percent_encoded(text: &str) -> String {
    let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"-._~".contains(&byte);
    text.bytes()
        .map(|byte| match byte {
            byte if plain(byte) => char::from(byte).to_string(),
            byte => format!("%{byte:02X}"),
        })
        .collect()
}

/// The request that each operation is. `item_id` names the message, the request for approval
/// or the approval for the session, and `fresh` asks past what the service keeps of the
/// runtimes.
fn operation(
    action: &str,
    project_id: Option<u64>,
    session_id: Option<&str>,
    item_id: Option<&str>,
    fresh: Option<bool>,
) -> Result<(Method, String), String> {
    let project = || {
        project_id
            .map(|id| format!("/agent/projects/{id}/sessions"))
            .ok_or_else(|| "Choose a project".to_string())
    };
    let id = || segment(session_id, "a session");
    let session = || id().map(|id| format!("/agent/sessions/{id}"));
    let item = |what| segment(item_id, what);
    Ok(match action {
        "providers" if fresh == Some(true) => (Method::GET, "/agent/providers?fresh=true".into()),
        "providers" => (Method::GET, "/agent/providers".into()),
        "list" => (Method::GET, project()?),
        "start" => (Method::POST, project()?),
        "resume" => (Method::POST, format!("{}/{}/resume", project()?, id()?)),
        "open" => (Method::POST, format!("{}/{}/open", project()?, id()?)),
        "rename" => (Method::POST, format!("{}/{}/name", project()?, id()?)),
        "withdraw_start" => (Method::POST, format!("{}/withdraw", project()?)),
        "session" => (Method::GET, session()?),
        "session_approvals" => (Method::GET, format!("{}/session-approvals", session()?)),
        "send" => (Method::POST, format!("{}/messages", session()?)),
        "withdraw" => (
            Method::DELETE,
            format!("{}/held/{}", session()?, item("a message")?),
        ),
        "interrupt" => (Method::POST, format!("{}/interrupt", session()?)),
        "reply" => (
            Method::POST,
            format!("{}/approvals/{}", session()?, item("a request")?),
        ),
        "revoke" => (
            Method::DELETE,
            format!("{}/session-approvals/{}", session()?, item("an approval")?),
        ),
        "configure" => (Method::POST, format!("{}/configure", session()?)),
        "fork" => (Method::POST, format!("{}/fork", session()?)),
        "close" => (Method::POST, format!("{}/close", session()?)),
        _ => return Err("Unsupported desktop operation".into()),
    })
}

/// Sends a request once, and gives what the service answered, or the `failure`.
async fn once(
    request: RequestBuilder,
    refused: impl Fn(StatusCode) -> Option<String>,
) -> Result<Value, Value> {
    let lost = |_| failure(None, &Value::Null);
    let reply = request.send().await.map_err(lost)?;
    let status = reply.status();
    if let Some(message) = refused(status) {
        return Err(failure(Some(status), &json!({ "detail": message })));
    }
    if status == StatusCode::NO_CONTENT {
        return Ok(Value::Null);
    }
    let body = reply.json::<Value>().await;
    if status.is_success() {
        body.map_err(lost) // cut off: the window does not know what came of it
    } else {
        Err(failure(Some(status), &body.unwrap_or(Value::Null)))
    }
}

/// One operation of the agent's, by its name in `operation`.
#[tauri::command]
pub async fn agent_request(
    app: AppHandle,
    action: String,
    project_id: Option<u64>,
    session_id: Option<String>,
    item_id: Option<String>,
    body: Option<Value>,
    fresh: Option<bool>,
) -> Result<Value, Value> {
    let unsent = |words: String| failure(None, &json!({ "detail": words }));
    let (method, path) = operation(
        &action,
        project_id,
        session_id.as_deref(),
        item_id.as_deref(),
        fresh,
    )
    .map_err(unsent)?;
    let mut builder = request(&app, method, &path).map_err(unsent)?;
    if let Some(body) = body {
        builder = builder.json(&body);
    }
    once(builder, |status| refused(&app, status)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stream::stand_in::service;

    fn asked(action: &str, session: &str, item: &str) -> Result<(Method, String), String> {
        operation(action, Some(7), Some(session), Some(item), None)
    }

    #[test]
    fn each_operation_has_its_own_method_and_path() {
        let project = "/agent/projects/7/sessions";
        let session = "/agent/sessions/s1";
        for (action, method, path) in [
            ("providers", Method::GET, "/agent/providers".to_string()),
            ("list", Method::GET, project.to_string()),
            ("start", Method::POST, project.to_string()),
            ("resume", Method::POST, format!("{project}/s1/resume")),
            ("open", Method::POST, format!("{project}/s1/open")),
            ("rename", Method::POST, format!("{project}/s1/name")),
            (
                "withdraw_start",
                Method::POST,
                format!("{project}/withdraw"),
            ),
            ("session", Method::GET, session.to_string()),
            (
                "session_approvals",
                Method::GET,
                format!("{session}/session-approvals"),
            ),
            ("send", Method::POST, format!("{session}/messages")),
            ("withdraw", Method::DELETE, format!("{session}/held/i1")),
            ("interrupt", Method::POST, format!("{session}/interrupt")),
            ("reply", Method::POST, format!("{session}/approvals/i1")),
            (
                "revoke",
                Method::DELETE,
                format!("{session}/session-approvals/i1"),
            ),
            ("configure", Method::POST, format!("{session}/configure")),
            ("fork", Method::POST, format!("{session}/fork")),
            ("close", Method::POST, format!("{session}/close")),
        ] {
            assert_eq!(asked(action, "s1", "i1"), Ok((method, path)), "{action}");
        }
        for action in ["", "events", "jobs", "/agent/sessions/s1", "../jobs"] {
            assert!(asked(action, "s1", "i1").is_err(), "{action}");
        }
        assert!(operation("list", None, None, None, None).is_err());
        assert!(operation("close", Some(7), None, None, None).is_err());
        assert!(operation("reply", Some(7), Some("s1"), None, None).is_err());
    }

    #[test]
    fn the_runtimes_are_asked_afresh_only_where_the_window_says_so() {
        let asked = |fresh| operation("providers", None, None, None, fresh).unwrap().1;
        assert_eq!(asked(None), "/agent/providers");
        assert_eq!(asked(Some(false)), "/agent/providers");
        assert_eq!(asked(Some(true)), "/agent/providers?fresh=true");
        // and it arrives as a query, not as a part of the path
        let (url, seen) = service(vec![OK]);
        ask(Method::GET, format!("{url}{}", asked(Some(true))), None).unwrap();
        let line = seen.lock().unwrap()[0].lines().next().unwrap().to_string();
        assert_eq!(line, "GET /agent/providers?fresh=true HTTP/1.1");
        // and no other operation takes it
        let close = operation("close", None, Some("s1"), None, Some(true))
            .unwrap()
            .1;
        assert_eq!(close, "/agent/sessions/s1/close");
    }

    #[test]
    fn an_id_that_could_name_another_place_is_refused() {
        for bad in [
            "", ".", "..", "a/b", "/", "a\nb", "a\0b", "a\u{7f}b", "a\u{85}b",
        ] {
            for action in ["resume", "rename", "session", "send", "withdraw"] {
                assert!(asked(action, bad, "i1").is_err(), "{action} {bad:?}");
            }
            for action in ["withdraw", "reply", "revoke"] {
                assert!(asked(action, "s1", bad).is_err(), "{action} {bad:?}");
            }
        }
    }

    fn ask(method: Method, url: String, body: Option<Value>) -> Result<Value, Value> {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut builder = client.request(method, url);
        if let Some(body) = body {
            builder = builder.json(&body);
        }
        tauri::async_runtime::block_on(once(builder, |status| {
            (status == StatusCode::UNAUTHORIZED).then(|| "refused".into())
        }))
    }

    const OK: &str = "HTTP/1.1 200 OK\r\nContent-Length: 17\r\nConnection: close\r\n\r\n\
                      {\"turn_id\":\"t-1\"}";

    #[test]
    fn an_id_stays_one_segment_of_the_path_that_is_asked() {
        let (url, seen) = service(vec![OK]);
        let odd = "a b?c#d%2e\\é:~";
        let (method, path) = asked("withdraw", odd, "%2E%2E").unwrap();
        ask(method, format!("{url}{path}"), None).unwrap();
        let line = seen.lock().unwrap()[0].lines().next().unwrap().to_string();
        assert_eq!(
            line,
            "DELETE /agent/sessions/a%20b%3Fc%23d%252e%5C%C3%A9%3A~/held/%252E%252E HTTP/1.1"
        );
    }

    #[test]
    fn an_answer_and_a_refusal_reach_the_window_as_data() {
        let (url, seen) = service(vec![
            OK,
            "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 409 Conflict\r\nContent-Length: 64\r\nConnection: close\r\n\r\n\
             {\"detail\":\"no\",\"code\":\"approval_refused\",\"record\":{\"state\":\"x\"}}",
            "HTTP/1.1 422 Unprocessable Entity\r\nContent-Length: 25\r\nConnection: close\r\n\r\n\
             {\"detail\":[{\"msg\":\"no\"}]}",
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\n{\"cut",
        ]);
        let send = || {
            let body = json!({"message_id": "m-1", "text": "Hi"});
            ask(Method::POST, format!("{url}/agent"), Some(body))
        };
        assert_eq!(send(), Ok(json!({"turn_id": "t-1"})));
        assert!(seen.lock().unwrap()[0].ends_with("{\"message_id\":\"m-1\",\"text\":\"Hi\"}"));
        assert_eq!(send(), Ok(Value::Null));
        assert_eq!(
            send(),
            Err(
                json!({"status": 409, "code": "approval_refused", "detail": "no",
                       "record": {"state": "x"}})
            )
        );
        assert_eq!(
            send(),
            Err(json!({"status": 422, "code": null,
                       "detail": "Local runtime returned 422 Unprocessable Entity",
                       "record": null}))
        );
        assert_eq!(send().unwrap_err()["detail"], "refused");
        let cut = send().unwrap_err();
        assert_eq!(cut["status"], Value::Null);
        assert_eq!(cut["detail"], "The local runtime did not answer");
    }

    #[test]
    fn nothing_is_asked_twice() {
        // a connection that ends with no answer, and answers that say "later"
        for first in [
            "",
            "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\
             Retry-After: 0\r\n\r\n",
            "HTTP/1.1 504 Gateway Timeout\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ] {
            let (url, seen) = service(vec![first, OK]);
            let body = json!({"message_id": "m-1", "text": "Hi"});
            assert!(ask(Method::POST, format!("{url}/agent"), Some(body)).is_err());
            assert_eq!(seen.lock().unwrap().len(), 1, "{first:?}");
        }
    }
}
