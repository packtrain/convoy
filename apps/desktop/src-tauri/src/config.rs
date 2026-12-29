use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use toml_edit::{DocumentMut, Item};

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
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigInfo {
    pub profiles: Vec<ProfileInfo>,
    pub approval: Option<serde_json::Value>,
    pub computer: Option<crate::enrollment::Computer>,
    /// Setup asks whether to add the CLI's connection, though there are profiles to show in Settings.
    pub offer: bool,
    /// Whose first folder is the work folder: the default profile, else the first.
    pub primary_profile: Option<String>,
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
        approval: None,
        computer: None,
        offer: false,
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

/// Whether a profile here is one Desktop can run. With only the CLI service's, setup opens and offers its connection.
pub fn is_configured() -> bool {
    !load_config().profiles.is_empty()
}

pub fn work_folder(keys: &[String]) -> Option<String> {
    let config = load_own(keys);
    let primary = config.primary_profile?;
    let profile = config.profiles.into_iter().find(|profile| profile.key == primary)?;
    profile.paths.into_iter().next()
}

fn registered_folder(doc: &DocumentMut, key: &str) -> Option<String> {
    let paths = doc.get("profiles")?.get(key)?.get("paths")?.as_array()?;
    paths.get(0)?.as_str().map(str::to_owned)
}

/// Where a project that the CLI service runs has its folder now, also after a repair in a terminal.
pub fn project_folder(key: &str) -> Option<String> {
    registered_folder(&current_document(), key)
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
        doc["settings"]["default_profile"] = toml_edit::value("service");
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
    fn finds_the_folder_of_a_service_project() {
        let doc: DocumentMut = CONFIG.parse().unwrap();
        assert_eq!(registered_folder(&doc, "service").as_deref(), Some("/s"));
        assert_eq!(registered_folder(&doc, "missing"), None);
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
