//! Follows one connection's `convoy connect --json` events.
//! Contract: docs/specs/cli-sidecar-contract.md.

use std::collections::HashSet;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use serde::Deserialize;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Connecting,
    Online,
    Retrying,
    Blocked,
    Failed,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Claimed,
    Streaming,
    Completed,
    Failed,
    Released,
}

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "lowercase")]
enum Event {
    Status {
        status: Status,
        message: Option<String>,
        reason: Option<String>,
    },
    Thread {
        phase: Phase,
        #[serde(rename = "threadId")]
        thread_id: String,
    },
}

const CHUNK_BYTES: usize = 64 * 1024;

/// The child writes to a file rather than a pipe: it outlives a Desktop crash,
/// and the next Desktop replays the file to learn the connection's state.
#[derive(Debug, Default)]
pub struct EventFeed {
    path: Option<PathBuf>,
    offset: u64,
    pub status: Option<Status>,
    pub message: Option<String>,
    pub reason: Option<String>,
    pub threads: HashSet<String>,
}

impl EventFeed {
    pub fn new(path: Option<PathBuf>) -> Self {
        Self {
            path,
            ..Self::default()
        }
    }

    /// Applies every complete line written since the last call.
    pub fn poll(&mut self) {
        let Some(mut file) = self.path.as_ref().and_then(|path| File::open(path).ok()) else {
            return;
        };
        let length = file.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        if length < self.offset {
            self.offset = 0; // truncated at the size cap
        }
        let mut buffer = vec![0; CHUNK_BYTES];
        while self.offset < length && file.seek(SeekFrom::Start(self.offset)).is_ok() {
            let Ok(size) = file.read(&mut buffer) else {
                return;
            };
            let complete = match buffer[..size].iter().rposition(|byte| *byte == b'\n') {
                Some(index) => index + 1,
                None if size == CHUNK_BYTES => size, // no event is this long
                None => return,
            };
            for line in buffer[..complete].split(|byte| *byte == b'\n') {
                self.apply(line);
            }
            self.offset += complete as u64;
        }
    }

    /// Unknown events and values are ignored, as the contract asks.
    fn apply(&mut self, line: &[u8]) {
        match serde_json::from_slice::<Event>(line) {
            Ok(Event::Status {
                status,
                message,
                reason,
            }) => {
                self.status = Some(status);
                self.message = message;
                self.reason = reason;
            }
            Ok(Event::Thread { phase, thread_id }) => match phase {
                Phase::Claimed | Phase::Streaming => {
                    self.threads.insert(thread_id);
                }
                Phase::Completed | Phase::Failed | Phase::Released => {
                    self.threads.remove(&thread_id);
                }
            },
            Err(_) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn follows_status_and_active_threads_across_partial_writes_and_truncation() {
        let path = std::env::temp_dir().join(format!("convoy-events-{}", std::process::id()));
        let mut writer = File::options()
            .create(true)
            .append(true)
            .open(&path)
            .unwrap();
        writer.set_len(0).unwrap();
        let mut feed = EventFeed::new(Some(path.clone()));
        feed.poll();
        assert_eq!(feed.status, None);

        writer.write_all(b"motd from a login shell\n{\"v\":1,\"event\":\"status\",\"status\":\"online\",\"sessionId\":\"s\"}\n{\"v\":1,\"event\":\"thread\",\"phase\":\"claimed\",\"threadId\":\"a\"}\n{\"event\":\"thread\",\"phase\":\"strea").unwrap();
        feed.poll();
        assert_eq!(feed.status, Some(Status::Online));
        assert_eq!(feed.threads.len(), 1);

        writer.write_all(b"ming\",\"threadId\":\"b\"}\n{\"event\":\"status\",\"status\":\"from-the-future\"}\n{\"event\":\"auth\",\"runtime\":\"codex\"}\n").unwrap();
        feed.poll();
        assert_eq!(feed.status, Some(Status::Online));
        assert_eq!(feed.threads.len(), 2);

        // A Desktop restarted after a crash replays the same file.
        let mut recovered = EventFeed::new(Some(path.clone()));
        recovered.poll();
        assert_eq!(recovered.threads, feed.threads);

        writer.set_len(0).unwrap();
        writer.write_all(b"{\"event\":\"thread\",\"phase\":\"completed\",\"threadId\":\"a\"}\n{\"event\":\"status\",\"status\":\"failed\",\"reason\":\"auth-rejected\",\"message\":\"no\"}\n").unwrap();
        feed.poll();
        std::fs::remove_file(path).unwrap();
        assert_eq!(feed.threads, HashSet::from(["b".to_string()]));
        assert_eq!(feed.status, Some(Status::Failed));
        assert_eq!(feed.reason.as_deref(), Some("auth-rejected"));
    }
}
