use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::agents::login_shell;
use crate::events::{EventFeed, Status};

/// The CLI's own SIGTERM shutdown drains workers (20s cap) and posts
/// /api/agent/disconnect; give it room before escalating to SIGKILL.
const GRACEFUL_STOP_TIMEOUT_MS: u64 = 25_000;
/// App quit can't wait that long; short grace, then hard kill.
const EXIT_STOP_TIMEOUT_MS: u64 = 2_000;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ManagedProcessRecord {
    profile_key: String,
    pid: u32,
    process_group_id: i32,
    started_at: String,
}

struct ManagedProcess {
    record: ManagedProcessRecord,
    child: Option<Child>,
    feed: EventFeed,
}

/// A managed connection that ended without Desktop stopping it.
pub struct Exit {
    pub profile_key: String,
    /// None when a signal ended it, or when a recovered connection has no exit status.
    pub code: Option<i32>,
    pub feed: EventFeed,
}

#[derive(Default)]
struct Managed {
    processes: HashMap<String, ManagedProcess>,
    exits: Vec<Exit>,
    quitting: bool,
}

/// Desktop-managed connections keyed by profile. A live record may have no
/// Child handle when it was recovered after the desktop app crashed.
pub struct AgentProcesses(Mutex<Managed>);

impl Default for AgentProcesses {
    fn default() -> Self {
        let entries = scan_process_table_uncached();
        let processes = read_process_registry()
            .into_iter()
            .filter(|record| entries.is_empty() || record_matches_process(record, &entries))
            .map(|record| {
                let mut feed = EventFeed::new(events_path(&record.profile_key));
                feed.poll();
                // Started by a Desktop that kept no event file: alive is all we know.
                feed.status.get_or_insert(Status::Online);
                (
                    record.profile_key.clone(),
                    ManagedProcess {
                        record,
                        child: None,
                        feed,
                    },
                )
            })
            .collect::<HashMap<_, _>>();
        persist_process_registry(&processes);
        Self(Mutex::new(Managed {
            processes,
            ..Managed::default()
        }))
    }
}

#[derive(Clone, Debug)]
struct ProcessEntry {
    pid: u32,
    parent_pid: u32,
    process_group_id: i32,
    started_at: String,
    rss_kib: u64,
    is_connection: bool,
    profile_key: Option<String>,
}

/// One `convoy connect` process group on this machine, whoever started it.
#[derive(Clone, Debug)]
struct LocalAgent {
    pid: u32,
    process_group_id: i32,
    profile_key: Option<String>,
    started_at: String,
    process_ids: Vec<u32>,
    owns_process_group: bool,
}

fn process_registry_path() -> Option<PathBuf> {
    crate::config::config_path().and_then(|path| {
        path.parent()
            .map(|parent| parent.join("desktop-processes.json"))
    })
}

fn read_process_registry() -> Vec<ManagedProcessRecord> {
    let Some(path) = process_registry_path() else {
        return Vec::new();
    };
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn persist_process_registry(managed: &HashMap<String, ManagedProcess>) {
    let Some(path) = process_registry_path() else {
        return;
    };
    let mut records = managed
        .values()
        .map(|process| process.record.clone())
        .collect::<Vec<_>>();
    records.sort_by(|a, b| a.profile_key.cmp(&b.profile_key));
    write_private_json(&path, &records);
}

/// Atomic, owner-only write for Desktop's own state files.
pub fn write_private_json(path: &Path, value: &impl Serialize) {
    let _ = try_write_private_json(path, value);
}

pub fn try_write_private_json(path: &Path, value: &impl Serialize) -> std::io::Result<()> {
    let bytes = serde_json::to_vec_pretty(value)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = File::options().write(true).create_new(true).mode(0o600).open(&temporary)?;
    let result = file.write_all(&bytes).and_then(|_| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

fn parse_ps_line(line: &str) -> Option<ProcessEntry> {
    let tokens = line.split_whitespace().collect::<Vec<_>>();
    if tokens.len() < 10 {
        return None;
    }
    let pid = tokens[0].parse().ok()?;
    let parent_pid = tokens[1].parse().ok()?;
    let process_group_id = tokens[2].parse().ok()?;
    let started_at = tokens[3..8].join(" ");
    let rss_kib = tokens[8].parse().ok()?;
    let command = tokens[9..].join(" ");
    let is_connection = is_convoy_connect(&command);
    let profile_key = if is_connection {
        extract_profile_key(&command)
    } else {
        None
    };
    Some(ProcessEntry {
        pid,
        parent_pid,
        process_group_id,
        started_at,
        rss_kib,
        is_connection,
        profile_key,
    })
}

/// `ps` forks a process and parses the whole system process table. The
/// supervisor loop's memory check and connection discovery share one scan.
const PROCESS_TABLE_TTL: Duration = Duration::from_millis(2_500);

static PROCESS_TABLE_CACHE: Mutex<Option<(Instant, Vec<ProcessEntry>)>> = Mutex::new(None);

fn run_ps() -> Vec<ProcessEntry> {
    let Ok(mut child) = Command::new("/bin/ps")
        .env("LC_ALL", "C")
        .args(["-axo", "pid=,ppid=,pgid=,lstart=,rss=,command="])
        .stdout(Stdio::piped())
        .spawn()
    else {
        return Vec::new();
    };
    let rows = BufReader::new(child.stdout.take().unwrap())
        .split(b'\n')
        .map(|line| line.map(|bytes| parse_ps_line(&String::from_utf8_lossy(&bytes))))
        .collect::<std::io::Result<Vec<_>>>();
    if !child.wait().is_ok_and(|status| status.success()) {
        return Vec::new();
    }
    rows.unwrap_or_default().into_iter().flatten().collect()
}

fn scan_process_table() -> Vec<ProcessEntry> {
    let mut cache = PROCESS_TABLE_CACHE.lock().unwrap();
    if let Some((captured_at, entries)) = cache.as_ref() {
        if captured_at.elapsed() < PROCESS_TABLE_TTL {
            return entries.clone();
        }
    }
    let entries = run_ps();
    *cache = Some((Instant::now(), entries.clone()));
    entries
}

/// Lifecycle transitions (spawn, stop) must observe the real table, not a
/// snapshot taken up to `PROCESS_TABLE_TTL` ago.
fn scan_process_table_uncached() -> Vec<ProcessEntry> {
    let entries = run_ps();
    *PROCESS_TABLE_CACHE.lock().unwrap() = Some((Instant::now(), entries.clone()));
    entries
}

fn process_entry(pid: u32) -> Option<ProcessEntry> {
    for _ in 0..5 {
        if let Some(entry) = scan_process_table_uncached()
            .into_iter()
            .find(|entry| entry.pid == pid)
        {
            return Some(entry);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    None
}

fn normalized_command_token(token: &str) -> &str {
    token.trim_matches(|character| {
        matches!(
            character,
            '\'' | '"' | '`' | '(' | ')' | '[' | ']' | '{' | '}' | ';' | ','
        )
    })
}

fn is_convoy_connect(command: &str) -> bool {
    let tokens = command
        .split_whitespace()
        .map(normalized_command_token)
        .collect::<Vec<_>>();
    let has_convoy = tokens.iter().any(|token| {
        let basename = token.rsplit('/').next().unwrap_or(token);
        matches!(
            basename,
            "convoy" | "convoy-dev" | "convoy.js" | "convoy.ts"
        )
    });
    has_convoy && tokens.contains(&"connect")
}

fn extract_profile_key(command: &str) -> Option<String> {
    let tokens = command.split_whitespace().collect::<Vec<_>>();
    for (index, token) in tokens.iter().enumerate() {
        let token = normalized_command_token(token);
        let candidate = if token == "--profile" {
            tokens
                .get(index + 1)
                .map(|value| normalized_command_token(value))
        } else {
            token.strip_prefix("--profile=")
        };
        if let Some(candidate) = candidate {
            if is_valid_profile_key(candidate) {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

fn record_matches_process(record: &ManagedProcessRecord, entries: &[ProcessEntry]) -> bool {
    entries.iter().any(|entry| {
        entry.pid == record.pid
            && entry.process_group_id == record.process_group_id
            && entry.started_at == record.started_at
            && entry.profile_key.as_deref() == Some(record.profile_key.as_str())
            && entry.is_connection
    })
}

fn discover_local_agents(entries: &[ProcessEntry]) -> Vec<LocalAgent> {
    let candidates = entries
        .iter()
        .filter(|entry| entry.is_connection)
        .collect::<Vec<_>>();
    let candidate_ids = candidates
        .iter()
        .map(|entry| entry.pid)
        .collect::<HashSet<_>>();
    let mut groups: HashMap<i32, Vec<&ProcessEntry>> = HashMap::new();
    for entry in candidates {
        groups
            .entry(entry.process_group_id)
            .or_default()
            .push(entry);
    }

    let mut agents = groups
        .into_iter()
        .filter_map(|(process_group_id, mut group)| {
            group.sort_by_key(|entry| entry.pid);
            let representative = group
                .iter()
                .find(|entry| entry.pid as i32 == process_group_id)
                .or_else(|| {
                    group
                        .iter()
                        .find(|entry| !candidate_ids.contains(&entry.parent_pid))
                })
                .copied()
                .or_else(|| group.first().copied())?;
            let profile_keys = group
                .iter()
                .filter_map(|entry| entry.profile_key.clone())
                .collect::<HashSet<_>>();
            let profile_key = if profile_keys.len() == 1 {
                profile_keys.into_iter().next()
            } else {
                None
            };
            let process_ids = group.iter().map(|entry| entry.pid).collect::<Vec<_>>();
            Some(LocalAgent {
                pid: representative.pid,
                process_group_id,
                profile_key,
                started_at: representative.started_at.clone(),
                process_ids,
                owns_process_group: representative.pid as i32 == process_group_id,
            })
        })
        .collect::<Vec<_>>();
    agents.sort_by_key(|agent| agent.pid);
    agents
}

/// Drops connections that ended on their own and queues an `Exit` for each.
fn reconcile_managed(managed: &mut Managed, entries: &[ProcessEntry]) {
    let ended = managed
        .processes
        .iter_mut()
        .filter_map(|(key, process)| match process.child.as_mut() {
            Some(child) => match child.try_wait() {
                Ok(Some(status)) => Some((key.clone(), status.code())),
                _ => None,
            },
            // An empty table is a failed scan, not proof that anything ended.
            None => (!entries.is_empty() && !record_matches_process(&process.record, entries))
                .then(|| (key.clone(), None)),
        })
        .collect::<Vec<_>>();
    if ended.is_empty() {
        return;
    }
    for (profile_key, code) in ended {
        let mut process = managed.processes.remove(&profile_key).unwrap();
        process.feed.poll();
        managed.exits.push(Exit {
            profile_key,
            code,
            feed: process.feed,
        });
    }
    persist_process_registry(&managed.processes);
}

fn memory_stop_target(
    entries: &[ProcessEntry],
    managed: &HashMap<String, ManagedProcess>,
    limit_kib: u64,
) -> Option<(String, Vec<ProcessEntry>)> {
    let mut children: HashMap<u32, Vec<&ProcessEntry>> = HashMap::new();
    for entry in entries {
        children.entry(entry.parent_pid).or_default().push(entry);
    }
    let mut total = 0;
    let mut largest = 0;
    let mut target = None;
    for process in managed.values() {
        let record = &process.record;
        if record.pid <= 1
            || record.pid as i32 != record.process_group_id
            || !record_matches_process(record, entries)
        {
            continue;
        }
        let mut pending = vec![entries.iter().find(|entry| entry.pid == record.pid)?];
        let mut tree = Vec::new();
        let mut seen = HashSet::new();
        let mut rss = 0;
        while let Some(entry) = pending.pop() {
            if !seen.insert(entry.pid) || entry.pid <= 1 || entry.pid == std::process::id() {
                continue;
            }
            rss += entry.rss_kib;
            tree.push(entry.clone());
            if let Some(descendants) = children.get(&entry.pid) {
                pending.extend(descendants);
            }
        }
        total += rss;
        if rss > largest {
            largest = rss;
            target = Some((record.profile_key.clone(), tree));
        }
    }
    target.filter(|_| total > limit_kib)
}

#[cfg(target_os = "macos")]
fn mac_metric(name: &std::ffi::CStr) -> Option<u64> {
    let mut value = 0u64;
    let mut size = std::mem::size_of_val(&value);
    let result = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            (&mut value as *mut u64).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    (result == 0).then_some(value)
}

pub const LOW_MEMORY: &str = "This Mac is critically low on memory. Connecting once it clears.";

/// Why a connection can't start at this kernel pressure level (2 warning, 4 critical).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn memory_refusal(level: u64) -> Option<&'static str> {
    (level >= 4).then_some(LOW_MEMORY)
}

#[cfg(target_os = "macos")]
pub fn memory_level() -> u64 {
    mac_metric(c"kern.memorystatus_vm_pressure_level").unwrap_or(0)
}

#[cfg(target_os = "macos")]
pub fn memory_limit_kib(pressure: bool) -> u64 {
    let ram = mac_metric(c"hw.memsize")
        .filter(|bytes| *bytes > 0)
        .unwrap_or(16 << 30);
    ram / 1024 / if pressure { 4 } else { 2 }
}

fn same_process(before: &ProcessEntry, after: &ProcessEntry) -> bool {
    before.pid == after.pid
        && before.process_group_id == after.process_group_id
        && before.started_at == after.started_at
}

/// Stops the largest managed connection when all of them together exceed the
/// limit. Returns its profile key and what to tell the user.
pub fn check_memory(state: &AgentProcesses, limit_kib: u64) -> Option<(String, String)> {
    if state.0.lock().unwrap().processes.is_empty() {
        return None;
    }
    if let Some(dir) = log_dir() {
        prune_old_logs(&dir);
    }
    let sample = || {
        let entries = scan_process_table_uncached();
        let mut managed = state.0.lock().unwrap();
        reconcile_managed(&mut managed, &entries);
        memory_stop_target(&entries, &managed.processes, limit_kib)
    };
    let (profile, first) = sample()?;
    std::thread::sleep(Duration::from_secs(1));
    let (confirmed, tree) = sample()?;
    if profile != confirmed || !same_process(first.first()?, tree.first()?) {
        return None;
    }
    let root = &tree[0];
    let rss_mib = tree.iter().map(|entry| entry.rss_kib).sum::<u64>() / 1024;
    let message = format!("Stopping {profile} (PID {}, {rss_mib} MiB RSS). Desktop connections exceeded {} MiB combined. Choose Resume when memory use settles.", root.pid, limit_kib / 1024);
    signal_process_group(root.process_group_id, libc::SIGTERM);
    for entry in &tree {
        if entry.process_group_id != root.process_group_id {
            signal_process(entry.pid, libc::SIGTERM);
        }
    }
    if let Some(path) = log_path() {
        if let Ok(mut file) = File::options()
            .create(true)
            .append(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)
        {
            let _ = writeln!(file, "[desktop] {message}");
        }
    }
    std::thread::sleep(Duration::from_millis(EXIT_STOP_TIMEOUT_MS));
    let survivors = scan_process_table_uncached();
    for entry in &tree {
        if survivors.iter().any(|live| same_process(entry, live)) {
            signal_process(entry.pid, libc::SIGKILL);
        }
    }
    Some((profile, message))
}

// Matches the CLI profile key pattern ^[a-z][a-z0-9_-]*$. The key is
// interpolated into a shell string, so this strict check is the injection guard.
fn is_valid_profile_key(key: &str) -> bool {
    let mut chars = key.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_lowercase()
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

pub enum Started {
    Spawned,
    /// Another process on this machine already runs this profile.
    Elsewhere,
}

pub const CLI_NOT_FOUND: &str = "cli-not-found";

pub fn start(state: &AgentProcesses, profile_key: &str) -> Result<Started, String> {
    if !is_valid_profile_key(profile_key) {
        return Err("invalid-profile-key".into());
    }
    let launch = cli_launch().ok_or(CLI_NOT_FOUND)?;

    let mut guard = state.0.lock().unwrap();
    if guard.quitting {
        return Err("Convoy is quitting.".into());
    }
    let entries = scan_process_table_uncached();
    if entries.is_empty() {
        return Err("Cannot verify running connections. Try again.".into());
    }
    #[cfg(target_os = "macos")]
    if let Some(refusal) = memory_refusal(memory_level()) {
        return Err(refusal.into());
    }
    reconcile_managed(&mut guard, &entries);
    if guard.processes.contains_key(profile_key) {
        return Ok(Started::Spawned);
    }
    if discover_local_agents(&entries)
        .iter()
        .any(|agent| agent.profile_key.as_deref() == Some(profile_key))
    {
        return Ok(Started::Elsewhere);
    }

    let log = open_log(&launch, profile_key);
    let events = events_path(profile_key);
    let stdout = events.as_ref().and_then(|path| {
        let file = File::options()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)
            .ok()?;
        file.set_len(0).ok()?;
        Some(file)
    });

    // NEVER use an interactive shell (-i) here: without a controlling TTY the
    // kernel stops it (SIGTTIN, state T) before it runs anything.
    // Own process group: the shell wrapper forks the actual CLI, so signals
    // must target the group or the CLI survives the shell's death.
    let mut child = Command::new(login_shell())
        .arg("-lc")
        .arg(format!("{launch} connect --json --profile {profile_key}"))
        .stdin(Stdio::null())
        .stdout(stdout.map(Stdio::from).unwrap_or_else(Stdio::null))
        .stderr(log.map(Stdio::from).unwrap_or_else(Stdio::null))
        .process_group(0)
        .spawn()
        .map_err(|error| error.to_string())?;
    let pid = child.id();
    let Some(entry) = process_entry(pid) else {
        // Without a stable process identity the child cannot be recovered
        // safely after a crash. It has only just spawned, so fail fast
        // instead of leaving an untracked connection.
        signal_process_group(pid as i32, libc::SIGKILL);
        let _ = child.wait();
        return Err("Could not read the spawned agent process".into());
    };
    guard.processes.insert(
        profile_key.to_string(),
        ManagedProcess {
            record: ManagedProcessRecord {
                profile_key: profile_key.to_string(),
                pid,
                process_group_id: entry.process_group_id,
                started_at: entry.started_at,
            },
            child: Some(child),
            feed: EventFeed::new(events),
        },
    );
    persist_process_registry(&guard.processes);
    Ok(Started::Spawned)
}

/// The shell text that runs the CLI. Dev builds started with
/// `CONVOY_DESKTOP_CLI=convoy-dev` run it from this source checkout.
pub fn cli_launch() -> Option<String> {
    if cfg!(debug_assertions) && std::env::var("CONVOY_DESKTOP_CLI").as_deref() == Ok("convoy-dev") {
        return dev_cli_command();
    }
    crate::agents::run_login_shell("command -v convoy")
        .is_ok_and(|output| output.status.success())
        .then(|| "convoy".to_string())
}

/// Dev builds run the CLI straight from the source checkout the app was
/// compiled in (CARGO_MANIFEST_DIR = apps/desktop/src-tauri → repo root is
/// three levels up). Paths are single-quoted for the shell string.
pub fn dev_cli_command() -> Option<String> {
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let root = manifest.ancestors().nth(3)?;
    let tsx = root.join("node_modules/.bin/tsx");
    let entry = root.join("apps/cli/bin/convoy.ts");
    if !tsx.exists() || !entry.exists() {
        return None;
    }
    Some(format!("'{}' '{}'", tsx.display(), entry.display()))
}

pub fn log_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|home| home.join(".config").join("convoy").join("logs"))
}

fn today_string() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe {
        libc::localtime_r(&now, &mut tm);
    }
    format!(
        "{:04}-{:02}-{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday
    )
}

/// One file per local day. A run that crosses midnight keeps writing to the
/// day it started on (the fd is fixed at spawn) — fine for a debug log.
fn log_path() -> Option<PathBuf> {
    log_dir().map(|dir| dir.join(format!("desktop-agent-{}.log", today_string())))
}

/// Runner events of the profile's current connection, restarted with it.
fn events_path(profile_key: &str) -> Option<PathBuf> {
    log_dir().map(|dir| dir.join(format!("desktop-events-{profile_key}.ndjson")))
}

const LOG_RETENTION_DAYS: u64 = 7;

fn prune_old_logs(dir: &PathBuf) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let cutoff = SystemTime::now() - Duration::from_secs(LOG_RETENTION_DAYS * 24 * 60 * 60);
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        // Never deleted for age: a quiet connection still has its file open.
        if name.starts_with("desktop-events-") {
            truncate_log_if_oversized(&entry.path());
            continue;
        }
        if !name.starts_with("desktop-agent-") || !name.ends_with(".log") {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|m| m < cutoff)
            .unwrap_or(false);
        if old {
            let _ = std::fs::remove_file(entry.path());
        } else if entry.file_type().is_ok_and(|kind| kind.is_file()) {
            truncate_log_if_oversized(&entry.path());
        }
    }
}

/// Today's log is append-only across every start, so without a cap a long
/// day of verbose agent output grows without bound. Past the cap the file is
/// truncated and restarted rather than rotated.
const LOG_MAX_BYTES: u64 = 64 * 1024 * 1024;

fn truncate_log_if_oversized(path: &PathBuf) {
    let Ok(metadata) = std::fs::metadata(path) else {
        return;
    };
    if metadata.len() <= LOG_MAX_BYTES {
        return;
    }
    let _ = File::options()
        .write(true)
        .truncate(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path);
}

/// Today's log file, for the child's stderr, with a per-start header. Logs
/// older than the retention window are pruned on each start.
fn open_log(launch: &str, profile_key: &str) -> Option<File> {
    let dir = log_dir()?;
    let _ = fs::create_dir_all(&dir);
    prune_old_logs(&dir);
    log_line(&format!(
        "start cmd=`{launch} connect --json --profile {profile_key}` shell={} -lc",
        login_shell()
    ))
}

/// Adds a line of Desktop's own to today's log.
pub fn log_line(line: &str) -> Option<File> {
    let path = log_path()?;
    let _ = fs::create_dir_all(path.parent()?);
    let mut file = File::options()
        .create(true)
        .append(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .ok()?;
    let epoch_s = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = writeln!(file, "[desktop] epoch={epoch_s} {line}");
    Some(file)
}

/// Gracefully stops Desktop's own connections, all of them or one profile's.
/// Connections started elsewhere are left alone.
pub fn stop_managed(state: &AgentProcesses, only: Option<&str>) {
    let entries = scan_process_table_uncached();
    let targets = {
        let mut guard = state.0.lock().unwrap();
        reconcile_managed(&mut guard, &entries);
        take_targets(&mut guard, &entries, only)
    };
    let stopped = targets
        .iter()
        .filter_map(|target| target.agent.profile_key.clone())
        .collect::<Vec<_>>();
    stop_targets(targets, GRACEFUL_STOP_TIMEOUT_MS);
    // The records stay until here so a crash mid-stop can still find them.
    let mut guard = state.0.lock().unwrap();
    for key in stopped {
        guard.processes.remove(&key);
    }
    persist_process_registry(&guard.processes);
}

/// Stops every connection on this machine that uses the profile (sign out).
pub fn stop_everywhere(state: &AgentProcesses, profile_key: &str) {
    stop_managed(state, Some(profile_key));
    let targets = discover_local_agents(&scan_process_table_uncached())
        .into_iter()
        .filter(|agent| agent.profile_key.as_deref() == Some(profile_key))
        .map(|agent| StopTarget { agent, child: None })
        .collect::<Vec<_>>();
    stop_targets(targets, GRACEFUL_STOP_TIMEOUT_MS);
}

fn take_targets(
    managed: &mut Managed,
    entries: &[ProcessEntry],
    only: Option<&str>,
) -> Vec<StopTarget> {
    let discovered = discover_local_agents(entries);
    managed
        .processes
        .iter_mut()
        .filter(|(key, _)| only.is_none_or(|only| only == key.as_str()))
        .filter_map(|(_, process)| {
            let record = &process.record;
            let agent = discovered
                .iter()
                .find(|agent| managed_process_matches_agent(process, agent))
                .cloned()
                // Our own unreaped child: its PID cannot have been reused,
                // so a failed scan must not keep it running.
                .or_else(|| {
                    process.child.as_ref().map(|_| LocalAgent {
                        pid: record.pid,
                        process_group_id: record.process_group_id,
                        profile_key: Some(record.profile_key.clone()),
                        started_at: record.started_at.clone(),
                        process_ids: vec![record.pid],
                        owns_process_group: record.pid as i32 == record.process_group_id,
                    })
                })?;
            Some(StopTarget {
                agent,
                child: process.child.take(),
            })
        })
        .collect()
}

fn managed_process_matches_agent(process: &ManagedProcess, agent: &LocalAgent) -> bool {
    process.record.pid == agent.pid
        && process.record.process_group_id == agent.process_group_id
        && process.record.started_at == agent.started_at
        && agent.profile_key.as_deref() == Some(process.record.profile_key.as_str())
}

struct StopTarget {
    agent: LocalAgent,
    child: Option<Child>,
}

fn signal_process_group(process_group_id: i32, signal: libc::c_int) {
    unsafe {
        libc::kill(-process_group_id, signal);
    }
}

fn signal_process(pid: u32, signal: libc::c_int) {
    unsafe {
        libc::kill(pid as libc::pid_t, signal);
    }
}

fn signal_target(target: &LocalAgent, signal: libc::c_int) {
    if target.owns_process_group {
        signal_process_group(target.process_group_id, signal);
        return;
    }
    for pid in &target.process_ids {
        signal_process(*pid, signal);
    }
}

fn process_exists(pid: libc::pid_t) -> bool {
    unsafe { libc::kill(pid, 0) == 0 }
}

fn target_is_alive(target: &mut StopTarget) -> bool {
    if let Some(child) = target.child.as_mut() {
        let _ = child.try_wait();
    }
    if target.agent.owns_process_group {
        return process_exists(-target.agent.process_group_id);
    }
    target
        .agent
        .process_ids
        .iter()
        .any(|pid| process_exists(*pid as libc::pid_t))
}

/// SIGTERM all targets first, then escalate stragglers to SIGKILL after one
/// shared timeout. Desktop-owned groups are signalled as a whole; for a
/// discovered process whose group leader is unrelated, only the identified
/// `convoy connect` processes are touched.
fn stop_targets(mut targets: Vec<StopTarget>, timeout_ms: u64) {
    for target in &targets {
        signal_target(&target.agent, libc::SIGTERM);
    }
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        targets.retain_mut(target_is_alive);
        if targets.is_empty() || Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    for target in &targets {
        signal_target(&target.agent, libc::SIGKILL);
    }
    for mut target in targets {
        if let Some(child) = target.child.as_mut() {
            let _ = child.wait();
        }
    }
    // The shared scan may still list what was just stopped.
    *PROCESS_TABLE_CACHE.lock().unwrap() = None;
}

/// What the menu shows for one managed connection.
pub struct ManagedStatus {
    pub profile_key: String,
    pub status: Option<Status>,
    pub runs: usize,
}

pub fn has_active_runs(state: &AgentProcesses, key: &str) -> bool {
    let mut guard = state.0.lock().unwrap();
    let Some(process) = guard.processes.get_mut(key) else { return false };
    process.feed.poll();
    !process.feed.threads.is_empty()
}

/// Reads new runner events and reaps children that exited. Forks nothing.
pub fn poll(state: &AgentProcesses) -> (Vec<ManagedStatus>, Vec<Exit>) {
    let mut guard = state.0.lock().unwrap();
    reconcile_managed(&mut guard, &[]);
    let mut statuses = guard
        .processes
        .iter_mut()
        .map(|(key, process)| {
            process.feed.poll();
            ManagedStatus {
                profile_key: key.clone(),
                status: process.feed.status,
                runs: process.feed.threads.len(),
            }
        })
        .collect::<Vec<_>>();
    statuses.sort_by(|a, b| a.profile_key.cmp(&b.profile_key));
    (statuses, std::mem::take(&mut guard.exits))
}

/// Profile keys connected by something other than this Desktop, such as a
/// terminal. Scans the process table, so callers must not run it on every tick.
pub fn connected_elsewhere(state: &AgentProcesses) -> Vec<String> {
    let entries = scan_process_table();
    let mut guard = state.0.lock().unwrap();
    reconcile_managed(&mut guard, &entries);
    let mut keys = discover_local_agents(&entries)
        .into_iter()
        .filter(|agent| {
            !guard
                .processes
                .values()
                .any(|process| managed_process_matches_agent(process, agent))
        })
        .filter_map(|agent| agent.profile_key)
        .collect::<Vec<_>>();
    keys.sort();
    keys.dedup();
    keys
}

// Called from the RunEvent::Exit handler so Quit never orphans an agent.
pub fn kill_agents(state: &AgentProcesses) {
    let entries = scan_process_table_uncached();
    let targets = {
        let mut guard = state.0.lock().unwrap();
        guard.quitting = true;
        reconcile_managed(&mut guard, &entries);
        let targets = take_targets(&mut guard, &entries, None);
        guard.processes.clear();
        targets
    };
    stop_targets(targets, EXIT_STOP_TIMEOUT_MS);
    persist_process_registry(&HashMap::new());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connects_under_memory_warning_but_not_critical_pressure() {
        assert_eq!(memory_refusal(1), None);
        assert_eq!(memory_refusal(2), None);
        assert_eq!(memory_refusal(4), Some(LOW_MEMORY));
    }

    #[test]
    fn parses_process_identity_and_profile() {
        let entry = parse_ps_line(
            "34649 1 34649 Thu Jul 16 17:35:50 2026 1234 node /repo/apps/cli/bin/convoy.ts connect --json --profile os-local",
        )
        .expect("valid ps row");

        assert_eq!(entry.pid, 34649);
        assert_eq!(entry.parent_pid, 1);
        assert_eq!(entry.process_group_id, 34649);
        assert_eq!(entry.started_at, "Thu Jul 16 17:35:50 2026");
        assert_eq!(entry.profile_key.as_deref(), Some("os-local"));
        assert!(entry.is_connection);
        assert_eq!(entry.rss_kib, 1234);
    }

    #[test]
    fn recognizes_equals_profile_syntax() {
        let command = "node /usr/local/lib/node_modules/@useconvoy/cli/dist/bin/convoy.js connect --profile=os-local";

        assert_eq!(extract_profile_key(command).as_deref(), Some("os-local"));
        assert!(is_convoy_connect(command));
    }

    #[test]
    fn ignores_unrelated_processes_in_a_convoy_checkout() {
        let command = "node /repo/convoy/src/apps/web/node_modules/next/dist/bin/next dev";

        assert!(!is_convoy_connect(command));
    }

    #[test]
    fn groups_wrapper_and_worker_as_one_local_connection() {
        let entries = vec![
            parse_ps_line(
                "34649 1 34649 Thu Jul 16 17:35:50 2026 1234 node /repo/apps/cli/bin/convoy.ts connect --json --profile os-local",
            )
            .unwrap(),
            parse_ps_line(
                "34658 34649 34649 Thu Jul 16 17:35:50 2026 1234 node /repo/apps/cli/bin/convoy.ts connect --json --profile os-local",
            )
            .unwrap(),
        ];

        let agents = discover_local_agents(&entries);

        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].pid, 34649);
        assert_eq!(agents[0].process_ids.len(), 2);
        assert_eq!(agents[0].profile_key.as_deref(), Some("os-local"));
        assert!(agents[0].owns_process_group);
    }

    fn temp_log(name: &str, contents: &[u8]) -> PathBuf {
        let path = std::env::temp_dir().join(format!("convoy-test-{}-{}.log", name, std::process::id()));
        fs::write(&path, contents).expect("write temp log");
        path
    }

    /// Writing a 64 MiB fixture just to see it deleted is not worth the test
    /// runtime, so this pins the side of the cap that matters for every normal
    /// start: a log under the limit is never truncated.
    #[test]
    fn keeps_a_log_under_the_size_cap() {
        let path = temp_log("under-cap", &vec![b'x'; 128]);

        truncate_log_if_oversized(&path);

        assert_eq!(fs::metadata(&path).expect("metadata").len(), 128);

        let _ = fs::remove_file(path);
    }

    // Unlike keeps_a_log_under_the_size_cap, this keeps a writer open across maintenance.
    #[test]
    fn caps_live_logs_even_after_midnight() {
        let dir = std::env::temp_dir().join(format!("convoy-logs-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("desktop-agent-2026-07-16.log");
        let mut writer = File::options()
            .create(true)
            .append(true)
            .open(&path)
            .unwrap();
        writer.set_len(LOG_MAX_BYTES + 1).unwrap();
        prune_old_logs(&dir);
        writer.write_all(b"next").unwrap();
        let size = writer.metadata().unwrap().len();
        fs::remove_dir_all(dir).unwrap();
        assert_eq!(size, 4);
    }

    // groups_wrapper_and_worker_as_one_local_connection has no managed root or detached group.
    #[test]
    fn pressure_counts_detached_descendants_but_not_unmanaged_or_reused_pids() {
        let mut entries = vec![
            parse_ps_line(
                "123 1 123 Thu Jul 16 17:35:50 2026 100 node convoy.js connect --profile local",
            )
            .unwrap(),
            parse_ps_line("125 124 124 Thu Jul 16 17:35:50 2026 500 tool").unwrap(),
            parse_ps_line("124 123 124 Thu Jul 16 17:35:50 2026 400 codex").unwrap(),
            parse_ps_line(
                "126 1 126 Thu Jul 16 17:35:50 2026 9000 node convoy.js connect --profile other",
            )
            .unwrap(),
        ];
        let record = ManagedProcessRecord {
            profile_key: "local".into(),
            pid: 123,
            process_group_id: 123,
            started_at: entries[0].started_at.clone(),
        };
        let managed = HashMap::from([(
            "local".into(),
            ManagedProcess {
                record,
                child: None,
                feed: EventFeed::default(),
            },
        )]);
        assert!(memory_stop_target(&entries, &managed, 1000).is_none());
        let (profile, tree) = memory_stop_target(&entries, &managed, 999).expect("over budget");
        assert_eq!(profile, "local");
        assert_eq!(
            tree.iter().map(|entry| entry.pid).collect::<HashSet<_>>(),
            HashSet::from([123, 124, 125])
        );
        entries[0].started_at = "different start".into();
        assert!(memory_stop_target(&entries, &managed, 999).is_none());
    }

    // Unlike rejects_reused_pid_with_a_different_start_time, there is no process row to compare.
    #[test]
    fn missing_snapshot_does_not_orphan_a_managed_connection() {
        let record = ManagedProcessRecord {
            profile_key: "local".into(),
            pid: 123,
            process_group_id: 123,
            started_at: "Thu Jul 16 17:35:50 2026".into(),
        };
        let mut managed = Managed::default();
        managed.processes.insert(
            "local".into(),
            ManagedProcess {
                record,
                child: None,
                feed: EventFeed::default(),
            },
        );
        reconcile_managed(&mut managed, &[]);
        assert!(managed.processes.contains_key("local"));
        assert!(managed.exits.is_empty());
    }

    #[test]
    fn rejects_reused_pid_with_a_different_start_time() {
        let entries = vec![parse_ps_line(
            "34649 1 34649 Fri Jul 24 15:00:00 2026 1234 node /repo/apps/cli/bin/convoy.ts connect --json --profile os-local",
        )
        .unwrap()];
        let record = ManagedProcessRecord {
            profile_key: "os-local".to_string(),
            pid: 34649,
            process_group_id: 34649,
            started_at: "Thu Jul 16 17:35:50 2026".to_string(),
        };

        assert!(!record_matches_process(&record, &entries));
    }

    // The other cases feed synthetic rows; this one needs a real process and the shared scan.
    #[test]
    fn a_stopped_connection_is_gone_from_the_next_shared_scan() {
        let child = Command::new("/bin/sleep")
            .arg("30")
            .process_group(0)
            .spawn()
            .unwrap();
        let pid = child.id();
        assert!(scan_process_table_uncached().iter().any(|entry| entry.pid == pid));
        let agent = LocalAgent {
            pid,
            process_group_id: pid as i32,
            profile_key: None,
            started_at: String::new(),
            process_ids: vec![pid],
            owns_process_group: true,
        };
        stop_targets(vec![StopTarget { agent, child: Some(child) }], 2_000);
        assert!(!scan_process_table().iter().any(|entry| entry.pid == pid));
    }
}
