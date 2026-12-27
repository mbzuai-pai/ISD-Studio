//! The shell's relay of the service's event streams (ADR 0003, section 4; ADR 0002). The
//! window never holds the secret, so the shell reads a stream with a client of its own and
//! sends each event on to the window as a Tauri event. A connection that is lost is made
//! again, from the last event that arrived.

use crate::agent::{failure, segment};
use crate::prediction::{refused, stream_request};
use reqwest::{RequestBuilder, StatusCode};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, State};

/// The longest one event may be. A stream that sends more is given up.
const EVENT_LIMIT: usize = 16 * 1024 * 1024;
/// The most streams the window has open at once.
const STREAM_LIMIT: usize = 32;
/// The pause before a lost connection is made again, doubled each time until an event
/// arrives, up to the longest.
const FIRST_PAUSE: Duration = Duration::from_millis(250);
const LONGEST_PAUSE: Duration = Duration::from_secs(10);

/// The streams the window has open, by the number it gave each.
#[derive(Default)]
pub struct Streams(Mutex<HashMap<u64, JoinHandle<()>>>);

/// What the shell knows of a stream that it opens.
#[derive(Debug)]
struct Route {
    path: String,
    /// The name of the Tauri event under which its events reach the window.
    channel: &'static str,
    /// The events after which nothing more comes.
    over: &'static [&'static str],
    /// Whether an answer that is no success can pass, so that the request is made again.
    passes: fn(StatusCode) -> bool,
}

/// The streams the window may ask for by name.
fn route(name: &str, project_id: Option<u64>, session_id: Option<&str>) -> Result<Route, String> {
    let project = || project_id.ok_or_else(|| "Choose a project".to_string());
    match name {
        "events" => Ok(Route {
            path: format!("/workspace/projects/{}/events", project()?),
            channel: "workspace-event",
            over: &["reset"],
            // what the service will not give, it says by a client error
            passes: |status| !status.is_client_error(),
        }),
        "agent" => Ok(Route {
            path: format!(
                "/agent/sessions/{}/events",
                segment(session_id, "a session")?
            ),
            channel: "agent-event",
            over: &["reset", "end"],
            passes: |status| status == StatusCode::SERVICE_UNAVAILABLE,
        }),
        _ => Err("Unsupported desktop operation".into()),
    }
}

/// A query is names with words or numbers, which is what a URL can hold. Another one would
/// fail at every attempt, and the relay would try for ever without a word. A number that is
/// not one (NaN) reaches the shell as null.
fn check(query: Option<&Value>) -> Result<(), String> {
    let plain = |value: &Value| value.is_string() || value.is_number();
    match query {
        Some(query) if !query.as_object().is_some_and(|all| all.values().all(plain)) => {
            Err("Unsupported desktop operation".into())
        }
        _ => Ok(()),
    }
}

/// One event of a stream (the HTML standard's "server-sent events").
#[derive(Debug, PartialEq)]
struct Event {
    name: String,
    data: String,
    id: Option<String>,
}

/// Takes a stream in the pieces it arrives in and gives its events.
#[derive(Default)]
struct Parser {
    line: Vec<u8>,
    name: String,
    data: Vec<String>,
    size: usize,
    id: Option<String>,
    /// The ID of the last event that arrived whole: what a new connection goes on from.
    last: Option<String>,
}

impl Parser {
    /// The events that this piece completes.
    fn push(&mut self, piece: &[u8]) -> Result<Vec<Event>, String> {
        let mut events = Vec::new();
        for part in piece.split_inclusive(|&byte| byte == b'\n') {
            let ends = part.ends_with(b"\n");
            self.line
                .extend_from_slice(&part[..part.len() - usize::from(ends)]);
            if self.size + self.line.len() > EVENT_LIMIT {
                return Err("The local runtime sent an event that is too large".into());
            }
            if ends {
                let mut line = std::mem::take(&mut self.line);
                if line.ends_with(b"\r") {
                    line.pop();
                }
                events.extend(self.line(&String::from_utf8_lossy(&line)));
            }
        }
        Ok(events)
    }

    fn line(&mut self, line: &str) -> Option<Event> {
        if line.is_empty() {
            let name = std::mem::take(&mut self.name);
            let data = std::mem::take(&mut self.data);
            self.size = 0;
            self.last.clone_from(&self.id);
            return (!data.is_empty()).then(|| Event {
                name: if name.is_empty() {
                    "message".into()
                } else {
                    name
                },
                data: data.join("\n"),
                id: self.id.clone(),
            });
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => self.name = value.into(),
            "data" => {
                self.size += value.len() + 1;
                self.data.push(value.into());
            }
            "id" => self.id = Some(value.into()),
            _ => {} // a comment (the field before its colon is empty), or `retry`
        }
        None
    }
}

/// Reads a stream until it is over, and connects again whenever the connection is lost. It
/// is over after an event that ends it, such as `reset`, which the window answers with a new
/// stream, and once the request is refused for good: what the window is told of that
/// (`failure`) is returned.
async fn relay(
    to: &Route,
    connect: impl Fn() -> Result<RequestBuilder, String>,
    refused: impl Fn(StatusCode) -> Option<String>,
    send: impl Fn(Event),
) -> Option<Value> {
    let mut last: Option<String> = None;
    let mut pause = FIRST_PAUSE;
    loop {
        // There is no request while the shell is between two services: try again.
        if let Ok(mut request) = connect() {
            if let Some(id) = &last {
                request = request.header("Last-Event-ID", id);
            }
            if let Ok(mut reply) = request.send().await {
                let status = reply.status();
                if let Some(message) = refused(status) {
                    return Some(failure(Some(status), &json!({ "detail": message })));
                }
                if status.is_success() {
                    let mut parser = Parser::default();
                    while let Ok(Some(piece)) = reply.chunk().await {
                        let events = match parser.push(&piece) {
                            Ok(events) => events,
                            Err(message) => {
                                return Some(failure(None, &json!({ "detail": message })))
                            }
                        };
                        for event in events {
                            pause = FIRST_PAUSE;
                            let over = to.over.contains(&event.name.as_str());
                            send(event);
                            if over {
                                return None;
                            }
                        }
                        if parser.last.is_some() {
                            last.clone_from(&parser.last);
                        }
                    }
                } else if !(to.passes)(status) {
                    let body: Value = reply.json().await.unwrap_or(Value::Null);
                    return Some(failure(Some(status), &body));
                }
            }
        }
        let wait = pause;
        let slept = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(wait));
        let _ = slept.await;
        pause = (pause * 2).min(LONGEST_PAUSE);
    }
}

/// Opens the stream `name` under the window's number `stream`, in the place of any stream
/// that had the number. The window listens before it asks, so it misses nothing.
#[tauri::command]
pub async fn stream_open(
    app: AppHandle,
    streams: State<'_, Streams>,
    stream: u64,
    name: String,
    project_id: Option<u64>,
    session_id: Option<String>,
    query: Option<Value>,
) -> Result<(), String> {
    let to = route(&name, project_id, session_id.as_deref())?;
    check(query.as_ref())?;
    let mut open = streams.0.lock().map_err(|_| "Stream lock unavailable")?;
    open.retain(|_, task| !task.inner().is_finished()); // a stream that is over
    if open.len() >= STREAM_LIMIT && !open.contains_key(&stream) {
        return Err("Too many streams are open".into());
    }
    let task = tauri::async_runtime::spawn(async move {
        let connect = || {
            let request = stream_request(&app, &to.path)?;
            Ok(match &query {
                Some(query) => request.query(query),
                None => request,
            })
        };
        let tell = |event: &str, id: Option<String>, data: Value| {
            let payload = json!({"stream": stream, "event": event, "id": id, "data": data});
            let _ = app.emit(to.channel, payload);
        };
        let send = |event: Event| {
            let data = serde_json::from_str(&event.data).unwrap_or(Value::String(event.data));
            tell(&event.name, event.id, data);
        };
        if let Some(why) = relay(&to, connect, |status| refused(&app, status), send).await {
            tell("closed", None, why);
        }
    });
    if let Some(before) = open.insert(stream, task) {
        before.abort();
    }
    Ok(())
}

#[tauri::command]
pub fn stream_close(streams: State<'_, Streams>, stream: u64) {
    if let Ok(mut open) = streams.0.lock() {
        if let Some(task) = open.remove(&stream) {
            task.abort();
        }
    }
}

/// A stand-in for the service, for the shell's tests.
#[cfg(test)]
pub(super) mod stand_in {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /// Answers one connection with each of `replies` in turn and keeps what was asked: the
    /// request's line, its headers in lower case, and its body.
    pub fn service(replies: Vec<&'static str>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        std::thread::spawn(move || {
            for reply in replies {
                let (mut socket, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let (mut request, mut length) = (String::new(), 0);
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if request.is_empty() {
                        request.push_str(&line);
                        continue;
                    }
                    let line = line.to_ascii_lowercase();
                    if let Some(value) = line.strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                    request.push_str(&line);
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                request.push_str(&String::from_utf8(body).unwrap());
                seen.lock().unwrap().push(request);
                socket.write_all(reply.as_bytes()).unwrap();
            }
        });
        (url, asked)
    }
}

#[cfg(test)]
mod tests {
    use super::stand_in::service;
    use super::*;
    use std::sync::Mutex;

    fn event(name: &str, data: &str, id: Option<&str>) -> Event {
        Event {
            name: name.into(),
            data: data.into(),
            id: id.map(str::to_owned),
        }
    }

    #[test]
    fn only_named_streams_are_relayed() {
        let events = route("events", Some(3), None).unwrap();
        assert_eq!(events.path, "/workspace/projects/3/events");
        assert_eq!(events.channel, "workspace-event");
        let agent = route("agent", None, Some("thread 1")).unwrap();
        assert_eq!(agent.path, "/agent/sessions/thread%201/events");
        assert_eq!(agent.channel, "agent-event");
        assert!(route("events", None, None).is_err());
        assert!(route("agent", Some(3), None).is_err());
        assert!(route("changes", Some(3), None).is_err());
        assert!(route("/jobs", Some(3), None).is_err());
    }

    #[test]
    fn a_query_that_no_url_can_hold_is_refused() {
        assert!(check(None).is_ok());
        assert!(check(Some(&json!({"after": 0, "lineage": "abcd1234"}))).is_ok());
        for query in [
            json!({"after": null}),
            json!({"after": [0]}),
            json!("after=0"),
        ] {
            assert!(check(Some(&query)).is_err(), "{query}");
        }
    }

    #[test]
    fn events_are_read_from_a_stream_however_it_is_cut() {
        let stream = b": heartbeat\n\nid: 1\nevent: revision\ndata: {\"rev\":1}\n\n\
            data: one\r\ndata:two\r\n\r\nevent: left\nretry: 5\n\nid: 9\ndata: cut off";
        let expected = [
            event("revision", "{\"rev\":1}", Some("1")),
            event("message", "one\ntwo", Some("1")),
        ];
        for size in [1, 2, 7, stream.len()] {
            let mut parser = Parser::default();
            let mut events = Vec::new();
            for piece in stream.chunks(size) {
                events.extend(parser.push(piece).unwrap());
            }
            assert_eq!(events, expected, "in pieces of {size}");
            // The event that never ended gave no ID to go on from.
            assert_eq!(parser.last.as_deref(), Some("1"));
        }
    }

    #[test]
    fn an_event_that_is_too_large_ends_the_stream() {
        let mut parser = Parser::default();
        let line = [b"data: ".as_slice(), &vec![b'a'; EVENT_LIMIT / 2], b"\n"].concat();
        assert!(parser.push(&line).is_ok());
        assert!(parser.push(&line).is_err());
    }

    fn follow(name: &str, url: &str) -> (Vec<Event>, Option<Value>) {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let to = route(name, Some(1), Some("s1")).unwrap();
        let url = format!("{url}/events");
        let sent = Mutex::new(Vec::new());
        let why = tauri::async_runtime::block_on(relay(
            &to,
            || Ok(client.get(&url)),
            |status| (status == StatusCode::UNAUTHORIZED).then(|| "refused".into()),
            |event| sent.lock().unwrap().push(event),
        ));
        (sent.into_inner().unwrap(), why)
    }

    const LOST_AFTER_4: &str = "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n\
        id: 4\nevent: agent\ndata: {}\n\nid: 5\ndata: half";
    const NOT_NOW: &str =
        "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    const FAILED: &str = "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\
        Connection: close\r\n\r\n";
    const RESET: &str = "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nevent: reset\ndata: {}\n\n";

    #[test]
    fn a_lost_connection_is_made_again_from_the_last_event() {
        for name in ["events", "agent"] {
            let (url, asked) = service(vec![LOST_AFTER_4, NOT_NOW, RESET]);
            let (sent, why) = follow(name, &url);
            assert_eq!(why, None);
            assert_eq!(
                sent,
                [event("agent", "{}", Some("4")), event("reset", "{}", None)]
            );
            let asked = asked.lock().unwrap();
            assert_eq!(asked.len(), 3);
            assert!(!asked[0].contains("last-event-id"));
            assert!(asked[1].contains("last-event-id: 4\r\n"));
            assert!(asked[2].contains("last-event-id: 4\r\n"));
        }
    }

    #[test]
    fn nothing_is_asked_after_an_agents_stream_has_ended() {
        let ended = "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nid: 3\nevent: agent\ndata: {}\n\n\
                     event: end\ndata: {\"state\":\"closed\"}\n\n";
        let (url, asked) = service(vec![ended, RESET]);
        let (sent, why) = follow("agent", &url);
        assert_eq!(why, None);
        assert_eq!(
            sent,
            [
                event("agent", "{}", Some("3")),
                event("end", "{\"state\":\"closed\"}", Some("3"))
            ]
        );
        assert_eq!(asked.lock().unwrap().len(), 1);
    }

    #[test]
    fn only_what_can_pass_is_tried_again_for_an_agents_stream() {
        let (url, asked) = service(vec![FAILED, RESET]);
        let (sent, why) = follow("agent", &url);
        assert_eq!(sent, []);
        assert_eq!(why.unwrap()["status"], 500);
        assert_eq!(asked.lock().unwrap().len(), 1);
        // A project's stream goes on trying, as it did.
        let (url, asked) = service(vec![FAILED, RESET]);
        assert_eq!(follow("events", &url).1, None);
        assert_eq!(asked.lock().unwrap().len(), 2);
    }

    #[test]
    fn a_refused_stream_is_given_up_and_says_why() {
        let unknown = "HTTP/1.1 404 Not Found\r\nContent-Length: 42\r\nConnection: close\r\n\r\n\
                       {\"detail\":\"gone\",\"code\":\"unknown_session\"}";
        let (url, asked) = service(vec![unknown, RESET]);
        let why =
            json!({"status": 404, "code": "unknown_session", "detail": "gone", "record": null});
        assert_eq!(follow("agent", &url), (Vec::new(), Some(why)));
        assert_eq!(asked.lock().unwrap().len(), 1);
        let (url, _) = service(vec![
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ]);
        let why = json!({"status": 401, "code": null, "detail": "refused", "record": null});
        assert_eq!(follow("events", &url), (Vec::new(), Some(why)));
    }
}
