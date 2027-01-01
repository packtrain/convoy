//! Desktop owns the setup window. The CLI service owns enrollment and project workers.
use crate::connections::{Row, State};
use crate::{agents, config, supervisor};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Computer {
    url: String,
    environment_id: String,
    name: String,
    profile_key: Option<String>,
    project_id: Option<String>,
    folder: Option<String>,
    agent: String,
    pub destination: String,
}

fn path() -> Option<std::path::PathBuf> {
    Some(config::config_path()?.with_file_name("desktop-enrollment.json"))
}

fn approval_path() -> Option<std::path::PathBuf> {
    Some(config::config_path()?.with_file_name("desktop-approval.json"))
}

/// The environment IDs the user answered "Not now" for.
fn declined_path() -> Option<std::path::PathBuf> {
    Some(config::config_path()?.with_file_name("desktop-declined.json"))
}

fn read_json(path: Option<std::path::PathBuf>) -> Value {
    path.and_then(|path| std::fs::read(path).ok()).and_then(|data| serde_json::from_slice(&data).ok()).unwrap_or_default()
}

fn cli_record(name: &str) -> Value {
    read_json(dirs::home_dir().map(|home| home.join(".convoy").join(name)))
}

/// Whether the CLI connected this Mac and the user hasn't said yet if Desktop should manage it.
pub fn undecided() -> bool {
    saved().is_none() && has_undecided(&cli_record("environment.json"), &read_json(declined_path()))
}

/// The connections are the ones the CLI's `enrollments` lists.
fn has_undecided(local: &Value, declined: &Value) -> bool {
    let answered = |id: &Value| declined.as_array().is_some_and(|ids| ids.contains(id));
    local["mode"] == "shared"
        && local["enrollments"].as_array().is_some_and(|items| {
            items.iter().any(|item| item["scope"].is_null() && !answered(&item["environmentId"]))
        })
}

fn read_approval(path: &Path) -> Option<Value> {
    let account: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let enrollment = &account["enrollment"];
    web_url(account["origin"].as_str())?;
    web_url(enrollment["url"].as_str())?;
    for field in ["apiKey", "environmentId", "name"] {
        enrollment[field].as_str()?;
    }
    Some(account)
}

pub fn approval() -> Option<Value> {
    if saved().is_some() {
        return None;
    }
    read_approval(&approval_path()?)
}

fn save_approval(path: &Path, account: &Value) -> Result<(), String> {
    supervisor::try_write_private_json(path, account).map_err(|e| e.to_string())
}

fn forget_approval(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

pub fn saved() -> Option<Computer> {
    serde_json::from_slice(&std::fs::read(path()?).ok()?).ok()
}

fn save(computer: &Computer, approval: &Path) -> Result<(), String> {
    let file = path().ok_or("Missing home directory")?;
    supervisor::try_write_private_json(&file, computer).map_err(|e| e.to_string())?;
    forget_approval(approval)
}

/// A computer the CLI connected, from its reply. It was set up without an agent or a project.
fn adopted(reply: &Value) -> Result<Computer, String> {
    web_url(reply["destination"].as_str()).ok_or("This server has no web address.")?;
    let mut computer = reply.clone();
    computer["agent"] = "".into();
    serde_json::from_value(computer).map_err(|e| e.to_string())
}

pub fn web_url(destination: Option<&str>) -> Option<&str> {
    let value = destination?;
    let url = tauri::Url::parse(value).ok()?;
    matches!(url.scheme(), "https" | "http").then_some(value)
}

fn use_checkout_cli(debug: bool, selection: Option<&str>) -> bool {
    debug && matches!(selection, None | Some("convoy-dev"))
}

fn cli_error(stderr: &[u8]) -> String {
    let message = String::from_utf8_lossy(stderr);
    if message.contains("unknown command 'desktop'") {
        return "Update Convoy CLI to 0.273.0 or later and try again.".into();
    }
    message.trim().to_owned()
}

/// A service before CLI 0.286.0 would pause only Desktop's own projects, and an older CLI doesn't check that.
fn check_pause(input: &Value, status: Option<Value>) -> Result<(), String> {
    if input["paused"] != true {
        return Ok(());
    }
    let status = status.ok_or("The Convoy service didn't answer. Try again.")?;
    if !status["capabilities"].as_array().is_some_and(|items| items.iter().any(|item| item == "desktop-pause-v2")) {
        return Err("Update the Convoy CLI to 0.286.0 or later to pause this Mac.".into());
    }
    Ok(())
}

fn request(input: &Value) -> Result<Value, String> {
    if input["op"] == "pause" {
        // Each try waits 250 ms at most, too short for a busy Mac.
        check_pause(input, (0..4).find_map(|_| service_status()))?;
    }
    let selection = std::env::var("CONVOY_DESKTOP_CLI").ok();
    let cli = if use_checkout_cli(cfg!(debug_assertions), selection.as_deref()) {
        supervisor::dev_cli_command()
            .ok_or("Run pnpm install at the repository root to use the checkout CLI.")?
    } else {
        supervisor::cli_launch()
            .ok_or("Convoy CLI is missing. Install the latest Convoy CLI and retry.")?
    };
    let mut command = Command::new(agents::login_shell());
    command.args(["-lc", &format!("exec {cli} environment desktop")]);
    let output = agents::capture(
        &mut command,
        Duration::from_secs(90),
        true,
        Some(input.to_string().into_bytes()),
    )
    .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(cli_error(&output.stderr));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str(text.lines().last().unwrap_or(""))
        .map_err(|_| "Update the Convoy CLI and retry.".into())
}

static TAKEOVER: Mutex<()> = Mutex::new(());

#[tauri::command]
pub async fn desktop_request(window: tauri::WebviewWindow, input: Value) -> Result<Value, String> {
    // Settings lists the projects on its own whenever it gets the focus, and saves the number when it loses it, so neither may take it.
    let passive = matches!(input["op"].as_str(), Some("projects" | "enrollments" | "concurrency" | "settings" | "agents" | "serviceVersion" | "updateService"));
    let app = window.app_handle().clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        if crate::show_onboarding() && saved().is_some() {
            return Err("This Mac already has a Desktop enrollment. Use a separate macOS account to test a new connection.".into());
        }
        let pending = approval_path().ok_or("Missing home directory")?;
        match input["op"].as_str() {
            Some("serviceVersion") => return Ok(service_version()),
            Some("updateService") => return update_service(&input),
            Some("remember") => return save_approval(&pending, &input["account"]).map(|_| Value::Null),
            Some("decline") => {
                let file = declined_path().ok_or("Missing home directory")?;
                return supervisor::try_write_private_json(&file, &input["environmentIds"]).map(|_| Value::Null).map_err(|e| e.to_string());
            }
            Some("forget") => return forget_approval(&pending).map(|_| Value::Null),
            _ => {}
        }
        if matches!(input["op"].as_str(), Some("settings" | "update" | "pause" | "location" | "signOut" | "add" | "stopRun" | "reconnectSaved")) {
            let computer = saved().ok_or("No Desktop enrollment")?;
            if input["url"] != computer.url || input["environmentId"] != computer.environment_id {
                return Err("This computer changed. Reopen Settings.".into());
            }
        }
        // One takeover at a time, also from a window that was closed since. A second one finds the first one's computer.
        let _takeover = (input["op"] == "adopt").then(|| TAKEOVER.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
        if input["op"] == "adopt" && saved().is_some() {
            return Err("This Mac is already set up. Reopen Settings.".into());
        }
        let result = request(&input)?;
        if input["op"] == "signOut" {
            forget_approval(&pending)?;
            std::fs::remove_file(path().ok_or("Missing home directory")?).map_err(|e| e.to_string())?;
        }
        // Here and not in the window, which may be closed by now. Unsaved, the older profile only stays listed: it is disconnected.
        if let (true, Some(key)) = (result["kept"] == false, input["profileKey"].as_str()) {
            let dropped = crate::drop_profile(&app.state::<crate::connections::Connections>(), key.to_string()).recv();
            if !matches!(dropped, Ok(Ok(()))) {
                supervisor::log_line(&format!("{key} couldn't be removed from Desktop: {dropped:?}"));
            }
        }
        if input["op"] == "connect" {
            let enrollment = &input["enrollment"];
            let computer: Computer = serde_json::from_value(json!({
                "url": enrollment["url"], "environmentId": enrollment["environmentId"],
                "name": enrollment["name"], "agent": input["agent"], "destination": input["destination"],
                "profileKey": result["profileKey"], "projectId": input["project"]["id"],
                // A project the CLI added before keeps its own folder.
                "folder": result.get("folder").unwrap_or(&input["project"]["folder"])
            }))
            .map_err(|e| e.to_string())?;
            save(&computer, &pending)?;
        }
        if input["op"] == "adopt" && result["removed"] != true {
            save(&adopted(&result)?, &pending)?;
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?;
    if !passive {
        let _ = window.set_focus();
    }
    result
}

impl Computer {
    pub fn paused(&self) -> bool {
        self.is_paused(&cli_record("desktop-paused"), &cli_record("environment.json"))
    }

    /// As the CLI's `pausedDesktop`: a pause ends with its enrollment.
    fn is_paused(&self, record: &Value, local: &Value) -> bool {
        let names = |item: &Value| item["url"] == self.url && item["environmentId"] == self.environment_id;
        names(record) && local["enrollments"].as_array().is_some_and(|items| items.iter().any(names))
    }

    pub fn set_paused(&self, paused: bool) -> Result<(), String> {
        request(&json!({"op":"pause", "url":self.url, "environmentId":self.environment_id, "paused":paused})).map(|_| ())
    }

    /// Its project's folder now, else the one it was set up with.
    pub fn work_folder(self) -> Option<String> {
        let registered = self.profile_key.as_deref().and_then(config::project_folder);
        registered.or(self.folder)
    }

    pub fn resume(&self) {
        if let Err(error) =
            request(&json!({"op":"resume", "url":self.url, "environmentId":self.environment_id}))
        {
            eprintln!("[desktop] {error}");
        }
    }

    pub fn status(&self) -> Row {
        let status = service_status().unwrap_or(Value::Null);
        let enrollment = status["enrollments"].as_array().and_then(|items| {
            items.iter().find(|item| {
                item["url"] == self.url && item["environmentId"] == self.environment_id
            })
        });
        let worker = self.profile_key.as_ref().and_then(|key| {
            status["profiles"]
                .as_array()?
                .iter()
                .find(|item| item["profile"] == *key)
        });
        let state = match enrollment.and_then(|item| item["state"].as_str()) {
            _ if self.paused() => State::Paused,
            Some("online") => State::Online,
            Some("connecting") => State::Connecting,
            Some("deleted") => State::Halted("Enrollment removed.".into()),
            Some("conflict") => State::Halted("Connected elsewhere.".into()),
            _ => State::Retrying,
        };
        Row {
            name: self.name.clone(),
            state,
            runs: active_runs(enrollment, worker),
        }
    }
}

/// The enrollment counts every project's runs. A service before CLI 0.282.0 reports only each worker's.
fn active_runs(enrollment: Option<&Value>, worker: Option<&Value>) -> usize {
    [enrollment, worker]
        .into_iter()
        .flatten()
        .find_map(|item| item["activeRuns"].as_u64())
        .unwrap_or(0) as usize
}

fn service_version() -> Value {
    let Some(status) = service_status() else { return Value::Null };
    let checkout = use_checkout_cli(cfg!(debug_assertions), std::env::var("CONVOY_DESKTOP_CLI").ok().as_deref());
    let supported = status["capabilities"].as_array().is_some_and(|items| items.iter().any(|item| item == "update-v1"));
    json!({
        "version": status["version"],
        "pendingVersion": status["pendingVersion"],
        "canUpdate": supported && !checkout && status["stopping"] != true,
        "checkout": checkout,
    })
}

fn release_numbers(value: &Value) -> Option<[u32; 3]> {
    let mut parts = value.as_str()?.split('.');
    let mut numbers = [0; 3];
    for number in &mut numbers {
        let part = parts.next()?;
        if !part.bytes().all(|b| b.is_ascii_digit()) { return None; }
        *number = part.parse().ok()?;
    }
    parts.next().is_none().then_some(numbers)
}

fn update_service(input: &Value) -> Result<Value, String> {
    let current = service_version();
    let installed = release_numbers(&current["version"]).ok_or("Service unavailable. Check again.")?;
    let release = release_numbers(&input["release"]).ok_or("Invalid CLI release.")?;
    if current["canUpdate"] != true || !current["pendingVersion"].is_null() || release <= installed {
        return Err("Service status changed. Check again.".into());
    }
    let cli = supervisor::cli_launch().ok_or("Convoy CLI is missing.")?;
    let [major, minor, patch] = release;
    let mut command = Command::new(agents::login_shell());
    command.args(["-lc", &format!("exec {cli} update --release {major}.{minor}.{patch}")]);
    let output = agents::capture(&mut command, Duration::from_secs(300), true, None)
        .map_err(|_| "Could not finish the CLI update. Check the service version and try again.")?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr);
        eprintln!("Convoy update: {message}");
        if message.contains("different installation") || message.contains("predates automatic updates") {
            return Err("Automatic restart unavailable. Restart the service when idle using the updated CLI.".into());
        }
        return Err("Couldn’t complete the update. Run convoy update in Terminal for details.".into());
    }
    Ok(Value::Null)
}

// The same newline-delimited hello and status as convoy service status. No child process per tick.
fn service_status() -> Option<Value> {
    let mut socket =
        UnixStream::connect(dirs::home_dir()?.join(".convoy/service/control.sock")).ok()?;
    let timeout = Some(Duration::from_millis(250));
    socket.set_read_timeout(timeout).ok()?;
    socket.set_write_timeout(timeout).ok()?;
    socket
        .write_all(
            b"{\"v\":1,\"id\":\"1\",\"op\":\"hello\"}\n{\"v\":1,\"id\":\"2\",\"op\":\"status\"}\n",
        )
        .ok()?;
    let mut lines = BufReader::new(socket.take(270_000)).lines();
    let _hello = lines.next()?.ok()?;
    let status: Value = serde_json::from_str(&lines.next()?.ok()?).ok()?;
    (status["ok"] == true && status["id"] == "2").then_some(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The checkout check ends before approval. Restart must preserve only unfinished setup.
    #[test]
    fn approval_survives_restart_until_discarded() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("approval-{}", std::process::id()));
        let path = dir.join("approval.json");
        let account = json!({"origin":"https://web.example.org","enrollment":{
            "url":"https://api.example.org","environmentId":"env","apiKey":"test","name":"Mac"
        }});
        save_approval(&path, &account).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(read_approval(&path).unwrap(), account);
        forget_approval(&path).unwrap();
        forget_approval(&path).unwrap();
        assert!(read_approval(&path).is_none());
        std::fs::remove_dir(dir).unwrap();
    }

    // The approval test covers what setup saves. A computer the CLI connected has no agent, project or folder.
    #[test]
    fn takes_over_a_computer_the_cli_connected() {
        let reply = json!({"url":"https://api.example.org","environmentId":"env","name":"Mac","destination":"https://web.example.org"});
        let computer = adopted(&reply).unwrap();
        assert_eq!((computer.name.as_str(), computer.agent.as_str()), ("Mac", ""));
        assert!(computer.profile_key.is_none() && computer.project_id.is_none() && computer.folder.is_none());
        assert!(adopted(&json!({"url":"https://api.example.org","environmentId":"env","name":"Mac","destination":"file:///tmp"})).is_err());
    }

    // The takeover test starts after the user agreed. This decides whether the first window asks at all.
    #[test]
    fn offers_a_connection_once_and_a_later_one_again() {
        let local = |mode: &str, items: Value| json!({"mode": mode, "enrollments": items});
        let mac = json!({"url":"https://api.example.org","environmentId":"env","apiKey":"test"});
        assert!(has_undecided(&local("shared", json!([mac])), &Value::Null));
        assert!(!has_undecided(&local("shared", json!([mac])), &json!(["env"])));
        assert!(has_undecided(&local("shared", json!([mac])), &json!(["before"])));
        assert!(!has_undecided(&local("isolated", json!([mac])), &Value::Null));
        assert!(!has_undecided(&local("shared", json!([{"environmentId":"team","scope":"team"}])), &Value::Null));
        assert!(!has_undecided(&Value::Null, &Value::Null));
    }

    // The menu test starts from a finished row. A pause left by an enrollment that is gone, or that an old service can't do, is neither (OS-3412).
    #[test]
    fn a_pause_needs_its_enrollment_and_a_service_that_pauses_everything() {
        let mac = json!({"url":"https://api.example.org","environmentId":"env","name":"Mac","destination":"https://web.example.org"});
        let computer = adopted(&mac).unwrap();
        assert!(computer.is_paused(&mac, &json!({"enrollments": [mac]})));
        assert!(!computer.is_paused(&mac, &json!({"enrollments": []})));
        assert!(!computer.is_paused(&Value::Null, &json!({"enrollments": [mac]})));
        let pause = |paused| json!({"op": "pause", "paused": paused});
        let service = |capability| Some(json!({"capabilities": [capability]}));
        assert!(check_pause(&pause(true), service("desktop-pause-v1")).unwrap_err().contains("0.286.0"));
        assert!(check_pause(&pause(false), service("desktop-pause-v1")).is_ok());
        assert!(check_pause(&pause(true), service("desktop-pause-v2")).is_ok());
        // No answer could be an old service that is slow.
        assert!(check_pause(&pause(true), None).is_err());
        assert!(check_pause(&pause(false), None).is_ok());
    }

    // The tray summary test starts from finished rows, not from the service's status.
    #[test]
    fn counts_runs_of_every_project_not_only_the_first() {
        let worker = json!({"activeRuns": 0});
        assert_eq!(active_runs(Some(&json!({"activeRuns": 1})), Some(&worker)), 1);
        assert_eq!(active_runs(Some(&json!({"state": "online"})), Some(&json!({"activeRuns": 2}))), 2);
        assert_eq!(active_runs(None, None), 0);
    }

    // Selection tests do not execute the checkout CLI. This check needs pnpm dependencies.
    #[test]
    #[ignore = "requires a development checkout with a login shell and Node"]
    fn checkout_cli_accepts_desktop_check() {
        let result =
            request(&json!({"op": "check", "url": "https://setup.example.invalid"})).unwrap();
        assert!(result["hostname"].is_string());
    }

    // The startup override test covers window selection, not which CLI handles setup.
    #[test]
    fn debug_setup_uses_the_matching_cli_by_default() {
        assert!(use_checkout_cli(true, None));
        assert!(use_checkout_cli(true, Some("convoy-dev")));
        assert!(!use_checkout_cli(true, Some("convoy")));
        assert!(!use_checkout_cli(false, None));
        assert!(!use_checkout_cli(false, Some("convoy-dev")));
    }

    // CLI selection cannot tell us whether the installed binary supports Desktop.
    #[test]
    fn old_cli_reports_an_upgrade_instead_of_suggesting_stop() {
        let message = cli_error(b"error: unknown command 'desktop' (Did you mean stop?)");
        assert!(message.contains("0.273.0"));
        assert_eq!(cli_error(b"Already enrolled.\n"), "Already enrolled.");
    }

    // The tray summary test covers status. Open Convoy also needs the saved browser destination.
    #[test]
    fn only_opens_web_destinations() {
        assert_eq!(web_url(None), None);
        assert_eq!(
            web_url(Some("https://example.org/o/team/AB")),
            Some("https://example.org/o/team/AB")
        );
        assert_eq!(web_url(Some("file:///tmp/example")), None);
        assert_eq!(web_url(Some("convoy-desktop://return")), None);
    }
}
