mod agents;
mod config;
mod connections;
mod events;
mod supervisor;
mod tray;

use std::sync::mpsc::channel;

use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;

use connections::{Command, Connections};

const CONVOY_WEB_URL: &str = "https://app.convoy.build";
const FOLDER_ACCESS_URL: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders";

/// Settings, or onboarding when nothing is connected yet: the webview picks.
const WINDOW: &str = "main";

#[tauri::command]
fn load_config() -> config::ConfigInfo {
    config::load_own(&connections::own_profiles())
}

/// End of onboarding: Desktop runs this profile from now on.
#[tauri::command]
async fn connect_profile(connections: State<'_, Connections>, profile_key: String) -> Result<(), String> {
    let (reply, answer) = channel();
    send(&connections, Command::Connect(profile_key, reply));
    tauri::async_runtime::spawn_blocking(move || answer.recv())
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn set_work_folder(connections: State<'_, Connections>, profile_key: String, folder: String) -> Result<(), String> {
    config::set_work_folder(&profile_key, &folder)?;
    send(&connections, Command::Reconnect(profile_key));
    Ok(())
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
        .inner_size(720.0, 560.0)
        .min_inner_size(640.0, 480.0);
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
            let _ = app.opener().open_url(CONVOY_WEB_URL, None::<&str>);
        }
        "open-folder" => match config::work_folder(&connections::own_profiles()) {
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
        .manage(supervisor::AgentProcesses::default())
        .invoke_handler(tauri::generate_handler![
            load_config,
            config::save_profile,
            agents::detect_agents,
            agents::install_agent,
            connect_profile,
            set_work_folder,
            sign_out,
        ])
        .setup(|app| {
            let app = app.handle();
            set_dock_icon(app, false);
            app.set_menu(app_menu(app)?)?;
            app.manage(connections::spawn(app.clone(), tray::Tray::new(app)?));
            if !config::is_configured() {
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
            RunEvent::Reopen { .. } => open_window(app),
            // Stop every spawned `convoy connect` so Quit never orphans one.
            RunEvent::Exit => supervisor::kill_agents(&app.state::<supervisor::AgentProcesses>()),
            _ => {}
        });
}
