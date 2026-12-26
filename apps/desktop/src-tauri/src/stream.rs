//! The shell's relay of the service's event streams (ADR 0003, section 4; ADR 0002). The
//! window never holds the secret, so the shell reads a stream with a client of its own and
//! sends each event on to the window as a Tauri event. A connection that is lost is made
//! again, from the last event that arrived.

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

/// The streams the window may ask for by name: the route of each, and the name of the
/// Tauri event under which its events reach the window.
fn route(name: &str, project_id: Option<u64>) -> Result<(String, &'static str), String> {
    let project = || project_id.ok_or_else(|| "Choose a project".to_string());
    match name {
        "events" => Ok((
            format!("/workspace/projects/{}/events", project()?),
            "workspace-event",
        )),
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
/// is over once the service says `reset`, which the window answers with a new stream, and
/// once the service refuses the request, which is what is returned.
async fn relay(
    connect: impl Fn() -> Result<RequestBuilder, String>,
    refused: impl Fn(StatusCode) -> Option<String>,
    send: impl Fn(Event),
) -> Option<String> {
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
                    return Some(message);
                }
                if status.is_client_error() {
                    let body: Value = reply.json().await.unwrap_or(Value::Null);
                    let detail = body["detail"].as_str().map(str::to_owned);
                    return Some(
                        detail.unwrap_or_else(|| format!("Local runtime returned {status}")),
                    );
                }
                if status.is_success() {
                    let mut parser = Parser::default();
                    while let Ok(Some(piece)) = reply.chunk().await {
                        let events = match parser.push(&piece) {
                            Ok(events) => events,
                            Err(message) => return Some(message),
                        };
                        for event in events {
                            pause = FIRST_PAUSE;
                            let over = event.name == "reset";
                            send(event);
                            if over {
                                return None;
                            }
                        }
                        if parser.last.is_some() {
                            last.clone_from(&parser.last);
                        }
                    }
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
    query: Option<Value>,
) -> Result<(), String> {
    let (route, channel) = route(&name, project_id)?;
    check(query.as_ref())?;
    let mut open = streams.0.lock().map_err(|_| "Stream lock unavailable")?;
    open.retain(|_, task| !task.inner().is_finished()); // a stream that is over
    if open.len() >= STREAM_LIMIT && !open.contains_key(&stream) {
        return Err("Too many streams are open".into());
    }
    let task = tauri::async_runtime::spawn(async move {
        let connect = || {
            let request = stream_request(&app, &route)?;
            Ok(match &query {
                Some(query) => request.query(query),
                None => request,
            })
        };
        let tell = |event: &str, id: Option<String>, data: Value| {
            let payload = json!({"stream": stream, "event": event, "id": id, "data": data});
            let _ = app.emit(channel, payload);
        };
        let send = |event: Event| {
            let data = serde_json::from_str(&event.data).unwrap_or(Value::String(event.data));
            tell(&event.name, event.id, data);
        };
        if let Some(detail) = relay(connect, |status| refused(&app, status), send).await {
            tell("closed", None, json!({ "detail": detail }));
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn event(name: &str, data: &str, id: Option<&str>) -> Event {
        Event {
            name: name.into(),
            data: data.into(),
            id: id.map(str::to_owned),
        }
    }

    #[test]
    fn only_named_streams_are_relayed() {
        let (route_, channel) = route("events", Some(3)).unwrap();
        assert_eq!(route_, "/workspace/projects/3/events");
        assert_eq!(channel, "workspace-event");
        assert!(route("events", None).is_err());
        assert!(route("changes", Some(3)).is_err());
        assert!(route("/jobs", Some(3)).is_err());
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

    /// Answers one connection with each of `replies` in turn and keeps what was asked.
    fn service(replies: Vec<&'static str>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/events", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        std::thread::spawn(move || {
            for reply in replies {
                let (mut socket, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut request = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    request.push_str(&line.to_ascii_lowercase());
                }
                seen.lock().unwrap().push(request);
                socket.write_all(reply.as_bytes()).unwrap();
            }
        });
        (url, asked)
    }

    fn follow(url: &str) -> (Vec<Event>, Option<String>) {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let sent = Mutex::new(Vec::new());
        let why = tauri::async_runtime::block_on(relay(
            || Ok(client.get(url)),
            |status| (status == StatusCode::UNAUTHORIZED).then(|| "refused".into()),
            |event| sent.lock().unwrap().push(event),
        ));
        (sent.into_inner().unwrap(), why)
    }

    #[test]
    fn a_lost_connection_is_made_again_from_the_last_event() {
        let (url, asked) = service(vec![
            "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nid: 4\nevent: revision\ndata: {}\n\n\
             id: 5\ndata: half",
            "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nevent: reset\ndata: {}\n\n",
        ]);
        let (sent, why) = follow(&url);
        assert_eq!(why, None);
        assert_eq!(
            sent,
            [
                event("revision", "{}", Some("4")),
                event("reset", "{}", None)
            ]
        );
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 3);
        assert!(!asked[0].contains("last-event-id"));
        assert!(asked[1].contains("last-event-id: 4\r\n"));
        assert!(asked[2].contains("last-event-id: 4\r\n"));
    }

    #[test]
    fn a_refused_stream_is_given_up() {
        let (url, _) = service(vec![
            "HTTP/1.1 404 Not Found\r\nContent-Length: 17\r\nConnection: close\r\n\r\n\
             {\"detail\":\"gone\"}",
        ]);
        assert_eq!(follow(&url), (Vec::new(), Some("gone".into())));
        let (url, _) = service(vec![
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ]);
        assert_eq!(follow(&url), (Vec::new(), Some("refused".into())));
    }
}
