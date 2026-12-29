//! Desktop owns the setup window. The CLI service owns enrollment and project workers.
use crate::connections::{Row, State};
use crate::{agents, config, supervisor};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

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

fn request(input: &Value) -> Result<Value, String> {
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

#[tauri::command]
pub async fn desktop_request(window: tauri::WebviewWindow, input: Value) -> Result<Value, String> {
    // Settings lists the projects on its own whenever it gets the focus, and saves the number when it loses it, so neither may take it.
    let passive = matches!(input["op"].as_str(), Some("projects" | "concurrency" | "settings" | "agents"));
    let result = tauri::async_runtime::spawn_blocking(move || {
        if crate::show_onboarding() && saved().is_some() {
            return Err("This Mac already has a Desktop enrollment. Use a separate macOS account to test a new connection.".into());
        }
        let pending = approval_path().ok_or("Missing home directory")?;
        match input["op"].as_str() {
            Some("remember") => return save_approval(&pending, &input["account"]).map(|_| Value::Null),
            Some("forget") => return forget_approval(&pending).map(|_| Value::Null),
            _ => {}
        }
        if matches!(input["op"].as_str(), Some("settings" | "update" | "pause" | "location" | "signOut" | "add" | "stopRun")) {
            let computer = saved().ok_or("No Desktop enrollment")?;
            if input["url"] != computer.url || input["environmentId"] != computer.environment_id {
                return Err("This computer changed. Reopen Settings.".into());
            }
        }
        let result = request(&input)?;
        if input["op"] == "signOut" {
            forget_approval(&pending)?;
            std::fs::remove_file(path().ok_or("Missing home directory")?).map_err(|e| e.to_string())?;
        }
        if input["op"] == "connect" {
            let enrollment = &input["enrollment"];
            let computer: Computer = serde_json::from_value(json!({
                "url": enrollment["url"], "environmentId": enrollment["environmentId"],
                "name": enrollment["name"], "agent": input["agent"], "destination": input["destination"],
                "profileKey": result["profileKey"], "projectId": input["project"]["id"],
                "folder": input["project"]["folder"]
            }))
            .map_err(|e| e.to_string())?;
            let file = path().ok_or("Missing home directory")?;
            supervisor::try_write_private_json(&file, &computer).map_err(|e| e.to_string())?;
            forget_approval(&pending)?;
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
        let record: Option<Value> = dirs::home_dir()
            .and_then(|home| std::fs::read(home.join(".convoy/desktop-paused")).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
        record.is_some_and(|item| item["url"] == self.url && item["environmentId"] == self.environment_id)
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
