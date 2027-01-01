//! Which connections Desktop keeps running, and the one thread that starts,
//! stops and retries them. Spec: docs/specs/desktop-app.md#connections.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::config;
use crate::events::Status;
use crate::supervisor::{self, AgentProcesses, Exit, Started};
use crate::tray::Tray;

/// Survives restarts, so a Mac that was connected reconnects at login.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Desired {
    pub paused: bool,
    /// Profile keys Desktop runs while it isn't paused.
    pub connections: Vec<String>,
}

pub enum Command {
    /// Pause or Resume, whichever the menu offers.
    Toggle,
    /// Desktop no longer runs this profile: its turns finish, and config.toml stays as it is.
    Drop(String, Sender<Result<(), String>>),
    /// Stops the profiles everywhere on this machine, then forgets them.
    Forget(Vec<String>, Sender<()>),
}

/// Managed state: how the menu and the Settings commands reach the thread.
pub struct Connections(pub Sender<Command>);

#[derive(Clone, Debug, PartialEq)]
pub enum State {
    Connecting,
    Online,
    Retrying,
    /// Connected by a terminal or another program.
    Elsewhere,
    /// Ended or never started; Desktop tries again on its own.
    Waiting(String),
    /// Desktop won't restart it until the user resumes.
    Halted(String),
    /// The enrolled computer: its service takes no new work.
    Paused,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub name: String,
    pub state: State,
    pub runs: usize,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Snapshot {
    /// False until Desktop has a profile to run.
    pub configured: bool,
    pub paused: bool,
    pub busy: Option<&'static str>,
    pub rows: Vec<Row>,
    pub computer: Option<Row>,
    /// Threads per connection Desktop runs itself, by profile key, for Settings.
    pub connections: BTreeMap<String, usize>,
    /// macOS reports memory pressure, so the CLI holds new runs back.
    pub low_memory: bool,
    /// The system won't let Convoy read a work folder, so runs there fail.
    pub folder_blocked: bool,
}

const TICK: Duration = Duration::from_secs(2);
const MEMORY_CHECK: Duration = Duration::from_secs(5);
const DISCOVERY: Duration = Duration::from_secs(15);
const FIRST_RETRY: Duration = Duration::from_secs(5);
const LAST_RETRY: Duration = Duration::from_secs(5 * 60);

struct Retry {
    at: Instant,
    delay: Duration,
    message: String,
}

/// Starts waiting for memory don't sit out their backoff once it clears.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn memory_cleared(retries: &mut HashMap<String, Retry>) {
    for retry in retries.values_mut().filter(|retry| retry.message == supervisor::LOW_MEMORY) {
        retry.at = Instant::now();
    }
}

/// What to do about a connection that ended on its own.
/// Exit codes: docs/specs/cli-sidecar-contract.md#exit-codes.
#[derive(Debug, PartialEq)]
enum Next {
    Retry(String),
    Halt(String),
    /// Its workspace was disconnected or moved here. Started again unless it is disconnected, which may have changed since.
    Look,
}

fn after_exit(exit: &Exit) -> Next {
    let failed = exit.feed.status == Some(Status::Failed);
    if failed && exit.feed.reason.as_deref() == Some("auth-rejected") {
        return Next::Halt("Convoy rejected this computer's key. Sign out in Settings, then connect again.".into());
    }
    match exit.code {
        Some(0) => Next::Halt("Disconnected. Resume to reconnect.".into()),
        Some(4) => Next::Look,
        Some(3) => Next::Halt("Another connection took over. Resume to reconnect here.".into()),
        // Recovered after a Desktop crash, so its exit code is lost. A reported failure may be a takeover.
        None if failed => Next::Halt("Disconnected. Resume to reconnect.".into()),
        _ => Next::Retry(
            exit.feed
                .message
                .clone()
                .unwrap_or_else(|| "The connection stopped.".into()),
        ),
    }
}

/// Only once it is saved: else the connection would start again when Desktop reopens, though Settings said it was removed.
fn drop_connection(desired: &mut Desired, key: &str, path: &Path) -> Result<(), String> {
    let mut next = desired.clone();
    next.connections.retain(|other| other != key);
    supervisor::try_write_private_json(path, &next).map_err(|error| error.to_string())?;
    *desired = next;
    Ok(())
}

/// A connection Desktop has no more use for leaves once its turns ended. The CLI does so on its own when its workspace was
/// disconnected, and then takes no new turn meanwhile. ponytail: a dropped one still can; a drain signal would stop that.
fn is_leftover(managed: &supervisor::ManagedStatus, desired: &Desired, disconnected: &HashSet<String>) -> bool {
    managed.runs == 0 && (!desired.connections.contains(&managed.profile_key) || disconnected.contains(&managed.profile_key))
}

fn state_path() -> Option<PathBuf> {
    config::config_path().map(|path| path.with_file_name("desktop-state.json"))
}

fn read_desired() -> Option<Desired> {
    let bytes = std::fs::read(state_path()?).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// The profile keys Desktop runs, or would run if it weren't paused.
pub fn own_profiles() -> Vec<String> {
    read_desired().map(|desired| desired.connections).unwrap_or_default()
}

struct Supervisor {
    awake: Option<std::process::Child>,
    app: AppHandle,
    tray: Tray,
    desired: Desired,
    /// No state file yet: Desktop still has to adopt a profile.
    fresh: bool,
    low_memory: bool,
    folder_blocked: bool,
    /// Off the main loop: a read waits while macOS asks for permission.
    folder_check: Option<JoinHandle<bool>>,
    /// Display names of the profiles Desktop may run, by key.
    profiles: HashMap<String, String>,
    /// Profiles whose workspace the user disconnected here.
    disconnected: HashSet<String>,
    elsewhere: Vec<String>,
    retries: HashMap<String, Retry>,
    halted: HashMap<String, String>,
    shown: Option<Snapshot>,
}

pub fn spawn(app: AppHandle, tray: Tray) -> Connections {
    let (sender, receiver) = channel();
    std::thread::spawn(move || {
        let state = app.state::<AgentProcesses>();
        let recovered: Vec<String> = supervisor::poll(&state).0.into_iter().map(|managed| managed.profile_key).collect();
        let saved = read_desired();
        let fresh = saved.is_none();
        // First launch: keep what already runs, start nothing else.
        let desired = saved.unwrap_or_else(|| Desired {
            paused: recovered.is_empty(),
            connections: recovered,
        });
        if desired.paused {
            // A crash can interrupt Pause between saving it and stopping.
            supervisor::stop_managed(&state, None);
        }
        let mut supervisor = Supervisor {
            app: app.clone(),
            tray,
            desired,
            fresh,
            low_memory: false,
            folder_blocked: false,
            folder_check: None,
            profiles: HashMap::new(),
            disconnected: HashSet::new(),
            elsewhere: Vec::new(),
            retries: HashMap::new(),
            halted: HashMap::new(),
            shown: None,
            awake: None,
        };
        supervisor.run(receiver);
    });
    Connections(sender)
}

impl Supervisor {
    fn processes(&self) -> tauri::State<'_, AgentProcesses> {
        self.app.state::<AgentProcesses>()
    }

    fn run(&mut self, commands: Receiver<Command>) {
        let mut memory_check = Instant::now();
        let mut discovery = Instant::now();
        loop {
            let now = Instant::now();
            if now >= memory_check {
                memory_check = now + MEMORY_CHECK;
                #[cfg(target_os = "macos")]
                self.check_memory();
            }
            if now >= discovery {
                discovery = now + DISCOVERY;
                self.discover();
            }
            if let Some(check) = self.folder_check.take_if(|check| check.is_finished()) {
                self.folder_blocked = check.join().unwrap_or(false);
            }
            self.stop_leftovers();
            self.start_due();
            self.render(None);
            match commands.recv_timeout(TICK) {
                Ok(command) => {
                    self.handle(command);
                    discovery = Instant::now();
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    }

    fn discover(&mut self) {
        let config = config::load_config();
        if self.fresh {
            if self.desired.connections.is_empty() {
                self.desired.connections.extend(config.primary_profile);
            }
            if !self.desired.connections.is_empty() {
                self.save();
            }
        }
        self.disconnected = config.profiles.iter().filter(|profile| profile.disconnected).map(|profile| profile.key.clone()).collect();
        self.profiles = config
            .profiles
            .into_iter()
            .map(|profile| (profile.key, profile.name))
            .collect();
        if self.folder_check.is_none() && !self.desired.paused {
            let folders = config::load_own(&self.desired.connections)
                .profiles
                .into_iter()
                .flat_map(|profile| profile.paths);
            self.folder_check = Some(std::thread::spawn(move || {
                folders.into_iter().any(|folder| config::is_blocked(&folder))
            }));
        }
        self.elsewhere = supervisor::connected_elsewhere(&self.processes());
        self.elsewhere.retain(|key| self.profiles.contains_key(key));
    }

    fn save(&mut self) {
        self.fresh = false;
        if let Some(path) = state_path() {
            supervisor::write_private_json(&path, &self.desired);
        }
    }

    /// Pauses or resumes the enrolled computer as Settings does. False when that failed, so nothing else changes either.
    fn toggle_computer(&mut self, paused: bool) -> bool {
        let Some(computer) = crate::enrollment::saved() else { return true };
        self.render(Some(if paused { "Pausing…" } else { "Resuming…" }));
        let Err(error) = computer.set_paused(paused) else { return true };
        supervisor::log_line(&format!("{} failed: {error}", if paused { "Pause" } else { "Resume" }));
        self.notify(if paused { "Couldn't pause Convoy" } else { "Couldn't resume Convoy" }, &error);
        false
    }

    fn handle(&mut self, command: Command) {
        match command {
            Command::Toggle => {
                let pause = !self.tray.resumes;
                if !self.toggle_computer(pause) || self.desired.connections.is_empty() {
                    return;
                }
                if !pause {
                    self.discover();
                }
                self.desired.paused = pause;
                self.save();
                if pause {
                    self.render(Some("Pausing…"));
                    supervisor::stop_managed(&self.processes(), None);
                }
                self.retries.clear();
                self.halted.clear();
            }
            Command::Drop(key, reply) => {
                let saved = state_path().ok_or("No home folder.".to_string()).and_then(|path| drop_connection(&mut self.desired, &key, &path));
                if saved.is_ok() {
                    self.fresh = false;
                    self.retries.remove(&key);
                    self.halted.remove(&key);
                }
                let _ = reply.send(saved);
            }
            Command::Forget(keys, reply) => {
                self.desired.connections.retain(|key| !keys.contains(key));
                self.save();
                self.render(Some("Signing out…"));
                for key in &keys {
                    supervisor::stop_everywhere(&self.processes(), key);
                    self.retries.remove(key);
                    self.halted.remove(key);
                }
                let _ = reply.send(());
            }
        }
    }

    fn stop_leftovers(&mut self) {
        for managed in self.poll() {
            if is_leftover(&managed, &self.desired, &self.disconnected) {
                supervisor::stop_managed(&self.processes(), Some(&managed.profile_key));
            }
        }
    }

    fn start_due(&mut self) {
        if self.desired.paused {
            return;
        }
        let managed = self.poll();
        let due = self
            .desired
            .connections
            .iter()
            .filter(|key| {
                self.profiles.contains_key(*key)
                    && !self.disconnected.contains(*key)
                    && !managed.iter().any(|managed| &managed.profile_key == *key)
                    && !self.elsewhere.contains(key)
                    && !self.halted.contains_key(*key)
                    && self.retries.get(*key).is_none_or(|retry| Instant::now() >= retry.at)
            })
            .cloned()
            .collect::<Vec<_>>();
        for key in due {
            self.start(&key);
        }
    }

    fn start(&mut self, key: &str) {
        match supervisor::start(&self.processes(), key) {
            // The delay is kept until the connection is online, so a crash loop backs off.
            Ok(Started::Spawned) => {}
            Ok(Started::Elsewhere) => self.elsewhere.push(key.to_string()),
            Err(message) => self.retry(key, message),
        }
    }

    fn retry(&mut self, key: &str, message: String) {
        let delay = self
            .retries
            .get(key)
            .map_or(FIRST_RETRY, |retry| (retry.delay * 2).min(LAST_RETRY));
        supervisor::log_line(&format!("{key} retries in {}s: {message}", delay.as_secs()));
        self.retries.insert(
            key.to_string(),
            Retry {
                at: Instant::now() + delay,
                delay,
                message,
            },
        );
    }

    fn halt(&mut self, key: &str, message: String) {
        let name = self.profiles.get(key).map_or(key, String::as_str).to_string();
        supervisor::log_line(&format!("{key} stopped: {message}"));
        self.notify("Convoy disconnected", &format!("{name}: {message}"));
        self.halted.insert(key.to_string(), message);
    }

    /// Reads runner events and decides what happens to connections that ended.
    fn poll(&mut self) -> Vec<supervisor::ManagedStatus> {
        let (managed, exits) = supervisor::poll(&self.processes());
        for exit in exits {
            if self.desired.paused || !self.desired.connections.contains(&exit.profile_key) {
                continue;
            }
            // Its workspace was disconnected, maybe since the last look at config.toml.
            if config::load_config().profiles.iter().any(|profile| profile.key == exit.profile_key && profile.disconnected) {
                self.disconnected.insert(exit.profile_key);
                continue;
            }
            match after_exit(&exit) {
                Next::Retry(message) => self.retry(&exit.profile_key, message),
                Next::Halt(message) => self.halt(&exit.profile_key, message),
                Next::Look => {}
            }
        }
        for managed in &managed {
            if managed.status == Some(Status::Online) {
                self.retries.remove(&managed.profile_key);
            }
        }
        managed
    }

    #[cfg(target_os = "macos")]
    fn check_memory(&mut self) {
        let level = supervisor::memory_level();
        if supervisor::memory_refusal(level).is_none() {
            memory_cleared(&mut self.retries);
        }
        let pressure = level >= 2;
        if pressure != self.low_memory {
            self.low_memory = pressure;
            self.notify(
                "Convoy memory usage",
                if pressure {
                    "This Mac is low on memory. New runs may wait until it clears."
                } else {
                    "Memory is no longer low. Waiting runs can start."
                },
            );
        }
        if let Some((key, message)) = supervisor::check_memory(&self.processes(), supervisor::memory_limit_kib(pressure)) {
            self.notify("Convoy memory usage", &message);
            self.halted.insert(key, "Stopped for using too much memory. Resume to restart it.".into());
        }
    }

    fn notify(&self, title: &str, body: &str) {
        if !crate::preferences().notifications { return; }
        let _ = self.app.notification().builder().title(title).body(body).show();
    }

    fn render(&mut self, busy: Option<&'static str>) {
        let managed = self.poll();
        // Keyed by profile so each connection has one row, in a stable order.
        let mut rows = BTreeMap::new();
        for key in &self.elsewhere {
            rows.insert(key.clone(), (State::Elsewhere, 0));
        }
        if !self.desired.paused {
            // A profile removed with the CLI or an editor has no row.
            let known = self.desired.connections.iter().filter(|key| self.profiles.contains_key(*key) && !self.disconnected.contains(*key));
            for key in known {
                let state = match (self.halted.get(key), self.retries.get(key)) {
                    (Some(message), _) => State::Halted(message.clone()),
                    (None, Some(retry)) => State::Waiting(retry.message.clone()),
                    (None, None) if self.elsewhere.contains(key) => State::Elsewhere,
                    (None, None) => State::Connecting,
                };
                rows.insert(key.clone(), (state, 0));
            }
        }
        let connections = managed.iter().map(|managed| (managed.profile_key.clone(), managed.runs)).collect();
        for managed in managed {
            let state = match managed.status {
                Some(Status::Online) => State::Online,
                Some(Status::Retrying) => State::Retrying,
                _ => State::Connecting,
            };
            rows.insert(managed.profile_key, (state, managed.runs));
        }
        let snapshot = Snapshot {
            computer: crate::enrollment::saved().map(|computer| computer.status()),
            configured: self.desired.connections.iter().any(|key| self.profiles.contains_key(key)),
            paused: self.desired.paused,
            connections,
            busy,
            low_memory: self.low_memory,
            folder_blocked: self.folder_blocked && !self.desired.paused,
            rows: rows
                .into_iter()
                .map(|(key, (state, runs))| Row {
                    name: self.profiles.get(&key).cloned().unwrap_or(key),
                    state,
                    runs,
                })
                .collect(),
        };
        #[cfg(target_os = "macos")]
        if snapshot.rows.iter().chain(snapshot.computer.iter()).any(|row| row.runs > 0) && crate::preferences().keep_awake {
            if self.awake.is_none() {
                self.awake = std::process::Command::new("/usr/bin/caffeinate")
                    .args(["-i", "-w", &std::process::id().to_string()]).spawn().ok();
            }
        } else if let Some(mut child) = self.awake.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if self.shown.as_ref() != Some(&snapshot) && self.tray.show(&snapshot).is_ok() {
            self.shown = Some(snapshot);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::EventFeed;

    fn exit(code: Option<i32>, status: Option<Status>, reason: Option<&str>) -> Exit {
        let mut feed = EventFeed::default();
        feed.status = status;
        feed.reason = reason.map(Into::into);
        feed.message = Some("why".into());
        Exit {
            profile_key: "a".into(),
            code,
            feed,
        }
    }

    #[test]
    fn a_start_refused_for_memory_is_due_as_soon_as_it_clears() {
        let retry = |message: &str| Retry {
            at: Instant::now() + LAST_RETRY,
            delay: LAST_RETRY,
            message: message.into(),
        };
        let mut retries = HashMap::from([
            ("memory".to_string(), retry(supervisor::LOW_MEMORY)),
            ("other".to_string(), retry("why")),
        ]);
        memory_cleared(&mut retries);
        assert!(retries["memory"].at <= Instant::now());
        assert!(retries["other"].at > Instant::now());
    }

    #[test]
    fn a_connection_is_removed_only_when_that_was_saved() {
        let mut desired = Desired { paused: false, connections: vec!["kept".into(), "gone".into()] };
        let folder = std::env::temp_dir().join(format!("convoy-drop-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        // A file where the folder should be.
        std::fs::write(folder.join("file"), "").unwrap();
        assert!(drop_connection(&mut desired, "gone", &folder.join("file/state.json")).is_err());
        assert_eq!(desired.connections, ["kept", "gone"]);
        drop_connection(&mut desired, "gone", &folder.join("state.json")).unwrap();
        assert_eq!(desired.connections, ["kept"]);
        let saved: Desired = serde_json::from_slice(&std::fs::read(folder.join("state.json")).unwrap()).unwrap();
        assert_eq!(saved, desired);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_dropped_or_disconnected_connection_stops_only_once_it_is_idle() {
        let desired = Desired { paused: false, connections: vec!["kept".into(), "off".into()] };
        let disconnected = HashSet::from(["off".to_string()]);
        let leftover = |key: &str, runs| {
            let managed = supervisor::ManagedStatus { profile_key: key.into(), status: Some(Status::Online), runs };
            is_leftover(&managed, &desired, &disconnected)
        };
        assert_eq!([leftover("kept", 0), leftover("off", 1), leftover("dropped", 1)], [false; 3]);
        assert!(leftover("off", 0) && leftover("dropped", 0));
    }

    #[test]
    fn retries_only_the_exits_the_sidecar_contract_allows() {
        let retry = Next::Retry("why".into());
        assert_eq!(after_exit(&exit(Some(1), Some(Status::Failed), Some("backend-unreachable"))), retry);
        assert_eq!(after_exit(&exit(None, Some(Status::Online), None)), retry);
        for halted in [
            exit(Some(0), Some(Status::Online), None),
            exit(Some(3), Some(Status::Failed), None),
            exit(Some(1), Some(Status::Failed), Some("auth-rejected")),
            exit(None, Some(Status::Failed), None),
        ] {
            assert!(matches!(after_exit(&halted), Next::Halt(_)));
        }
        assert_eq!(after_exit(&exit(Some(4), Some(Status::Online), None)), Next::Look);
    }
}
