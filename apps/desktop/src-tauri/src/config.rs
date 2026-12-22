use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use toml_edit::{value, Array, DocumentMut, Item, Table};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInfo {
    pub key: String,
    pub name: String,
    pub url: String,
    pub api_key: String,
    pub project_id: String,
    pub paths: Vec<String>,
}

/// The profiles Desktop can run. Ones registered with the CLI service are left
/// out: the service owns them.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigInfo {
    pub profiles: Vec<ProfileInfo>,
    /// Whose first folder is the work folder: the default profile, else the first.
    pub primary_profile: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProfileArgs {
    pub name: String,
    pub url: String,
    pub api_key: String,
    pub project_id: String,
    pub paths: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProfileResult {
    pub key: String,
}

// The Node CLI hardcodes ~/.config/convoy on every platform (no env
// override, no platform config dirs) — see apps/cli/src/lib/constants.ts.
// The desktop app must match exactly so both share the same file.
pub fn config_path() -> Option<PathBuf> {
    dirs::home_dir().map(|home| home.join(".config").join("convoy").join("config.toml"))
}

fn write_document(path: &PathBuf, doc: &DocumentMut) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(path, doc.to_string()).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn read_document(path: &PathBuf) -> Result<DocumentMut, String> {
    if !path.exists() {
        return Ok(DocumentMut::new());
    }
    let content = fs::read_to_string(path).map_err(|e| e.to_string())?;
    content
        .parse::<DocumentMut>()
        .map_err(|e| format!("Invalid config file: {e}"))
}

fn string_field(table: &dyn toml_edit::TableLike, key: &str) -> Option<String> {
    table.get(key)?.as_str().map(|s| s.to_string())
}

fn profile_from_item(key: &str, item: &Item) -> Option<ProfileInfo> {
    let table = item.as_table_like()?;
    let paths = table
        .get("paths")?
        .as_array()?
        .iter()
        .filter_map(|v| v.as_str().map(|s| s.to_string()))
        .collect();
    Some(ProfileInfo {
        key: key.to_string(),
        name: string_field(table, "name")?,
        url: string_field(table, "url")?,
        api_key: string_field(table, "api_key")?,
        project_id: string_field(table, "project_id")?,
        paths,
    })
}

fn is_service_managed(item: &Item) -> bool {
    item.as_table_like().is_some_and(|table| {
        table.get("project_mode").is_some() || table.get("project_isolation").is_some()
    })
}

fn config_info(doc: &DocumentMut) -> ConfigInfo {
    let profiles: Vec<ProfileInfo> = doc
        .get("profiles")
        .and_then(Item::as_table_like)
        .map(|table| {
            table
                .iter()
                .filter(|(_, item)| !is_service_managed(item))
                .filter_map(|(key, item)| profile_from_item(key, item))
                .collect()
        })
        .unwrap_or_default();
    let primary = default_profile(doc)
        .and_then(|key| profiles.iter().find(|profile| profile.key == key))
        .or_else(|| profiles.first())
        .map(|profile| profile.key.clone());
    ConfigInfo {
        profiles,
        primary_profile: primary,
    }
}

fn default_profile(doc: &DocumentMut) -> Option<String> {
    string_field(doc.get("settings")?.as_table_like()?, "default_profile")
}

impl ConfigInfo {
    /// The profiles in `keys`; the first stands in for a primary that isn't among them.
    fn only(mut self, keys: &[String]) -> Self {
        self.profiles.retain(|profile| keys.contains(&profile.key));
        self.primary_profile = self
            .primary_profile
            .filter(|key| keys.contains(key))
            .or_else(|| self.profiles.first().map(|profile| profile.key.clone()));
        self
    }
}

/// Matches the CLI: an unreadable or unparseable file behaves like an empty one.
fn current_document() -> DocumentMut {
    config_path()
        .and_then(|path| read_document(&path).ok())
        .unwrap_or_default()
}

pub fn load_config() -> ConfigInfo {
    config_info(&current_document())
}

/// What Settings shows: the profiles Desktop runs.
pub fn load_own(keys: &[String]) -> ConfigInfo {
    load_config().only(keys)
}

/// Whether anything is set up here, including profiles the CLI service runs.
pub fn is_configured() -> bool {
    current_document()
        .get("profiles")
        .and_then(Item::as_table_like)
        .is_some_and(|profiles| !profiles.is_empty())
}

pub fn work_folder(keys: &[String]) -> Option<String> {
    let config = load_own(keys);
    let primary = config.primary_profile?;
    let profile = config.profiles.into_iter().find(|profile| profile.key == primary)?;
    profile.paths.into_iter().next()
}

/// Replaces the profile's first folder, keeping its other folders, unknown keys and comments.
fn replace_work_folder(doc: &mut DocumentMut, profile_key: &str, folder: &str) -> Result<(), String> {
    let paths = doc
        .get_mut("profiles")
        .and_then(Item::as_table_like_mut)
        .and_then(|profiles| profiles.get_mut(profile_key))
        .and_then(Item::as_table_like_mut)
        .and_then(|profile| profile.get_mut("paths"))
        .and_then(Item::as_array_mut)
        .ok_or(format!("Unknown profile: {profile_key}"))?;
    let previous = (!paths.is_empty()).then(|| paths.remove(0));
    // The new folder may already be one of the profile's others.
    paths.retain(|path| path.as_str() != Some(folder));
    paths.insert(0, folder);
    if let (Some(previous), Some(first)) = (previous, paths.get_mut(0)) {
        *first.decor_mut() = previous.decor().clone();
    }
    Ok(())
}

pub fn set_work_folder(profile_key: &str, folder: &str) -> Result<(), String> {
    if !Path::new(folder).is_dir() {
        return Err("That folder doesn't exist.".into());
    }
    let path = config_path().ok_or("Could not resolve home directory")?;
    let mut doc = read_document(&path)?;
    replace_work_folder(&mut doc, profile_key, folder)?;
    write_document(&path, &doc)
}

/// Whether the system refuses to list a folder. On macOS the first call asks the
/// user, and waits for the answer.
pub fn is_blocked(folder: &str) -> bool {
    fs::read_dir(folder).is_err_and(|error| error.kind() == std::io::ErrorKind::PermissionDenied)
}

fn remove_profiles(doc: &mut DocumentMut, keys: &[String]) {
    if let Some(profiles) = doc.get_mut("profiles").and_then(Item::as_table_like_mut) {
        for key in keys {
            profiles.remove(key);
        }
    }
    if default_profile(doc).is_some_and(|key| keys.contains(&key)) {
        if let Some(settings) = doc.get_mut("settings").and_then(Item::as_table_like_mut) {
            settings.remove("default_profile");
        }
    }
}

/// Removes the profiles and their Convoy keys. Provider keys and folders stay.
pub fn sign_out(keys: &[String]) -> Result<(), String> {
    let path = config_path().ok_or("Could not resolve home directory")?;
    let mut doc = read_document(&path)?;
    remove_profiles(&mut doc, keys);
    write_document(&path, &doc)
}

// Matches the CLI profile key pattern ^[a-z][a-z0-9_-]*$.
fn slugify(name: &str) -> String {
    let mut out = String::new();
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            out.push(ch);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-');
    let key = match trimmed.chars().next() {
        None => return "default".to_string(),
        Some(c) if !c.is_ascii_lowercase() => format!("p{trimmed}"),
        Some(_) => trimmed.to_string(),
    };
    key
}

fn existing_project_id(doc: &DocumentMut, key: &str) -> Option<Option<String>> {
    let table = doc.get("profiles")?.as_table_like()?;
    let profile = table.get(key)?.as_table_like()?;
    Some(string_field(profile, "project_id"))
}

#[tauri::command]
pub fn save_profile(args: SaveProfileArgs) -> Result<SaveProfileResult, String> {
    let path = config_path().ok_or("Could not resolve home directory")?;
    // Read-modify-write: a parse failure must not clobber the user's file.
    let mut doc = read_document(&path)?;

    let base_key = slugify(&args.name);

    // Same project_id → overwrite (re-onboarding); different → append -2, -3, …
    let mut key = base_key.clone();
    let mut suffix = 2;
    while let Some(project_id) = existing_project_id(&doc, &key) {
        if project_id.as_deref() == Some(args.project_id.as_str()) {
            break;
        }
        key = format!("{base_key}-{suffix}");
        suffix += 1;
    }

    let mut paths = Array::new();
    for p in &args.paths {
        paths.push(p.as_str());
    }

    let profiles = doc.entry("profiles").or_insert(Item::Table({
        let mut t = Table::new();
        t.set_implicit(true); // render [profiles.<key>] without a bare [profiles] header
        t
    }));
    let profiles = profiles
        .as_table_mut()
        .ok_or("Config `profiles` section is not a table")?;

    // Edit in place when the profile exists: preserves comments and any keys
    // this app doesn't know about (the CLI owns the schema).
    if let Some(existing) = profiles.get_mut(&key).and_then(Item::as_table_like_mut) {
        existing.insert("name", value(&args.name));
        existing.insert("url", value(&args.url));
        existing.insert("api_key", value(&args.api_key));
        existing.insert("project_id", value(&args.project_id));
        existing.insert("paths", value(paths));
    } else {
        let mut profile = Table::new();
        profile["name"] = value(&args.name);
        profile["url"] = value(&args.url);
        profile["api_key"] = value(&args.api_key);
        profile["project_id"] = value(&args.project_id);
        profile["paths"] = value(paths);
        profiles.insert(&key, Item::Table(profile));
    }

    if default_profile(&doc).is_none() {
        doc["settings"]["default_profile"] = value(&key);
    }

    write_document(&path, &doc)?;

    Ok(SaveProfileResult { key })
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = r#"[settings]
default_profile = "work"
theme = "keep"

[profiles.service]
name = "Service"
url = "u"
api_key = "k"
project_id = "p"
paths = ["/s"]
project_mode = "shared"

[profiles.work]
# keep this comment
name = "Work"
url = "u"
api_key = "k"
project_id = "p"
paths = ["/a", "/b"]
unknown = "keep"

[keys.bedrock]
provider = "bedrock"
token = "t"
"#;

    #[test]
    fn leaves_service_profiles_out_and_picks_the_primary() {
        let mut doc: DocumentMut = CONFIG.parse().unwrap();
        let config = config_info(&doc);
        assert_eq!(config.profiles.len(), 1);
        assert_eq!(config.primary_profile.as_deref(), Some("work"));
        doc["settings"]["default_profile"] = value("service");
        assert_eq!(config_info(&doc).primary_profile.as_deref(), Some("work"));
    }

    #[test]
    fn settings_cover_only_the_profiles_desktop_runs() {
        let doc: DocumentMut = CONFIG.replace("project_mode = \"shared\"", "").parse().unwrap();
        let own = config_info(&doc).only(&["service".to_string()]);
        assert_eq!(own.profiles.len(), 1);
        assert_eq!(own.primary_profile.as_deref(), Some("service"));
        assert_eq!(config_info(&doc).only(&["work".to_string()]).primary_profile.as_deref(), Some("work"));
        assert!(config_info(&doc).only(&[]).primary_profile.is_none());
    }

    #[test]
    fn only_a_refused_folder_is_blocked() {
        use std::os::unix::fs::PermissionsExt;
        let folder = std::env::temp_dir().join(format!("convoy-blocked-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.to_str().unwrap();
        assert!(!is_blocked(path));
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o000)).unwrap();
        let refused = is_blocked(path);
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        fs::remove_dir(&folder).unwrap();
        assert!(refused);
        assert!(!is_blocked(path), "a missing folder is not a permission problem");
    }

    #[test]
    fn replaces_only_the_first_folder() {
        let mut doc: DocumentMut = CONFIG.parse().unwrap();
        replace_work_folder(&mut doc, "work", "/new").unwrap();
        assert_eq!(doc.to_string(), CONFIG.replace("\"/a\"", "\"/new\""));
        replace_work_folder(&mut doc, "work", "/b").unwrap();
        assert_eq!(config_info(&doc).profiles[0].paths, ["/b"]);
        assert!(replace_work_folder(&mut doc, "missing", "/new").is_err());
    }

    #[test]
    fn signing_out_removes_only_the_given_profiles_and_a_dangling_default() {
        let mut doc: DocumentMut = CONFIG.parse().unwrap();
        remove_profiles(&mut doc, &["work".to_string()]);
        let text = doc.to_string();
        assert!(config_info(&doc).profiles.is_empty());
        assert!(!text.contains("default_profile") && text.contains("theme = \"keep\""));
        assert!(text.contains("[profiles.service]") && text.contains("[keys.bedrock]"));
    }
}
