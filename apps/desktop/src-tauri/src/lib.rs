mod agents;
mod config;
mod connections;
mod events;
mod enrollment;
mod supervisor;
mod tray;

use std::sync::mpsc::channel;

use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;

use connections::{Command, Connections};

const FOLDER_ACCESS_URL: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders";

/// Settings, or onboarding when nothing is connected yet: the webview picks.
const WINDOW: &str = "main";

fn onboarding_override(debug: bool, value: Option<&str>) -> bool {
    debug && value == Some("1")
}

fn show_onboarding() -> bool {
    onboarding_override(
        cfg!(debug_assertions),
        std::env::var("CONVOY_DESKTOP_ONBOARDING").ok().as_deref(),
    )
}

#[tauri::command]
fn load_config() -> config::ConfigInfo {
    let approval = enrollment::approval();
    if show_onboarding() || approval.is_some() {
        return config::ConfigInfo { approval, ..Default::default() };
    }
    let mut info = config::load_own(&connections::own_profiles());
    info.computer = enrollment::saved();
    info.offer = config::is_configured() && enrollment::undecided();
    info
}

/// Answers once it is saved, so the next `load_config` has one profile less.
#[tauri::command]
async fn forget_connection(connections: State<'_, Connections>, profile_key: String) -> Result<(), String> {
    let answer = drop_profile(&connections, profile_key);
    tauri::async_runtime::spawn_blocking(move || answer.recv().map_err(|error| error.to_string())?)
        .await
        .map_err(|error| error.to_string())?
}

pub(crate) fn drop_profile(connections: &Connections, profile_key: String) -> std::sync::mpsc::Receiver<Result<(), String>> {
    let (reply, answer) = channel();
    send(connections, Command::Drop(profile_key, reply));
    answer
}

/// Stops the connections before their keys go, so none keeps running signed in.
#[tauri::command]
async fn sign_out(connections: State<'_, Connections>, profile_keys: Vec<String>) -> Result<(), String> {
    let (reply, answer) = channel();
    send(&connections, Command::Forget(profile_keys.clone(), reply));
    tauri::async_runtime::spawn_blocking(move || {
        answer.recv().map_err(|error| error.to_string())?;
        config::sign_out(&profile_keys)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    notifications: bool,
    keep_awake: bool,
}

fn preferences() -> Preferences {
    config::config_path()
        .and_then(|p| std::fs::read(p.with_file_name("desktop-preferences.json")).ok())
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or(Preferences { notifications: true, keep_awake: false })
}

#[tauri::command]
fn desktop_status(state: State<'_, std::sync::Mutex<serde_json::Value>>) -> serde_json::Value {
    let mut status = state.lock().unwrap().clone();
    if let Some(computer) = enrollment::saved() {
        status["paused"] = computer.paused().into();
    }
    status
}

#[tauri::command]
fn desktop_preferences(value: Option<Preferences>) -> Result<Preferences, String> {
    if let Some(next) = value {
        let file = config::config_path().ok_or("Missing home directory")?.with_file_name("desktop-preferences.json");
        supervisor::try_write_private_json(&file, &next).map_err(|e| e.to_string())?;
    }
    Ok(preferences())
}

#[tauri::command]
fn desktop_open(app: AppHandle, action: String, profile: Option<String>) -> Result<(), String> {
    match action.as_str() {
        "folder" => {
            let path = profile.as_deref().and_then(config::project_folder).ok_or("Folder unavailable")?;
            app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
        }
        "logs" => {
            let dir = supervisor::log_dir().ok_or("Missing home directory")?;
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
        }
        "folder-access" | "open-web" | "pause" => { handle_menu_event(&app, &action); Ok(()) }
        _ => Err("Unknown action".into()),
    }
}

fn send(connections: &Connections, command: Command) {
    // Fails only once the supervisor thread is gone, which is at exit.
    let _ = connections.0.send(command);
}

/// Built on demand and destroyed on close, so no webview outlives its window.
fn open_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    set_dock_icon(app, true);
    let window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::default())
        .title("Convoy")
        .inner_size(900.0, if enrollment::saved().is_some() { 720.0 } else { 600.0 })
        .min_inner_size(720.0, 540.0);
    #[cfg(target_os = "macos")]
    let window = window.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    match window.build() {
        Ok(window) => {
            let _ = window.set_focus();
        }
        Err(error) => {
            eprintln!("[desktop] could not open the window: {error}");
            set_dock_icon(app, false);
        }
    }
}

/// The Dock icon and app menu exist only while a window is open.
fn set_dock_icon(app: &AppHandle, visible: bool) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(if visible {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    });
    #[cfg(not(target_os = "macos"))]
    let _ = (app, visible);
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "open-web" => {
            let computer = enrollment::saved();
            let url = enrollment::web_url(computer.as_ref().map(|c| c.destination.as_str()));
            match url {
                Some(url) if app.opener().open_url(url, None::<&str>).is_ok() => {}
                _ => open_window(app),
            }
        }
        "open-folder" => match enrollment::saved().and_then(enrollment::Computer::work_folder).or_else(|| config::work_folder(&connections::own_profiles())) {
            Some(folder) if app.opener().open_path(&folder, None::<&str>).is_ok() => {}
            // Not set up yet, or the folder is gone: Settings can fix both.
            _ => open_window(app),
        },
        "folder-access" => {
            let _ = app.opener().open_url(FOLDER_ACCESS_URL, None::<&str>);
        }
        "pause" => send(&app.state::<Connections>(), Command::Toggle),
        "settings" => open_window(app),
        "quit" => app.exit(0),
        _ => {}
    }
}

/// Shown while a window is open. The Edit menu keeps copy and paste working in inputs.
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let convoy = Submenu::with_items(
        app,
        "Convoy",
        true,
        &[
            &PredefinedMenuItem::about(
                app,
                Some("About Convoy"),
                Some(AboutMetadata {
                    name: Some("Convoy".into()),
                    ..Default::default()
                }),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "open-web", "Open Convoy", true, None::<&str>)?,
            &MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::close_window(app, None)?,
            &PredefinedMenuItem::quit(app, Some("Quit Convoy"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&convoy, &edit])
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .manage(std::sync::Mutex::new(serde_json::Value::Null))
        .manage(supervisor::AgentProcesses::default())
        .invoke_handler(tauri::generate_handler![
            load_config, desktop_status, desktop_preferences, desktop_open,
            enrollment::desktop_request,
            agents::detect_agents,
            agents::install_agent,
            forget_connection,
            sign_out,
        ])
        .setup(|app| {
            let app = app.handle();
            set_dock_icon(app, false);
            app.set_menu(app_menu(app)?)?;
            app.manage(connections::spawn(app.clone(), tray::Tray::new(app)?));
            let computer = enrollment::saved();
            let open_setup = show_onboarding() || enrollment::approval().is_some() || (computer.is_none() && !config::is_configured()) || enrollment::undecided();
            if let Some(computer) = computer {
                std::thread::spawn(move || computer.resume());
            }
            if open_setup {
                open_window(app);
            }
            Ok(())
        })
        .on_menu_event(|app, event| handle_menu_event(app, event.id.as_ref()))
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                set_dock_icon(window.app_handle(), false);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // The last window closed; only Quit, which carries a code, ends the app.
            RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            // Opening Convoy again from Finder or Spotlight: the way in when
            // a crowded menu bar hides the icon.
            #[cfg(target_os = "macos")]
            RunEvent::Opened { urls } if urls.iter().any(|url| url.as_str() == "convoy-desktop://return") => {
                if let Some(window) = app.get_webview_window(WINDOW) {
                    let _ = window.set_focus();
                }
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => open_window(app),
            // Stop every spawned `convoy connect` so Quit never orphans one.
            RunEvent::Exit => supervisor::kill_agents(&app.state::<supervisor::AgentProcesses>()),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    // settings_cover_only_the_profiles_desktop_runs doesn't cover the startup override.
    #[test]
    fn onboarding_override_requires_an_explicit_debug_launch() {
        assert!(super::onboarding_override(true, Some("1")));
        assert!(!super::onboarding_override(true, None));
        assert!(!super::onboarding_override(true, Some("0")));
        assert!(!super::onboarding_override(false, Some("1")));
    }
}
