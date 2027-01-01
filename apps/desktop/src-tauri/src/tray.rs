//! The native menu bar item. Spec: docs/specs/desktop-app.md#menu.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Manager, Wry};

use crate::connections::{Row, Snapshot, State};

const DETAIL_MAX_CHARS: usize = 90;

/// Everything the menu shows, derived from one snapshot.
#[derive(Debug, PartialEq)]
struct View {
    headline: String,
    activity: String,
    details: Vec<String>,
    resume: bool,
    title: String,
}

fn view(snapshot: &Snapshot) -> View {
    let rows = snapshot.rows.iter().chain(snapshot.computer.iter()).collect::<Vec<_>>();
    let count = |wanted: fn(&State) -> bool| rows.iter().filter(|row| wanted(&row.state)).count();
    let connected = count(|state| matches!(state, State::Online | State::Elsewhere));
    let halted = count(|state| matches!(state, State::Halted(_)));
    let runs = rows.iter().map(|row| row.runs).sum::<usize>();
    // On an enrolled computer the button follows its saved pause, not that of Desktop's own connections.
    let computer_paused = snapshot.computer.as_ref().map(|row| row.state == State::Paused);
    let headline = if let Some(busy) = snapshot.busy {
        busy.into()
    } else if rows.is_empty() && !snapshot.configured {
        "Not connected".into()
    } else if computer_paused.map_or(snapshot.paused, |paused| paused && (snapshot.paused || snapshot.rows.is_empty())) {
        "Paused".into()
    } else if connected == rows.len() {
        "Connected".into()
    } else if connected > 0 {
        format!("Connected ({connected} of {})", rows.len())
    } else if count(|state| *state == State::Retrying) > 0 {
        "Offline. Reconnecting…".into()
    } else if count(|state| *state == State::Connecting) > 0 {
        "Connecting…".into()
    } else {
        "Not connected".into()
    };
    let activity = match runs {
        0 => "No active runs".into(),
        1 => "1 active run".into(),
        runs => format!("{runs} active runs"),
    };
    View {
        headline,
        activity: if snapshot.low_memory {
            format!("{activity}. Low memory, new runs may wait")
        } else {
            activity
        },
        details: rows.iter().filter_map(|row| detail(row, rows.len())).collect(),
        resume: computer_paused.unwrap_or(snapshot.paused || halted == rows.len()),
        title: if halted > 0 || snapshot.folder_blocked {
            "!".into()
        } else if runs > 0 {
            runs.to_string()
        } else {
            String::new()
        },
    }
}

/// A line for each connection the headline alone would misrepresent.
fn detail(row: &Row, total: usize) -> Option<String> {
    let text = match &row.state {
        State::Online => return None,
        State::Connecting | State::Retrying | State::Paused if total == 1 => return None,
        State::Paused => "paused",
        State::Connecting => "connecting…",
        State::Retrying => "offline, reconnecting…",
        State::Elsewhere => "connected outside Convoy Desktop",
        State::Waiting(message) if message == crate::supervisor::CLI_NOT_FOUND => "the Convoy CLI isn't installed",
        State::Waiting(message) | State::Halted(message) => message.lines().next().unwrap_or_default(),
    };
    let line = format!("{}: {text}", row.name);
    if line.chars().count() <= DETAIL_MAX_CHARS {
        return Some(line);
    }
    Some(line.chars().take(DETAIL_MAX_CHARS - 1).chain(['…']).collect())
}

/// Updated in place: replacing the menu would close it while it is open.
pub struct Tray {
    app: AppHandle,
    icon: TrayIcon,
    menu: Menu<Wry>,
    headline: MenuItem<Wry>,
    activity: MenuItem<Wry>,
    details: Vec<MenuItem<Wry>>,
    /// In the menu only while a folder is blocked.
    folder: MenuItem<Wry>,
    folder_shown: bool,
    toggle: MenuItem<Wry>,
    /// Whether the toggle currently reads Resume.
    pub resumes: bool,
}

/// Details go right below the headline and the activity.
const FIRST_DETAIL: usize = 2;

impl Tray {
    pub fn new(app: &AppHandle) -> tauri::Result<Self> {
        let item = |id: &str, text: &str, enabled| MenuItem::with_id(app, id, text, enabled, None::<&str>);
        let headline = item("headline", "Connecting…", false)?;
        let activity = item("activity", "No active runs", false)?;
        let toggle = item("pause", "Pause", false)?;
        let folder = item("folder-access", "Convoy can't read your work folder. Fix…", true)?;
        let menu = Menu::with_items(
            app,
            &[
                &headline,
                &activity,
                &PredefinedMenuItem::separator(app)?,
                &item("open-web", "Open Convoy", true)?,
                &item("open-folder", "Open Work Folder", true)?,
                &PredefinedMenuItem::separator(app)?,
                &toggle,
                &item("settings", "Settings…", true)?,
                &PredefinedMenuItem::separator(app)?,
                &item("quit", "Quit Convoy", true)?,
            ],
        )?;
        #[cfg(target_os = "macos")]
        let image = tauri::include_image!("icons/tray.png");
        #[cfg(not(target_os = "macos"))]
        let image = app.default_window_icon().unwrap().clone();
        let icon = TrayIconBuilder::with_id("main")
            .icon(image)
            .icon_as_template(true)
            .menu(&menu)
            .show_menu_on_left_click(true)
            .build(app)?;
        Ok(Self {
            app: app.clone(),
            icon,
            menu,
            headline,
            activity,
            details: Vec::new(),
            folder,
            folder_shown: false,
            toggle,
            resumes: false,
        })
    }

    pub fn show(&mut self, snapshot: &Snapshot) -> tauri::Result<()> {
        let view = view(snapshot);
        let status = serde_json::json!({
            "headline": view.headline, "runs": snapshot.rows.iter().chain(snapshot.computer.iter()).map(|row| row.runs).sum::<usize>(),
            "paused": view.resume && snapshot.computer.is_none(),
            "connections": snapshot.connections,
        });
        *self.app.state::<std::sync::Mutex<serde_json::Value>>().lock().unwrap() = status;
        self.headline.set_text(&view.headline)?;
        self.activity.set_text(&view.activity)?;
        while self.details.len() > view.details.len() {
            self.menu.remove(&self.details[self.details.len() - 1])?;
            self.details.pop();
        }
        for (index, text) in view.details.iter().enumerate() {
            if let Some(item) = self.details.get(index) {
                item.set_text(text)?;
                continue;
            }
            let item = MenuItem::new(&self.app, text, false, None::<&str>)?;
            self.menu.insert(&item, FIRST_DETAIL + index)?;
            self.details.push(item);
        }
        if snapshot.folder_blocked != self.folder_shown {
            if snapshot.folder_blocked {
                self.menu.insert(&self.folder, FIRST_DETAIL + self.details.len())?;
            } else {
                self.menu.remove(&self.folder)?;
            }
            self.folder_shown = snapshot.folder_blocked;
        }
        self.toggle.set_text(if view.resume { "Resume" } else { "Pause" })?;
        self.toggle.set_enabled((snapshot.configured || snapshot.computer.is_some()) && snapshot.busy.is_none())?;
        self.resumes = view.resume;
        self.icon.set_title(Some(&view.title))?;
        self.icon.set_tooltip(Some(format!("Convoy: {}", view.headline)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(rows: Vec<(&str, State, usize)>) -> Snapshot {
        Snapshot {
            rows: rows
                .into_iter()
                .map(|(name, state, runs)| Row {
                    name: name.into(),
                    state,
                    runs,
                })
                .collect(),
            configured: true,
            ..Snapshot::default()
        }
    }

    #[test]
    fn summarizes_connections_and_names_only_the_ones_that_need_it() {
        let mut mac = snapshot(vec![]);
        mac.computer = Some(Row { name: "Mac".into(), state: State::Online, runs: 0 });
        mac.configured = false;
        assert_eq!(view(&mac).headline, "Connected");
        mac.computer.as_mut().unwrap().state = State::Retrying;
        assert_eq!(view(&mac).headline, "Offline. Reconnecting…");
        let online = view(&snapshot(vec![("A", State::Online, 1), ("B", State::Online, 1)]));
        assert_eq!(online.headline, "Connected");
        assert_eq!(online.activity, "2 active runs");
        assert_eq!(online.title, "2");
        assert!(online.details.is_empty() && !online.resume);

        let offline = view(&snapshot(vec![("A", State::Retrying, 0)]));
        assert_eq!(offline.headline, "Offline. Reconnecting…");
        assert!(offline.details.is_empty() && !offline.resume);

        let mixed = view(&snapshot(vec![
            ("A", State::Online, 1),
            ("B", State::Halted("Taken over.\nstack".into()), 0),
        ]));
        assert_eq!(mixed.headline, "Connected (1 of 2)");
        assert_eq!(mixed.details, ["B: Taken over."]);
        assert_eq!(mixed.title, "!");
        assert!(!mixed.resume);

        assert!(view(&snapshot(vec![("A", State::Halted("Gone.".into()), 0)])).resume);
        let long = view(&snapshot(vec![("A", State::Waiting("é".repeat(200)), 0)]));
        assert_eq!(long.details[0].chars().count(), DETAIL_MAX_CHARS);
    }

    // The test below pauses Desktop's own connections. An enrolled computer's pause is the service's (OS-3412).
    #[test]
    fn the_menu_follows_the_saved_pause_of_an_enrolled_computer() {
        let computer = |state| Some(Row { name: "Mac".into(), state, runs: 1 });
        // Desktop's own state is paused from its first launch on when it has no connections.
        let mut mac = Snapshot { paused: true, computer: computer(State::Online), ..Snapshot::default() };
        assert!(!view(&mac).resume);
        mac.computer = computer(State::Paused);
        let paused = view(&mac);
        assert_eq!((paused.headline.as_str(), paused.activity.as_str()), ("Paused", "1 active run"));
        assert!(paused.resume && paused.details.is_empty());
        // Settings pauses only the computer, so another connection can go on.
        mac.paused = false;
        mac.rows = vec![Row { name: "A".into(), state: State::Online, runs: 0 }];
        let mixed = view(&mac);
        assert_eq!(mixed.headline, "Connected (1 of 2)");
        assert_eq!(mixed.details, ["Mac: paused"]);
        assert!(mixed.resume);
    }

    #[test]
    fn paused_still_shows_connections_desktop_does_not_own() {
        let paused = view(&Snapshot {
            paused: true,
            ..snapshot(vec![("A", State::Elsewhere, 0)])
        });
        assert_eq!(paused.headline, "Paused");
        assert_eq!(paused.details, ["A: connected outside Convoy Desktop"]);
        assert!(paused.resume);
        let blocked = view(&Snapshot {
            folder_blocked: true,
            ..snapshot(vec![("A", State::Online, 1)])
        });
        assert_eq!(blocked.title, "!");
        let low = view(&Snapshot {
            low_memory: true,
            ..snapshot(vec![("A", State::Online, 1)])
        });
        assert_eq!(low.activity, "1 active run. Low memory, new runs may wait");
        let fresh = view(&Snapshot {
            paused: true,
            ..Snapshot::default()
        });
        assert_eq!(fresh.headline, "Not connected");
    }
}
