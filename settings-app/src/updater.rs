use chrono::{SecondsFormat, Utc};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(test)]
use serde_json::json;
use sha2::{Digest, Sha256};
use std::env;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::storage;

const OWNER: &str = "PainterFlow";
const REPOSITORY: &str = "Anytype-BlobUI";
const RELEASE_METADATA: &str = include_str!("../../blobui-release.json");
const MAX_RELEASE_JSON_BYTES: usize = 2 * 1024 * 1024;
const MAX_INSTALLER_BYTES: usize = 64 * 1024 * 1024;
const MAX_RELEASE_NOTES_BYTES: u64 = 512 * 1024;
const MAX_RELEASE_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_RELEASE_VIDEO_BYTES: u64 = 64 * 1024 * 1024;

static PREFERENCES_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdaterPreferences {
    pub install_directory: Option<String>,
    pub autoplay_videos: bool,
    pub automatic_updates_enabled: bool,
    pub automatic_checks_enabled: bool,
    pub release_channel: ReleaseChannel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub startup_mode_normal: Option<crate::autostart::AutostartMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub startup_mode_experiment: Option<crate::autostart::AutostartMode>,
    pub last_checked_at: Option<String>,
    pub latest_version: Option<String>,
    pub last_failed_install_version: Option<String>,
    pub last_check_status: Option<String>,
    pub last_message: Option<String>,
    pub pending_changelog_version: Option<String>,
}

impl Default for UpdaterPreferences {
    fn default() -> Self {
        Self {
            install_directory: None,
            autoplay_videos: true,
            automatic_updates_enabled: false,
            automatic_checks_enabled: true,
            release_channel: ReleaseChannel::Release,
            startup_mode_normal: None,
            startup_mode_experiment: None,
            last_checked_at: None,
            latest_version: None,
            last_failed_install_version: None,
            last_check_status: None,
            last_message: None,
            pending_changelog_version: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterSettingsDraft {
    pub install_directory: String,
    #[serde(default = "default_autoplay_videos")]
    pub autoplay_videos: bool,
    pub automatic_updates_enabled: bool,
    pub automatic_checks_enabled: bool,
    #[serde(default)]
    pub release_channel: ReleaseChannel,
    #[serde(default)]
    pub startup_mode: crate::autostart::AutostartMode,
    #[serde(default)]
    pub startup_mode_normal: Option<crate::autostart::AutostartMode>,
    #[serde(default)]
    pub startup_mode_experiment: Option<crate::autostart::AutostartMode>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterState {
    pub install_directory: String,
    pub autoplay_videos: bool,
    pub automatic_updates_enabled: bool,
    pub automatic_checks_enabled: bool,
    pub release_channel: ReleaseChannel,
    pub start_on_login: bool,
    pub startup_mode: crate::autostart::AutostartMode,
    pub startup_mode_normal: Option<crate::autostart::AutostartMode>,
    pub startup_mode_experiment: Option<crate::autostart::AutostartMode>,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub automatic_update_blocked: bool,
    pub last_checked_at: Option<String>,
    pub status: String,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseNotes {
    pub version: String,
    pub tag: String,
    pub markdown: String,
    pub image_manifest: String,
}

#[derive(Clone, Debug)]
struct ReleaseInfo {
    tag: String,
    version_label: String,
    installer_asset: String,
    installer_url: String,
    installer_size: u64,
    installer_digest: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReleaseChannel {
    Release,
    Dev,
}

impl Default for ReleaseChannel {
    fn default() -> Self { Self::Release }
}

impl ReleaseChannel {
    pub fn from_settings_value(value: &str) -> Option<Self> {
        match value {
            "release" | "main" => Some(Self::Release),
            "dev" => Some(Self::Dev),
            _ => None,
        }
    }

    #[cfg(not(test))]
    pub fn as_settings_value(self) -> &'static str {
        match self {
            Self::Release => "release",
            Self::Dev => "dev",
        }
    }

    #[cfg(feature = "headless-cli")]
    pub fn as_headless_value(self) -> &'static str {
        match self {
            Self::Release => "main",
            Self::Dev => "dev",
        }
    }
}

#[derive(Clone, Debug)]
struct PreviousManifest {
    release_version: Option<String>,
}

fn default_autoplay_videos() -> bool { true }

pub fn preferences_path(app_data_directory: &Path) -> PathBuf {
    #[cfg(test)]
    {
        return legacy_preferences_path(app_data_directory);
    }
    #[cfg(all(not(test), target_os = "macos"))]
    {
        return crate::blobui_support_directory().join("cache/updater.json");
    }
    #[cfg(all(not(test), not(target_os = "macos")))]
    {
        if let Some((app, _)) = locate_app_install(
            env::current_exe().ok().as_deref(),
            env::var_os("LOCALAPPDATA").as_deref().map(|value| Path::new(value)),
        ).ok() {
            let path = app.join("cache/updater.json");
            let legacy = legacy_preferences_path(app_data_directory);
            if !path.exists() {
                if let Ok(_guard) = PREFERENCES_LOCK.lock() {
                    if !path.exists() {
                        if let Ok(metadata) = fs::symlink_metadata(&legacy) {
                            if metadata.is_file() && !metadata.file_type().is_symlink() && !is_reparse_point(&metadata) {
                                if let Ok(bytes) = fs::read(&legacy) {
                                    if storage::write_atomic(&path, &bytes).is_ok() {
                                        remove_migrated_legacy_file(&legacy);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            return path;
        }
        legacy_preferences_path(app_data_directory)
    }
}

fn legacy_preferences_path(app_data_directory: &Path) -> PathBuf {
    app_data_directory
        .parent()
        .unwrap_or(app_data_directory)
        .join("BlobUI")
        .join("updater.json")
}

#[cfg(not(test))]
fn remove_migrated_legacy_file(path: &Path) {
    let Ok(metadata) = fs::symlink_metadata(path) else { return };
    if metadata.is_file() && !metadata.file_type().is_symlink() && !is_reparse_point(&metadata) {
        let _ = fs::remove_file(path);
    }
}

fn app_root_from_preferences_path(path: &Path) -> Option<PathBuf> {
    if !path.parent()?.file_name()?.eq_ignore_ascii_case("cache") {
        return None;
    }
    let root = path.parent()?.parent()?.to_path_buf();
    #[cfg(target_os = "macos")]
    if root.file_name()?.eq_ignore_ascii_case("BlobUI") {
        return Some(root);
    }
    root.join(".blobui-install.json").is_file().then_some(root)
}

pub fn load_preferences(path: &Path) -> Result<UpdaterPreferences, String> {
    let _guard = PREFERENCES_LOCK
        .lock()
        .map_err(|_| "The BlobUI updater settings lock is unavailable.")?;
    let mut preferences = read_preferences(path)?.unwrap_or_default();
    if let Some(root) = app_root_from_preferences_path(path) {
        let settings_directory = root.join("Settings");
        if settings_directory.is_dir() {
            reject_reparse_path(&settings_directory)?;
            // Settings migration runs after install-directory resolution. An
            // incomplete or not-yet-migrated store must not make that resolution
            // fail before migration has a chance to run.
            let aggregate = crate::settings_store::load(&root).unwrap_or_default();
            if let Some(saved) = aggregate.get("updaterPreferences") {
                let saved = saved.as_object().ok_or("The saved updater preferences are malformed.")?;
                preferences.install_directory = saved.get("installDirectory").and_then(Value::as_str).map(str::to_owned);
                if let Some(value) = saved.get("autoplayVideos").and_then(Value::as_bool) { preferences.autoplay_videos = value; }
                if let Some(value) = saved.get("automaticUpdatesEnabled").and_then(Value::as_bool) { preferences.automatic_updates_enabled = value; }
                if let Some(value) = saved.get("automaticChecksEnabled").and_then(Value::as_bool) { preferences.automatic_checks_enabled = value; }
                if let Some(value) = saved.get("releaseChannel").and_then(Value::as_str)
                    .and_then(ReleaseChannel::from_settings_value)
                { preferences.release_channel = value; }
                preferences.startup_mode_normal = saved.get("startupModeNormal")
                    .and_then(|value| serde_json::from_value::<crate::autostart::AutostartMode>(value.clone()).ok())
                    .filter(|mode| *mode != crate::autostart::AutostartMode::Background);
                preferences.startup_mode_experiment = saved.get("startupModeExperiment")
                    .and_then(|value| serde_json::from_value::<crate::autostart::AutostartMode>(value.clone()).ok());
            }
        }
    }
    Ok(preferences)
}

/// Read the updater preferences file, tolerating the brief window in which a
/// concurrent atomic replacement hides or locks it. `None` means no file exists.
fn read_preferences(path: &Path) -> Result<Option<UpdaterPreferences>, String> {
    const RETRY_LIMIT: u32 = 8;
    for attempt in 0..=RETRY_LIMIT {
        match fs::symlink_metadata(path) {
            Ok(metadata) => {
                reject_reparse_path(path)?;
                if !metadata.is_file() {
                    return Err(
                        "The saved BlobUI updater settings are not a regular file.".into(),
                    );
                }
                match fs::read_to_string(path) {
                    Ok(text) => {
                        return serde_json::from_str(&text).map(Some).map_err(|_| {
                            "The saved BlobUI updater settings are not valid JSON.".to_string()
                        });
                    }
                    Err(error) if attempt == RETRY_LIMIT || !is_transient_file_error(&error) => {
                        return Err(
                            "The saved BlobUI updater settings could not be read.".to_string(),
                        );
                    }
                    Err(_) => {}
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if attempt == RETRY_LIMIT {
                    return Ok(None);
                }
            }
            Err(error) if attempt == RETRY_LIMIT || !is_transient_file_error(&error) => {
                return Err(
                    "The saved BlobUI updater settings could not be inspected safely.".into(),
                );
            }
            Err(_) => {}
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    unreachable!()
}

fn is_transient_file_error(error: &std::io::Error) -> bool {
    // Windows briefly reports these while ReplaceFile swaps the destination.
    matches!(error.raw_os_error(), Some(2 | 3 | 5 | 32 | 33))
}

fn save_preferences(path: &Path, preferences: &UpdaterPreferences) -> Result<(), String> {
    let _guard = PREFERENCES_LOCK
        .lock()
        .map_err(|_| "The BlobUI updater settings lock is unavailable.")?;
    let root = app_root_from_preferences_path(path)
        .filter(|root| root.join("Settings").is_dir());
    let mut cached = serde_json::to_value(preferences)
        .map_err(|_| "Could not encode the BlobUI updater settings.".to_string())?;
    let mut settings = serde_json::Map::new();
    if root.is_some() {
        if let Some(fields) = cached.as_object_mut() {
            for key in ["installDirectory", "autoplayVideos", "automaticUpdatesEnabled", "automaticChecksEnabled", "releaseChannel", "startupModeNormal", "startupModeExperiment"] {
                if let Some(value) = fields.remove(key) {
                    settings.insert(key.into(), value);
                }
            }
        }
    }
    let mut bytes = serde_json::to_vec_pretty(&cached)
        .map_err(|_| "Could not encode the BlobUI updater settings.".to_string())?;
    bytes.push(b'\n');
    let before = storage::snapshot(path, false)?;
    storage::write_atomic(path, &bytes)?;
    if let Some(root) = root {
        if let Err(error) = crate::settings_store::save_updater_preferences(
            &root, &Value::Object(settings), preferences.latest_version.as_deref(),
        ) {
            return match storage::restore(&before) {
                Ok(()) => Err(error),
                Err(rollback) => Err(format!("{error} The updater cache could not be restored: {rollback}")),
            };
        }
    }
    Ok(())
}

pub fn saved_install_directory(path: &Path) -> Result<Option<PathBuf>, String> {
    let preferences = load_preferences(path)?;
    Ok(preferences
        .install_directory
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from))
}

pub fn recover_install_directory(
    app_data_directory: &Path,
    selected_directory: &Path,
) -> Result<(), String> {
    let install_directory = validate_install_directory(selected_directory)?;
    let path = preferences_path(app_data_directory);
    let mut preferences = match load_preferences(&path) {
        Ok(preferences) => preferences,
        Err(error) if error == "The saved BlobUI updater settings are not valid JSON." => {
            UpdaterPreferences::default()
        }
        Err(error) => return Err(error),
    };
    preferences.install_directory = Some(install_directory.to_string_lossy().into_owned());
    save_preferences(&path, &preferences)
}

pub fn save_settings(
    app_data_directory: &Path,
    draft: UpdaterSettingsDraft,
    resolved_default: &Path,
) -> Result<UpdaterState, String> {
    let path = preferences_path(app_data_directory);
    let mut preferences = load_preferences(&path)?;
    let channel_changed = preferences.release_channel != draft.release_channel;
    let requested = draft.install_directory.trim();
    preferences.install_directory = if requested.is_empty() {
        None
    } else {
        Some(
            validate_install_directory(Path::new(requested))?
                .to_string_lossy()
                .into_owned(),
        )
    };
    preferences.autoplay_videos = draft.autoplay_videos;
    preferences.automatic_updates_enabled = draft.automatic_updates_enabled;
    preferences.automatic_checks_enabled = draft.automatic_checks_enabled;
    preferences.release_channel = draft.release_channel;
    let inferred_normal = if draft.startup_mode == crate::autostart::AutostartMode::Background {
        crate::autostart::AutostartMode::Normal
    } else {
        draft.startup_mode
    };
    preferences.startup_mode_normal = draft.startup_mode_normal
        .filter(|mode| *mode != crate::autostart::AutostartMode::Background)
        .or(preferences.startup_mode_normal)
        .or(Some(inferred_normal));
    preferences.startup_mode_experiment = draft.startup_mode_experiment
        .or(preferences.startup_mode_experiment)
        .or(Some(draft.startup_mode));
    if channel_changed {
        preferences.latest_version = None;
        preferences.last_check_status = Some("idle".into());
        preferences.last_message = None;
    }
    save_preferences(&path, &preferences)?;
    let install = preferences
        .install_directory
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| resolved_default.to_path_buf());
    state_for(&install, &preferences, None)
}

pub fn get_state(
    app_data_directory: &Path,
    install_directory: &Path,
    fallback_runtime: &Path,
) -> Result<UpdaterState, String> {
    let preferences = load_preferences(&preferences_path(app_data_directory))?;
    state_for(install_directory, &preferences, Some(fallback_runtime))
}

fn state_for(
    install_directory: &Path,
    preferences: &UpdaterPreferences,
    fallback_runtime: Option<&Path>,
) -> Result<UpdaterState, String> {
    let current = current_version(install_directory, fallback_runtime)?;
    let comparison_version = update_comparison_version(install_directory, fallback_runtime)?;
    let latest_label = preferences.latest_version.as_deref();
    let update_available = preferences.last_check_status.as_deref() != Some("error")
        && latest_label
            .zip(Some(comparison_version.as_str()))
            .is_some_and(|(latest, current)| release_version_is_newer(latest, current));
    let automatic_update_blocked = update_available
        && latest_label.is_some_and(|version| {
            preferences.last_failed_install_version.as_deref() == Some(version)
        });
    let status = if preferences.last_check_status.as_deref() == Some("error") {
        "error"
    } else if update_available {
        "available"
    } else {
        preferences.last_check_status.as_deref().unwrap_or("idle")
    };
    let message = if automatic_update_blocked {
        Some(format!(
            "BlobUI version {} is available. Automatic retry is paused after the previous install failed; choose Update now to retry.",
            latest_label.unwrap()
        ))
    } else if update_available {
        Some(format!("BlobUI version {} is available.", latest_label.unwrap()))
    } else {
        preferences.last_message.clone()
    };
    Ok(UpdaterState {
        install_directory: install_directory.to_string_lossy().into_owned(),
        autoplay_videos: preferences.autoplay_videos,
        automatic_updates_enabled: preferences.automatic_updates_enabled,
        automatic_checks_enabled: preferences.automatic_checks_enabled,
        release_channel: preferences.release_channel,
        start_on_login: false,
        startup_mode: crate::autostart::AutostartMode::Disabled,
        startup_mode_normal: preferences.startup_mode_normal,
        startup_mode_experiment: preferences.startup_mode_experiment,
        current_version: if fallback_runtime.is_some_and(is_development_runtime) {
            env!("BLOBUI_BUILD_VERSION").into()
        } else { current },
        latest_version: preferences.latest_version.clone(),
        update_available,
        automatic_update_blocked,
        last_checked_at: preferences.last_checked_at.clone(),
        status: status.into(),
        message,
    })
}

pub fn check_for_updates(
    app_data_directory: &Path,
    install_directory: &Path,
    fallback_runtime: &Path,
) -> Result<UpdaterState, String> {
    let path = preferences_path(app_data_directory);
    let mut preferences = load_preferences(&path)?;
    let checked_at = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
    preferences.last_checked_at = Some(checked_at);
    let current = update_comparison_version(install_directory, Some(fallback_runtime))?;
    match fetch_latest_release(preferences.release_channel) {
        Ok(None) => {
            preferences.latest_version = None;
            preferences.last_check_status = Some("current".into());
            preferences.last_message = Some("No published BlobUI release is available yet.".into());
        }
        Ok(Some(release)) => {
            preferences.latest_version = Some(release.version_label.clone());
            if release_version_is_newer(&release.version_label, &current) {
                preferences.last_check_status = Some("available".into());
                preferences.last_message =
                    Some(format!("BlobUI version {} is available.", release.version_label));
            } else {
                preferences.last_check_status = Some("current".into());
                preferences.last_message = Some("BlobUI is up to date.".into());
            }
        }
        Err(error) => {
            preferences.last_check_status = Some("error".into());
            preferences.last_message = Some(error);
        }
    }
    save_preferences(&path, &preferences)?;
    state_for(install_directory, &preferences, Some(fallback_runtime))
}

pub fn simulate_update(
    app_data_directory: &Path,
    install_directory: &Path,
    fallback_runtime: &Path,
) -> Result<UpdaterState, String> {
    let preferences = load_preferences(&preferences_path(app_data_directory))?;
    let mut state = state_for(install_directory, &preferences, Some(fallback_runtime))?;
    state.latest_version = Some("Simulation".into());
    state.update_available = true;
    state.status = "simulated".into();
    state.message = Some("Simulated update only. No files were downloaded or changed.".into());
    Ok(state)
}

pub fn get_release_notes(
    app_data_directory: &Path,
    install_directory: &Path,
    runtime_directory: Option<&Path>,
) -> Result<Option<ReleaseNotes>, String> {
    let executable_directory = current_executable_directory();
    get_release_notes_from_paths(
        app_data_directory,
        install_directory,
        runtime_directory,
        executable_directory.as_deref(),
    )
}

fn get_release_notes_from_paths(
    app_data_directory: &Path,
    install_directory: &Path,
    runtime_directory: Option<&Path>,
    executable_directory: Option<&Path>,
) -> Result<Option<ReleaseNotes>, String> {
    let preferences = load_preferences(&preferences_path(app_data_directory))?;
    let Some(version) = preferences.pending_changelog_version else {
        return Ok(None);
    };
    let Some(tag) = release_tag_for_version(&version) else {
        return Ok(None);
    };
    if current_version(install_directory, runtime_directory)? != version {
        return Ok(None);
    }
    if let Some(runtime) = runtime_directory {
        if let Some(notes) = read_packaged_release_notes(runtime, &version)? {
            return Ok(Some(notes));
        }
    }
    if let Some(executable_directory) = executable_directory {
        if let Some(package_root) = installed_app_root(executable_directory) {
            if let Some(notes) = read_packaged_release_notes(&package_root, &version)? {
                return Ok(Some(notes));
            }
        }
        if let Some(notes) = read_packaged_release_notes(executable_directory, &version)? {
            return Ok(Some(notes));
        }
    }
    fetch_release_notes_for_tag(&tag, None).map(Some)
}

pub(crate) fn is_development_runtime(runtime: &Path) -> bool {
    runtime.join(".git").exists() && !runtime.join(".blobui-install.json").exists()
}

pub fn get_latest_release_notes(
    install_directory: Option<&Path>,
    runtime_directory: Option<&Path>,
    channel: ReleaseChannel,
) -> Result<Option<ReleaseNotes>, String> {
    let executable_directory = current_executable_directory();
    get_latest_release_notes_from_paths(
        install_directory,
        runtime_directory,
        executable_directory.as_deref(),
        channel,
    )
}

fn get_latest_release_notes_from_paths(
    install_directory: Option<&Path>,
    runtime_directory: Option<&Path>,
    executable_directory: Option<&Path>,
    channel: ReleaseChannel,
) -> Result<Option<ReleaseNotes>, String> {
    if runtime_directory.map_or(true, is_development_runtime) {
        if let Some(runtime) = runtime_directory {
            if let Some(notes) = read_development_release_notes(runtime)? {
                return Ok(Some(notes));
            }
        }
        if let Some(executable_directory) = executable_directory {
            if let Some(package_root) = installed_app_root(executable_directory) {
                if let Some(notes) = read_packaged_release_notes(&package_root, &app_package_version(&package_root)?)? {
                    return Ok(Some(notes));
                }
            }
            let version = current_executable_release_version(executable_directory)
                .unwrap_or_else(|| env!("BLOBUI_BUILD_VERSION").to_string());
            if let Some(notes) = read_packaged_release_notes(executable_directory, &version)? {
                return Ok(Some(notes));
            }
        }
        return Ok(None);
    }

    if let Some(runtime) = runtime_directory {
        let version = current_version_for_optional_install(install_directory, Some(runtime))?;
        if let Some(notes) = read_packaged_release_notes(runtime, &version)? {
            return Ok(Some(notes));
        }
        if let Some(executable_directory) = executable_directory {
            if let Some(notes) = read_packaged_release_notes(executable_directory, &version)? {
                return Ok(Some(notes));
            }
        }
    }
    latest_published_release_notes(channel)
}

fn current_executable_directory() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|path| path.parent().map(Path::to_path_buf))
}

fn installed_app_root(executable_directory: &Path) -> Option<PathBuf> {
    executable_directory.ancestors()
        .find(|directory| directory.join(".blobui-install.json").is_file())
        .map(Path::to_path_buf)
}

fn app_package_version(app_directory: &Path) -> Result<String, String> {
    version_label_from_runtime(app_directory)
        .ok_or_else(|| "The installed BlobUI app has invalid release metadata.".to_string())
}

fn current_executable_release_version(executable_directory: &Path) -> Option<String> {
    executable_directory.ancestors()
        .find_map(version_label_from_runtime)
}

fn latest_published_release_notes(channel: ReleaseChannel) -> Result<Option<ReleaseNotes>, String> {
    let Some(release) = latest_release_record(channel)? else { return Ok(None); };
    let tag = release.get("tag_name").and_then(Value::as_str)
        .ok_or_else(|| "GitHub's release record has no tag name.".to_string())?;
    fetch_release_notes_for_tag(tag, Some(&release)).map(Some)
}

fn read_development_release_notes(runtime_directory: &Path) -> Result<Option<ReleaseNotes>, String> {
    read_packaged_release_notes(runtime_directory, &env!("BLOBUI_BUILD_VERSION").to_string())
}

fn read_packaged_release_notes(runtime_directory: &Path, version: &str) -> Result<Option<ReleaseNotes>, String> {
    let Some(markdown_path) = ["changelogs.md", "Changelogs.md"]
        .into_iter()
        .map(|name| runtime_directory.join(name))
        .find(|path| path.is_file())
    else {
        return Ok(None);
    };
    let markdown = read_release_text(&markdown_path, MAX_RELEASE_NOTES_BYTES)?;
    if markdown.trim().is_empty() {
        return Ok(None);
    }
    let manifest_path = runtime_directory.join("md-images.yaml");
    let legacy_manifest_path = runtime_directory.join("Changelogs.yaml");
    let image_manifest = if manifest_path.is_file() {
        read_release_text(&manifest_path, MAX_RELEASE_NOTES_BYTES)?
    } else if legacy_manifest_path.is_file() {
        read_release_text(&legacy_manifest_path, MAX_RELEASE_NOTES_BYTES)?
    } else {
        "images: []\n".into()
    };
    Ok(Some(ReleaseNotes { tag: version.to_string(), version: version.to_string(), markdown, image_manifest }))
}

pub fn get_adjacent_release_notes(
    version: &str,
    older: bool,
    channel: ReleaseChannel,
) -> Result<Option<ReleaseNotes>, String> {
    if version == env!("BLOBUI_BUILD_VERSION") && older {
        return latest_published_release_notes(channel);
    }
    let Some(current) = parse_version(version) else {
        return Err("The release notes version is invalid.".into());
    };
    let mut releases = Vec::new();
    for page in 1..=10 {
        let response = http_get(
            "api.github.com",
            &format!("/repos/{OWNER}/{REPOSITORY}/releases?per_page=100&page={page}"),
            "application/vnd.github+json",
            MAX_RELEASE_JSON_BYTES,
        )?;
        if response.status != 200 {
            return Err(format!("GitHub release history returned HTTP {}.", response.status));
        }
        let page_releases: Value = serde_json::from_slice(&response.body)
            .map_err(|_| "GitHub returned an invalid release history.".to_string())?;
        let page_releases = page_releases.as_array()
            .ok_or_else(|| "GitHub returned an invalid release history.".to_string())?;
        let count = page_releases.len();
        releases.extend(page_releases.iter().cloned());
        if count < 100 { break; }
    }
    let mut versions = releases.iter().filter_map(|release| {
        let tag = release.get("tag_name")?.as_str()?;
        let (parsed, release_channel) = version_from_release_tag(tag)?;
        if release_channel == channel
            && parsed.pre.is_empty()
            && tag.len() <= 64
            && tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+' | b'v'))
        {
            Some((parsed, tag.to_string()))
        } else {
            None
        }
    }).collect::<Vec<_>>();
    versions.sort_by(|left, right| left.0.cmp(&right.0));
    let selected = if older {
        versions.iter().filter(|(candidate, _)| candidate < &current).max_by(|left, right| left.0.cmp(&right.0))
    } else {
        versions.iter().filter(|(candidate, _)| candidate > &current).min_by(|left, right| left.0.cmp(&right.0))
    };
    let Some((_, tag)) = selected else { return Ok(None); };
    let release = releases.iter().find(|release| release.get("tag_name").and_then(Value::as_str) == Some(tag.as_str()));
    fetch_release_notes_for_tag(tag, release).map(Some)
}

pub fn release_note_history_image(tag: &str, source: &str) -> Result<String, String> {
    if tag.is_empty() || tag.len() > 64 || parse_version(tag).is_none()
        || !tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+' | b'v'))
    { return Err("The release notes version is invalid.".into()); }
    let relative = release_image_relative_path(source)?;
    let response = http_get(
        "raw.githubusercontent.com",
        &format!("/{OWNER}/{REPOSITORY}/{tag}/assets/changelogs/{relative}"),
        "image/png,image/jpeg,image/gif,image/webp",
        MAX_RELEASE_IMAGE_BYTES as usize,
    )?;
    if response.status != 200 {
        return Err("The release note image could not be read from GitHub.".into());
    }
    encode_release_image(&response.body, &relative)
}

fn encode_release_video(bytes: &[u8], source: &str) -> Result<String, String> {
    if !source.to_ascii_lowercase().ends_with(".mp4") || bytes.len() < 12
        || bytes.len() as u64 > MAX_RELEASE_VIDEO_BYTES || &bytes[4..8] != b"ftyp" {
        return Err("The release note video must be a valid MP4 no larger than 64 MiB.".into());
    }
    Ok(format!("data:video/mp4;base64,{}", BASE64.encode(bytes)))
}

pub fn release_note_video(runtime_directory: &Path, source: &str) -> Result<String, String> {
    let relative = release_image_relative_path(source)?;
    let path = runtime_directory.join("assets/changelogs").join(relative);
    storage::reject_reparse_path(&path)?;
    let metadata = fs::metadata(&path).map_err(|_| "The release note video could not be read.".to_string())?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_RELEASE_VIDEO_BYTES {
        return Err("The release note video exceeds the supported size or is not a file.".into());
    }
    let bytes = fs::read(path).map_err(|_| "The release note video could not be read.".to_string())?;
    encode_release_video(&bytes, relative)
}

pub fn release_note_history_video(tag: &str, source: &str) -> Result<String, String> {
    if tag.is_empty() || tag.len() > 64 || parse_version(tag).is_none()
        || !tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+' | b'v')) {
        return Err("The release notes version is invalid.".into());
    }
    let relative = release_image_relative_path(source)?;
    if !relative.to_ascii_lowercase().ends_with(".mp4") { return Err("Only MP4 videos are supported.".into()); }
    let response = http_get("raw.githubusercontent.com", &format!("/{OWNER}/{REPOSITORY}/{tag}/assets/changelogs/{relative}"), "video/mp4", MAX_RELEASE_VIDEO_BYTES as usize)?;
    if response.status != 200 { return Err("The release note video could not be read from GitHub.".into()); }
    encode_release_video(&response.body, relative)
}

fn fetch_release_notes_for_tag(tag: &str, release: Option<&Value>) -> Result<ReleaseNotes, String> {
    if tag.is_empty() || tag.len() > 64
        || parse_version(tag).is_none()
        || !tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+' | b'v'))
    {
        return Err("The GitHub release tag is unsafe.".into());
    }
    let markdown = fetch_raw_release_file(tag, "settings-app/markdowns/changelogs.md", MAX_RELEASE_NOTES_BYTES as usize)
        .or_else(|_| fetch_raw_release_file(tag, "settings-app/markdowns/Changelogs.md", MAX_RELEASE_NOTES_BYTES as usize))
        .or_else(|_| fetch_raw_release_file(tag, "changelogs.md", MAX_RELEASE_NOTES_BYTES as usize))
        .or_else(|_| fetch_raw_release_file(tag, "Changelogs.md", MAX_RELEASE_NOTES_BYTES as usize))
        .or_else(|_| release.and_then(|item| item.get("body").and_then(Value::as_str).map(str::to_string))
            .ok_or_else(|| "The GitHub release notes could not be read.".to_string()))?;
    if markdown.trim().is_empty() {
        return Err("The GitHub release notes are empty.".into());
    }
    let image_manifest = fetch_raw_release_file(tag, "settings-app/markdowns/md-images.yaml", MAX_RELEASE_NOTES_BYTES as usize)
        .or_else(|_| fetch_raw_release_file(tag, "md-images.yaml", MAX_RELEASE_NOTES_BYTES as usize))
        .or_else(|_| fetch_raw_release_file(tag, "Changelogs.yaml", MAX_RELEASE_NOTES_BYTES as usize))
        .unwrap_or_else(|_| "images: []\n".into());
    Ok(ReleaseNotes { version: normalize_version_label(tag).unwrap(), tag: tag.to_string(), markdown, image_manifest })
}

fn fetch_raw_release_file(tag: &str, filename: &str, max_bytes: usize) -> Result<String, String> {
    let response = http_get(
        "raw.githubusercontent.com",
        &format!("/{OWNER}/{REPOSITORY}/{tag}/{filename}"),
        "text/plain",
        max_bytes,
    )?;
    if response.status != 200 {
        return Err(format!("GitHub returned HTTP {} for the release notes.", response.status));
    }
    String::from_utf8(response.body).map_err(|_| "The GitHub release notes are not valid UTF-8.".into())
}

fn release_image_relative_path(source: &str) -> Result<&str, String> {
    let relative = source.strip_prefix("assets/changelogs/")
        .ok_or_else(|| "The release note image source is outside the changelog image folder.".to_string())?;
    let segments = relative.split('/').collect::<Vec<_>>();
    if segments.is_empty() || segments.iter().any(|segment| segment.is_empty() || *segment == "." || *segment == ".."
        || !segment.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')))
    {
        return Err("The release note image source contains an unsafe path.".into());
    }
    Ok(relative)
}

fn encode_release_image(bytes: &[u8], filename: &str) -> Result<String, String> {
    let extension = filename.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let mime = match extension.as_str() {
        "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
        "jpg" | "jpeg" if bytes.starts_with(&[0xff, 0xd8, 0xff]) => "image/jpeg",
        "gif" if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") => "image/gif",
        "webp" if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" => "image/webp",
        _ => return Err("The release note image bytes do not match a supported image format.".into()),
    };
    Ok(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

pub fn release_note_image(runtime_directory: &Path, source: &str) -> Result<String, String> {
    let relative = release_image_relative_path(source)?;
    let path = runtime_directory.join("assets/changelogs").join(relative);
    storage::reject_reparse_path(&path)?;
    let metadata = fs::metadata(&path)
        .map_err(|_| "The release note image could not be read.".to_string())?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_RELEASE_IMAGE_BYTES {
        return Err("The release note image has an unsupported size or file type.".into());
    }
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "The release note image format is unsupported.".to_string())?;
    let bytes = fs::read(&path).map_err(|_| "The release note image could not be read.".to_string())?;
    encode_release_image(&bytes, &extension)
}

pub fn acknowledge_release_notes(
    app_data_directory: &Path,
    install_directory: &Path,
    runtime_directory: &Path,
    version: &str,
) -> Result<bool, String> {
    let Some(version) = normalize_version_label(version) else {
        return Err("The release notes version is invalid.".into());
    };
    if current_version(install_directory, Some(runtime_directory))? != version {
        return Ok(false);
    }
    let path = preferences_path(app_data_directory);
    let mut preferences = load_preferences(&path)?;
    if preferences.pending_changelog_version.as_deref() != Some(version.as_str()) {
        return Ok(false);
    }
    preferences.pending_changelog_version = None;
    save_preferences(&path, &preferences)?;
    Ok(true)
}

fn read_release_text(path: &Path, limit: u64) -> Result<String, String> {
    storage::reject_reparse_path(path)?;
    let metadata = fs::metadata(path)
        .map_err(|_| "The installed release notes are missing or unreadable.".to_string())?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err("The installed release notes exceed the supported size.".into());
    }
    fs::read_to_string(path).map_err(|_| "The installed release notes are not valid UTF-8.".into())
}

pub fn apply_update(
    app_data_directory: &Path,
    install_directory: &Path,
    fallback_runtime: &Path,
    automatic: bool,
) -> Result<UpdaterState, String> {
    let path = preferences_path(app_data_directory);
    let mut preferences = load_preferences(&path)?;
    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
    preferences.last_checked_at = Some(now);
    let current = update_comparison_version(install_directory, Some(fallback_runtime))?;
    let release = match fetch_latest_release(preferences.release_channel) {
        Ok(Some(release)) => release,
        Ok(None) => {
            preferences.latest_version = None;
            preferences.last_check_status = Some("current".into());
            preferences.last_message =
                Some("No published BlobUI release is available to install.".into());
            save_preferences(&path, &preferences)?;
            return state_for(install_directory, &preferences, Some(fallback_runtime));
        }
        Err(error) => {
            preferences.last_check_status = Some("error".into());
            preferences.last_message = Some(error);
            save_preferences(&path, &preferences)?;
            return state_for(install_directory, &preferences, Some(fallback_runtime));
        }
    };
    preferences.latest_version = Some(release.version_label.clone());
    let release_version = release.version_label.clone();
    if automatic && preferences.last_failed_install_version.as_deref() == Some(&release_version) {
        preferences.last_check_status = Some("available".into());
        preferences.last_message = Some(format!(
            "BlobUI version {release_version} is available. Automatic retry is paused after the previous install failed; choose Update now to retry."
        ));
        save_preferences(&path, &preferences)?;
        return state_for(install_directory, &preferences, Some(fallback_runtime));
    }
    if !release_version_is_newer(&release.version_label, &current) {
        preferences.last_check_status = Some("current".into());
        preferences.last_message = Some("BlobUI is already up to date.".into());
        save_preferences(&path, &preferences)?;
        return state_for(install_directory, &preferences, Some(fallback_runtime));
    }
    if !automatic {
        preferences.last_failed_install_version = None;
    }

    let result = (|| {
        let app = resolve_app_directory(
            install_directory,
            std::env::current_exe().ok().as_deref(),
            std::env::var_os("LOCALAPPDATA").as_deref().map(Path::new),
        )?;
        let installer_bytes = download_release_installer(&release)?;
        let mut staged = stage_installer(install_directory, &installer_bytes)?;
        preferences.last_check_status = Some("installing".into());
        preferences.last_message = Some(format!(
            "BlobUI Settings is restarting to install version {}.",
            release.version_label
        ));
        save_preferences(&path, &preferences)?;
        // Construct the complete response before starting the installer. Once
        // it is running, the app must have no remaining fallible work before
        // it can exit and release the executable for replacement.
        let mut state = state_for(install_directory, &preferences, Some(fallback_runtime))?;
        state.status = "restarting".into();
        state.message = Some(format!(
            "BlobUI Settings is restarting to install version {}.",
            release.version_label
        ));
        launch_update_installer(&staged.executable, &app, install_directory, &release.tag, &release.installer_asset)?;
        staged.retain = true;
        Ok(state)
    })();
    match result {
        Ok(state) => Ok(state),
        Err(error) => {
            preferences.latest_version = Some(release.version_label.clone());
            preferences.last_check_status = Some("error".into());
            preferences.last_message = Some(error);
            save_preferences(&path, &preferences)?;
            state_for(install_directory, &preferences, Some(fallback_runtime))
        }
    }
}

fn current_version(
    install_directory: &Path,
    fallback_runtime: Option<&Path>,
) -> Result<String, String> {
    current_version_for_optional_install(Some(install_directory), fallback_runtime)
}

fn current_version_for_optional_install(
    install_directory: Option<&Path>,
    fallback_runtime: Option<&Path>,
) -> Result<String, String> {
    if let Some(install_directory) = install_directory {
        let blob = install_directory.join("blob");
        let manifest_path = blob.join(".blobui-managed-files.json");
        if fs::symlink_metadata(&manifest_path).is_ok() {
            reject_reparse_path(&manifest_path)?;
            let manifest = read_manifest(&manifest_path)?;
            if let Some(version) = manifest.release_version {
                let version = normalize_version_label(&version).ok_or_else(|| {
                    "The saved BlobUI install manifest has an invalid release version.".to_string()
                })?;
                return Ok(version);
            }
        }
        let installed_runtime = blob.join("runtime");
        if let Some(version) = version_label_from_runtime(&installed_runtime) {
            return Ok(version);
        }
    }
    if let Some(version) = fallback_runtime.and_then(version_label_from_runtime) {
        return Ok(version);
    }
    version_label_from_metadata(RELEASE_METADATA)
        .ok_or_else(|| "The built-in BlobUI release metadata is invalid.".into())
}

fn update_comparison_version(
    install_directory: &Path,
    fallback_runtime: Option<&Path>,
) -> Result<String, String> {
    if fallback_runtime.is_some_and(is_development_runtime) {
        return Ok(env!("CARGO_PKG_VERSION").to_string());
    }
    current_version(install_directory, fallback_runtime)
}

fn version_label_from_runtime(runtime: &Path) -> Option<String> {
    version_label_from_metadata(&fs::read_to_string(runtime.join("blobui-release.json")).ok()?)
}

#[cfg(test)]
fn version_from_metadata(text: &str) -> Option<semver::Version> {
    let metadata: Value = serde_json::from_str(text).ok()?;
    if metadata.get("formatVersion")?.as_u64()? != 1 {
        return None;
    }
    parse_version(metadata.get("version")?.as_str()?)
}

fn version_label_from_metadata(text: &str) -> Option<String> {
    let metadata: Value = serde_json::from_str(text).ok()?;
    if metadata.get("formatVersion")?.as_u64()? != 1 {
        return None;
    }
    normalize_version_label(metadata.get("version")?.as_str()?)
}

fn normalize_version_label(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let (version, channel) = if let Some(dev) = trimmed.strip_prefix("dev-") {
        (semver::Version::parse(dev).ok()?, ReleaseChannel::Dev)
    } else {
        (parse_version(trimmed)?, ReleaseChannel::Release)
    };
    Some(version_label(&version, channel))
}

fn version_label(version: &semver::Version, channel: ReleaseChannel) -> String {
    match channel {
        ReleaseChannel::Release => version.to_string(),
        ReleaseChannel::Dev => format!("dev-{version}"),
    }
}

fn release_version_is_newer(candidate: &str, current: &str) -> bool {
    let Some(candidate_version) = parse_version(candidate) else { return false; };
    let Some(current_version) = parse_version(current) else { return false; };
    candidate_version > current_version
        || (candidate_version == current_version
            && normalize_version_label(candidate) != normalize_version_label(current))
}

fn parse_version(value: &str) -> Option<semver::Version> {
    let trimmed = value.trim();
    let value = trimmed.strip_prefix("dev-").or_else(|| trimmed.strip_prefix('v')).unwrap_or(trimmed);
    semver::Version::parse(value).ok()
}

fn release_tag_for_version(version: &str) -> Option<String> {
    let normalized = normalize_version_label(version)?;
    if normalized.starts_with("dev-") {
        Some(normalized)
    } else {
        Some(format!("v{normalized}"))
    }
}

fn version_from_release_tag(tag: &str) -> Option<(semver::Version, ReleaseChannel)> {
    let trimmed = tag.trim();
    if let Some(version) = trimmed.strip_prefix("dev-") {
        Some((semver::Version::parse(version).ok()?, ReleaseChannel::Dev))
    } else {
        let version = trimmed.strip_prefix('v').unwrap_or(trimmed);
        Some((semver::Version::parse(version).ok()?, ReleaseChannel::Release))
    }
}

fn latest_release_record(channel: ReleaseChannel) -> Result<Option<Value>, String> {
    let response = http_get(
        "api.github.com",
        &format!("/repos/{OWNER}/{REPOSITORY}/releases?per_page=100"),
        "application/vnd.github+json",
        MAX_RELEASE_JSON_BYTES,
    )?;
    if response.status == 404 {
        return Err("The BlobUI release source is unavailable. Make the repository and a published release publicly accessible, then try again.".into());
    }
    if response.status != 200 {
        return Err(format!(
            "GitHub release check returned HTTP {}.",
            response.status
        ));
    }
    let releases: Value = serde_json::from_slice(&response.body)
        .map_err(|_| "GitHub returned an invalid release list.".to_string())?;
    let releases = releases.as_array().ok_or("GitHub returned an invalid release list.")?;
    let mut candidates = releases.iter().filter_map(|release| {
        let tag = release.get("tag_name")?.as_str()?;
        if tag.is_empty()
            || tag.len() > 64
            || !tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+' | b'v'))
        {
            return None;
        }
        let (version, release_channel) = version_from_release_tag(tag)?;
        let prerelease = release.get("prerelease").and_then(Value::as_bool);
        if release_channel != channel || prerelease.is_some_and(|value| value != (channel == ReleaseChannel::Dev)) {
            return None;
        }
        Some((version, release.clone()))
    }).collect::<Vec<_>>();
    candidates.sort_by(|left, right| right.0.cmp(&left.0));
    Ok(candidates.into_iter().next().map(|(_, release)| release))
}

fn fetch_latest_release(channel: ReleaseChannel) -> Result<Option<ReleaseInfo>, String> {
    let Some(release) = latest_release_record(channel)? else { return Ok(None); };
    release_info_from_record(&release).map(Some)
}

fn release_info_from_record(release: &Value) -> Result<ReleaseInfo, String> {
    let tag = release
        .get("tag_name")
        .and_then(Value::as_str)
        .ok_or_else(|| "GitHub's release record has no tag name.".to_string())?;
    let (version, channel) = version_from_release_tag(tag).ok_or_else(|| {
        "The latest GitHub release tag is not a supported semantic version.".to_string()
    })?;
    if tag.is_empty()
        || tag.len() > 64
        || !tag
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+'))
    {
        return Err("The latest GitHub release tag is unsafe.".into());
    }
    let assets = release
        .get("assets")
        .and_then(Value::as_array)
        .ok_or_else(|| "The BlobUI release has no installer assets.".to_string())?;
    let installer_asset = installer_asset_name(channel);
    let mut candidates = assets
        .iter()
        .filter(|asset| asset.get("name").and_then(Value::as_str) == Some(installer_asset));
    let asset = candidates
        .next()
        .ok_or_else(|| format!("The BlobUI release does not include {installer_asset}."))?;
    if candidates.next().is_some() {
        return Err("The BlobUI release contains duplicate installer assets.".into());
    }
    let installer_url = asset
        .get("browser_download_url")
        .and_then(Value::as_str)
        .ok_or_else(|| "The BlobUI release installer URL is missing.".to_string())?;
    validate_installer_url(installer_url, tag, installer_asset)?;
    let installer_size = asset
        .get("size")
        .and_then(Value::as_u64)
        .filter(|size| *size > 0 && *size <= MAX_INSTALLER_BYTES as u64)
        .ok_or_else(|| "The BlobUI release installer has an invalid size.".to_string())?;
    let installer_digest = parse_asset_digest(asset.get("digest"))?;
    let version_label = version_label(&version, channel);
    Ok(ReleaseInfo {
        tag: tag.to_string(),
        version_label,
        installer_asset: installer_asset.to_string(),
        installer_url: installer_url.to_string(),
        installer_size,
        installer_digest,
    })
}

fn installer_asset_name(channel: ReleaseChannel) -> &'static str {
    #[cfg(windows)]
    {
        match channel {
            ReleaseChannel::Release => "blobui-installer.exe",
            ReleaseChannel::Dev => "blobui-installer-dev.exe",
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = channel;
        #[cfg(target_arch = "aarch64")]
        match channel {
            ReleaseChannel::Release => "blobui-installer-macos-aarch64",
            ReleaseChannel::Dev => "blobui-installer-dev-macos-aarch64",
        }
        #[cfg(not(target_arch = "aarch64"))]
        compile_error!("macOS updater assets currently require an aarch64 build")
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = channel;
        "blobui-installer"
    }
}

fn validate_installer_url(value: &str, tag: &str, installer_asset: &str) -> Result<(), String> {
    let parsed = url::Url::parse(value)
        .map_err(|_| "The BlobUI release installer URL is invalid.".to_string())?;
    let expected_path =
        format!("/{OWNER}/{REPOSITORY}/releases/download/{tag}/{installer_asset}");
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || parsed.port().is_some_and(|port| port != 443)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.path() != expected_path
    {
        return Err("The BlobUI release points to an unexpected installer location.".into());
    }
    Ok(())
}

fn parse_asset_digest(value: Option<&Value>) -> Result<Option<String>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let digest = value
        .as_str()
        .ok_or_else(|| "The BlobUI release installer digest is invalid.".to_string())?;
    let hex = digest
        .strip_prefix("sha256:")
        .ok_or_else(|| "The BlobUI release installer uses an unsupported digest.".to_string())?;
    if hex.len() != 64 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("The BlobUI release installer digest is invalid.".into());
    }
    Ok(Some(hex.to_ascii_lowercase()))
}

fn download_release_installer(release: &ReleaseInfo) -> Result<Vec<u8>, String> {
    validate_installer_url(&release.installer_url, &release.tag, &release.installer_asset)?;
    let parsed = url::Url::parse(&release.installer_url)
        .map_err(|_| "The BlobUI release installer URL is invalid.".to_string())?;
    let response = http_get(
        parsed.host_str().expect("validated URL host"),
        parsed.path(),
        "application/octet-stream",
        MAX_INSTALLER_BYTES,
    )?;
    if response.status != 200 {
        return Err(format!(
            "GitHub returned HTTP {} while downloading the BlobUI installer.",
            response.status
        ));
    }
    if response.body.len() as u64 != release.installer_size {
        return Err(
            "The downloaded BlobUI installer size does not match GitHub's release record.".into(),
        );
    }
    if let Some(expected) = release.installer_digest.as_deref() {
        let actual = Sha256::digest(&response.body)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        if actual != expected {
            return Err("The downloaded BlobUI installer failed its SHA-256 check.".into());
        }
    }
    Ok(response.body)
}

pub(crate) fn resolve_app_directory(
    install_directory: &Path,
    current_exe: Option<&Path>,
    local_app_data: Option<&Path>,
) -> Result<PathBuf, String> {
    let install = validate_install_directory(install_directory)?;
    let mut found_mismatched_pointer = false;
    if let Some(current_exe) = current_exe {
        reject_reparse_path(current_exe)?;
        for ancestor in current_exe.parent().into_iter().flat_map(Path::ancestors) {
            let pointer_path = ancestor.join(".blobui-install.json");
            match fs::symlink_metadata(&pointer_path) {
                Ok(_) => {
                    if let Some(app) =
                        validate_app_pointer(ancestor, &pointer_path, &install)?
                    {
                        return Ok(app);
                    }
                    found_mismatched_pointer = true;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => {
                    return Err(
                        "The running Settings app install pointer could not be inspected safely."
                            .into(),
                    )
                }
            }
        }
    }
    if let Some(app) = app_directory_from_install_manifest(&install)? {
        let pointer = app.join(".blobui-install.json");
        if let Some(app) = validate_app_pointer(&app, &pointer, &install)? {
            return Ok(app);
        }
        found_mismatched_pointer = true;
    }
    if let Some(local_app_data) = local_app_data {
        let app = local_app_data.join("Programs/BlobUI");
        let pointer = app.join(".blobui-install.json");
        match fs::symlink_metadata(&pointer) {
            Ok(_) => {
                if let Some(app) = validate_app_pointer(&app, &pointer, &install)? {
                    return Ok(app);
                }
                found_mismatched_pointer = true;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(
                    "The installed BlobUI app pointer could not be inspected safely.".into(),
                )
            }
        }
    }
    if found_mismatched_pointer {
        Err("The installed BlobUI app belongs to a different Anytype folder.".into())
    } else {
        Err(
            "The installed BlobUI app folder could not be found. Run the installer once before using self-updates."
                .into(),
        )
    }
}

pub(crate) fn locate_app_install(
    current_exe: Option<&Path>,
    local_app_data: Option<&Path>,
) -> Result<(PathBuf, PathBuf), String> {
    let mut candidates = Vec::new();
    if let Some(current_exe) = current_exe {
        for ancestor in current_exe.parent().into_iter().flat_map(Path::ancestors) {
            candidates.push(ancestor.to_path_buf());
        }
    }
    if let Some(local_app_data) = local_app_data {
        let default = local_app_data.join("Programs/BlobUI");
        if !candidates.contains(&default) {
            candidates.push(default);
        }
    }

    for app in candidates {
        let pointer_path = app.join(".blobui-install.json");
        match fs::symlink_metadata(&pointer_path) {
            Ok(metadata) if metadata.is_file() => {
                reject_reparse_path(&app)?;
                reject_reparse_path(&pointer_path)?;
                let pointer: Value = serde_json::from_slice(&fs::read(&pointer_path).map_err(|_| {
                    "The installed BlobUI app pointer could not be read safely.".to_string()
                })?)
                .map_err(|_| "The installed BlobUI app pointer is invalid.".to_string())?;
                let stored = pointer
                    .get("installDirectory")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "The installed BlobUI app pointer is invalid.".to_string())?;
                let install = validate_install_directory(Path::new(stored))?;
                if let Some(app) = validate_app_pointer(&app, &pointer_path, &install)? {
                    return Ok((app, install));
                }
            }
            Ok(_) => return Err("The installed BlobUI app pointer is not a regular file.".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err("The installed BlobUI app pointer could not be inspected safely.".into())
            }
        }
    }
    Err("The installed BlobUI app folder could not be found. Run the installer once before using Settings.".into())
}

fn app_directory_from_install_manifest(install: &Path) -> Result<Option<PathBuf>, String> {
    let path = install.join("blob/.blobui-managed-files.json");
    let bytes = match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => {
            reject_reparse_path(&path)?;
            fs::read(&path).map_err(|_| {
                "The selected BlobUI runtime manifest could not be read safely.".to_string()
            })?
        }
        Ok(_) => {
            return Err("The selected BlobUI runtime manifest is not a regular file.".into())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err("The selected BlobUI runtime manifest could not be inspected safely.".into())
        }
    };
    let manifest: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "The selected BlobUI runtime manifest is invalid.".to_string())?;
    match manifest.get("appDirectory") {
        None => Ok(None),
        Some(Value::String(value)) if !value.trim().is_empty() => {
            Ok(Some(PathBuf::from(value)))
        }
        Some(_) => Err("The selected BlobUI app directory pointer is invalid.".into()),
    }
}

fn validate_app_pointer(
    app: &Path,
    pointer_path: &Path,
    install: &Path,
) -> Result<Option<PathBuf>, String> {
    reject_reparse_path(app)?;
    reject_reparse_path(pointer_path)?;
    let app = app
        .canonicalize()
        .map_err(|_| "The installed BlobUI app folder could not be resolved.".to_string())?;
    let pointer: Value = serde_json::from_slice(
        &fs::read(pointer_path)
            .map_err(|_| "The installed BlobUI app pointer could not be read.".to_string())?,
    )
    .map_err(|_| "The installed BlobUI app pointer is invalid.".to_string())?;
    let stored = pointer
        .get("installDirectory")
        .and_then(Value::as_str)
        .ok_or_else(|| "The installed BlobUI app pointer is invalid.".to_string())?;
    let stored = Path::new(stored)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(stored));
    if !same_path(&stored, install) {
        return Ok(None);
    }
    let settings_name = if cfg!(windows) { "blobui-settings.exe" } else { "blobui-settings" };
    for relative in [
        settings_name.to_string(),
        format!("settings-app/dist/{settings_name}"),
    ] {
        let executable = app.join(relative);
        reject_reparse_path(&executable)?;
        if !fs::symlink_metadata(&executable).is_ok_and(|metadata| metadata.is_file()) {
            return Err("The selected BlobUI app folder is missing a Settings executable.".into());
        }
    }
    Ok(Some(app))
}

pub(crate) fn cleanup_staged_installers(install_directory: &Path) {
    let Ok(install) = validate_install_directory(install_directory) else {
        return;
    };
    let staging = install.join("blob/staging");
    if reject_reparse_path(&staging).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(&staging) else {
        return;
    };

    for entry in entries.flatten() {
        if !entry
            .file_name()
            .to_string_lossy()
            .starts_with(".blobui-update-")
        {
            continue;
        }
        if !entry.file_type().is_ok_and(|file_type| file_type.is_dir()) {
            continue;
        }
        let directory = entry.path();
        if reject_reparse_path(&directory).is_err() {
            continue;
        }

        // The staged executable may still be mapped by the installer that
        // reopened Settings. Retry briefly until Windows releases that file.
        for attempt in 0..20 {
            match fs::remove_dir_all(&directory) {
                Ok(()) => break,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
                Err(_) if attempt < 19 => {
                    std::thread::sleep(std::time::Duration::from_millis(250))
                }
                Err(_) => break,
            }
        }
    }
}

struct StagedInstaller {
    directory: PathBuf,
    executable: PathBuf,
    retain: bool,
}

impl Drop for StagedInstaller {
    fn drop(&mut self) {
        if !self.retain {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }
}

fn stage_installer(install: &Path, bytes: &[u8]) -> Result<StagedInstaller, String> {
    let install = validate_install_directory(install)?;
    let staging = install.join("blob/staging");
    reject_reparse_path(&staging)?;
    fs::create_dir_all(&staging)
        .map_err(|_| "Could not prepare the BlobUI installer staging folder.".to_string())?;
    reject_reparse_path(&staging)?;
    let directory = staging.join(format!(
        ".blobui-update-{}-{:x}",
        std::process::id(),
        unique_nonce()
    ));
    fs::create_dir(&directory)
        .map_err(|_| "Could not create a private BlobUI installer staging folder.".to_string())?;
    let executable = directory.join(if cfg!(windows) { "blobui-installer.exe" } else { "blobui-installer" });
    let result = (|| {
        reject_reparse_path(&directory)?;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&executable)
            .map_err(|_| "Could not stage the downloaded BlobUI installer.".to_string())?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "Could not finish staging the downloaded BlobUI installer.".to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o700))
                .map_err(|_| "Could not make the staged BlobUI installer executable.".to_string())?;
        }
        reject_reparse_path(&executable)?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_dir_all(&directory);
        return Err(error);
    }
    Ok(StagedInstaller {
        directory,
        executable,
        retain: false,
    })
}

fn launch_update_installer(
    executable: &Path,
    app: &Path,
    install: &Path,
    tag: &str,
    installer_asset: &str,
) -> Result<(), String> {
    validate_installer_url(
        &format!("https://github.com/{OWNER}/{REPOSITORY}/releases/download/{tag}/{installer_asset}"),
        tag,
        installer_asset,
    )?;
    reject_reparse_path(executable)?;
    if !fs::symlink_metadata(executable).is_ok_and(|metadata| metadata.is_file()) {
        return Err("The staged BlobUI installer is missing.".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut child = Command::new(executable)
            .arg("--no-pause")
            .arg("--update-mode")
            .arg("--release-tag")
            .arg(tag)
            .arg("--app-directory")
            .arg(app)
            .arg("--anytype-directory")
            .arg(install)
            .arg("--wait-pid")
            .arg(std::process::id().to_string())
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|_| "Could not start the verified BlobUI installer.".to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(750));
        if let Some(status) = child
            .try_wait()
            .map_err(|_| "Could not verify that the BlobUI installer started.".to_string())?
        {
            return Err(format!(
                "The BlobUI installer exited before starting the update ({status})."
            ));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let mut child = Command::new(executable)
            .arg("--no-pause")
            .arg("--update-mode")
            .arg("--release-tag")
            .arg(tag)
            .arg("--app-directory")
            .arg(app)
            .arg("--anytype-directory")
            .arg(install)
            .arg("--wait-pid")
            .arg(std::process::id().to_string())
            .spawn()
            .map_err(|_| "Could not start the verified BlobUI installer.".to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(750));
        if let Some(status) = child
            .try_wait()
            .map_err(|_| "Could not verify that the BlobUI installer started.".to_string())?
        {
            return Err(format!(
                "The BlobUI installer exited before starting the update ({status})."
            ));
        }
        Ok(())
    }
}

pub(crate) struct HttpResponse {
    pub(crate) status: u32,
    pub(crate) body: Vec<u8>,
}

pub(crate) fn http_get(host: &str, path: &str, accept: &str, max_bytes: usize) -> Result<HttpResponse, String> {
    if host == crate::web_embeds_github::API_HOST {
        let response = crate::github_auth::get(path, accept, max_bytes)?;
        return Ok(HttpResponse { status: response.status, body: response.body });
    }
    http_get_with_headers(host, path, accept, &[], max_bytes)
}

#[cfg(windows)]
pub(crate) fn http_get_with_headers(
    host: &str,
    path: &str,
    accept: &str,
    extra_headers: &[&str],
    max_bytes: usize,
) -> Result<HttpResponse, String> {
    use std::ptr;
    use windows_sys::Win32::Networking::WinHttp::*;

    struct Handle(*mut std::ffi::c_void);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    WinHttpCloseHandle(self.0);
                }
            }
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(Some(0)).collect()
    }
    if !matches!(host, "api.github.com" | "github.com" | "raw.githubusercontent.com" | "avatars.githubusercontent.com")
        || !path.starts_with('/') || path.chars().any(char::is_control)
        || accept.chars().any(char::is_control) {
        return Err("The update request target is invalid.".into());
    }
    let user_agent = wide("BlobUI Settings updater");
    let host_wide = wide(host);
    let path_wide = wide(path);
    let get = wide("GET");
    let mut header_text = format!("Accept: {accept}\r\nUser-Agent: BlobUI-Settings\r\n");
    for header in extra_headers {
        if header.chars().any(|ch| ch == '\r' || ch == '\n' || ch.is_control() && ch != '\t') || !header.contains(':') {
            return Err("A BlobUI metadata request header is invalid.".into());
        }
        header_text.push_str(header);
        header_text.push_str("\r\n");
    }
    let headers = wide(&header_text);
    let session = Handle(unsafe {
        WinHttpOpen(
            user_agent.as_ptr(),
            WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
            ptr::null(),
            ptr::null(),
            0,
        )
    });
    if session.0.is_null() {
        return Err("Windows could not start the BlobUI updater connection.".into());
    }
    if unsafe { WinHttpSetTimeouts(session.0, 15_000, 15_000, 15_000, 30_000) } == 0 {
        return Err(
            "Windows could not set a safe timeout for the BlobUI updater connection.".into(),
        );
    }
    let connection = Handle(unsafe { WinHttpConnect(session.0, host_wide.as_ptr(), 443, 0) });
    if connection.0.is_null() {
        return Err("Windows could not connect to GitHub for a BlobUI update.".into());
    }
    let request = Handle(unsafe {
        WinHttpOpenRequest(
            connection.0,
            get.as_ptr(),
            path_wide.as_ptr(),
            ptr::null(),
            ptr::null(),
            ptr::null(),
            WINHTTP_FLAG_SECURE,
        )
    });
    if request.0.is_null() {
        return Err("Windows could not prepare the GitHub update request.".into());
    }
    let sent = unsafe {
        WinHttpSendRequest(
            request.0,
            headers.as_ptr(),
            u32::MAX,
            ptr::null_mut(),
            0,
            0,
            0,
        )
    };
    if sent == 0 || unsafe { WinHttpReceiveResponse(request.0, ptr::null_mut()) } == 0 {
        return Err("Could not reach GitHub to check for BlobUI updates.".into());
    }
    let mut status = 0u32;
    let mut status_bytes = std::mem::size_of::<u32>() as u32;
    if unsafe {
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            ptr::null(),
            (&mut status as *mut u32).cast(),
            &mut status_bytes,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err("GitHub did not return an HTTP status for the update request.".into());
    }
    let mut body = Vec::new();
    loop {
        let mut available = 0u32;
        if unsafe { WinHttpQueryDataAvailable(request.0, &mut available) } == 0 {
            return Err("GitHub's update response could not be read.".into());
        }
        if available == 0 {
            break;
        }
        if body.len().saturating_add(available as usize) > max_bytes {
            return Err("GitHub's update response is larger than the supported limit.".into());
        }
        let start = body.len();
        body.resize(start + available as usize, 0);
        let mut read = 0u32;
        if unsafe {
            WinHttpReadData(
                request.0,
                body[start..].as_mut_ptr().cast(),
                available,
                &mut read,
            )
        } == 0
        {
            return Err("GitHub's update response could not be read.".into());
        }
        body.truncate(start + read as usize);
    }
    Ok(HttpResponse { status, body })
}

#[cfg(not(windows))]
pub(crate) fn http_get_with_headers(host: &str, path: &str, accept: &str, extra_headers: &[&str], max_bytes: usize) -> Result<HttpResponse, String> {
    if !matches!(host, "api.github.com" | "github.com" | "raw.githubusercontent.com" | "avatars.githubusercontent.com")
        || !path.starts_with('/') || path.chars().any(char::is_control)
        || accept.chars().any(char::is_control) {
        return Err("The update request target is invalid.".into());
    }
    let max_bytes = max_bytes.min(256 * 1024 * 1024);
    let url = format!("https://{host}{path}");
    let mut command = Command::new("curl");
    command.args([
        "--silent", "--show-error", "--location", "--proto", "=https",
        "--proto-redir", "=https", "--tlsv1.2", "--max-time", "60",
        "--max-filesize", &max_bytes.to_string(), "--write-out", "\n%{http_code}",
        "--header", &format!("Accept: {accept}"), "--header", "User-Agent: BlobUI-Headless",
    ]);
    for header in extra_headers {
        if header.chars().any(char::is_control) || !header.contains(':') {
            return Err("A BlobUI metadata request header is invalid.".into());
        }
        command.arg("--header").arg(header);
    }
    let output = command
        .arg("--url").arg(&url)
        .output()
        .map_err(|_| "Install curl to check for and download BlobUI Headless updates.".to_string())?;
    if output.stdout.len() > max_bytes.saturating_add(16) {
        return Err("The GitHub update response is larger than the supported limit.".into());
    }
    let marker = output.stdout.iter().rposition(|byte| *byte == b'\n')
        .ok_or("GitHub returned an invalid update response.")?;
    let status = std::str::from_utf8(&output.stdout[marker + 1..])
        .ok().and_then(|text| text.trim().parse::<u32>().ok())
        .ok_or("GitHub returned an invalid HTTP status for the update request.")?;
    let body = output.stdout[..marker].to_vec();
    if !output.status.success() && status == 0 {
        return Err("Could not reach GitHub to check for BlobUI Headless updates.".into());
    }
    Ok(HttpResponse { status, body })
}

fn read_manifest(path: &Path) -> Result<PreviousManifest, String> {
    reject_reparse_path(path)?;
    let bytes = fs::read(path)
        .map_err(|_| "The saved BlobUI install manifest could not be read.".to_string())?;
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "The saved BlobUI install manifest is invalid.".to_string())?;
    if value.get("manifestVersion").and_then(Value::as_u64) != Some(1) {
        return Err("The saved BlobUI install manifest has an unsupported format.".into());
    }
    let list = value
        .get("managedFiles")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            "The saved BlobUI install manifest is missing its managed file list.".to_string()
        })?;
    for item in list {
        let raw = item.as_str().ok_or_else(|| {
            "The saved BlobUI install manifest contains an invalid file path.".to_string()
        })?;
        validate_managed_key(raw)?;
    }
    let release_version = value
        .get("releaseVersion")
        .and_then(Value::as_str)
        .map(str::to_owned);
    Ok(PreviousManifest {
        release_version,
    })
}

fn validate_managed_key(raw: &str) -> Result<Option<String>, String> {
    let key = raw.replace('\\', "/");
    if key.trim().is_empty()
        || key.starts_with('/')
        || key.contains(':')
        || key
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err("The BlobUI install manifest contains an unsafe file path.".into());
    }
    if key.eq_ignore_ascii_case("assets/spacebanner/banner.png") {
        return Ok(None);
    }
    if !(key.starts_with("assets/")
        || key.starts_with("runtime/scripts/")
        || key.starts_with("runtime/Dev/")
        || key.starts_with("runtime/assets/")
        || key == "runtime/settings-app.exe"
        || key == "runtime/blobui-release.json"
        || key == "runtime/changelogs.md"
        || key == "runtime/Changelogs.md"
        || key == "runtime/md-images.yaml"
        || key == "runtime/Changelogs.yaml")
    {
        return Err("The BlobUI install manifest contains an unsupported file path.".into());
    }
    Ok(Some(key))
}

pub fn validate_install_directory(path: &Path) -> Result<PathBuf, String> {
    reject_reparse_path(path)?;
    let install = path
        .canonicalize()
        .map_err(|_| "The selected Anytype installation folder does not exist.".to_string())?;
    if !install.is_dir() {
        return Err("The selected Anytype installation folder does not exist.".into());
    }
    ensure_not_release_path(&install)?;
    reject_reparse_path(&install)?;
    let data_path = install.join("blob/data.json");
    reject_reparse_path(&data_path)?;
    let bytes = read_install_data(&data_path)?;
    let data: Value = crate::parse_settings_json(&bytes)
        .map_err(|_| "BlobUI data.json in the selected Anytype folder is invalid.".to_string())?;
    if !data_matches_install(&data, &install) {
        return Err("BlobUI settings do not match the selected Anytype folder.".into());
    }
    Ok(install)
}

/// Read the legacy install settings file, tolerating the brief window in
/// which a concurrent atomic replacement hides or locks it.
fn read_install_data(path: &Path) -> Result<Vec<u8>, String> {
    const RETRY_LIMIT: u32 = 8;
    for attempt in 0..=RETRY_LIMIT {
        match fs::read(path) {
            Ok(bytes) => return Ok(bytes),
            Err(error) if attempt == RETRY_LIMIT || !is_transient_file_error(&error) => {
                return Err(
                    "BlobUI settings were not found in the selected Anytype folder.".to_string(),
                );
            }
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(25)),
        }
    }
    unreachable!()
}

fn data_matches_install(data: &Value, install: &Path) -> bool {
    let Some(saved) = data.get("installDirectory").and_then(Value::as_str) else {
        return false;
    };
    let saved = Path::new(saved)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(saved));
    same_path(&saved, install)
}

fn same_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

fn ensure_not_release_path(path: &Path) -> Result<(), String> {
    if path.components().any(|component| match component {
        Component::Normal(part) => part.eq_ignore_ascii_case("Releases"),
        _ => false,
    }) {
        return Err("BlobUI will not update an installation inside a Releases folder.".into());
    }
    Ok(())
}

fn reject_reparse_path(path: &Path) -> Result<(), String> {
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) if metadata.file_type().is_symlink() || is_reparse_point(&metadata) => {
                return Err(
                    "A BlobUI update path contains a symbolic link or reparse point.".into(),
                );
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("A BlobUI update path could not be inspected safely.".into()),
        }
    }
    Ok(())
}

#[cfg(windows)]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & 0x400 != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_: &fs::Metadata) -> bool {
    false
}

fn unique_nonce() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    fn fixture_root(label: &str) -> PathBuf {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".test-run")
            .join(format!(
                "updater-{label}-{}-{}",
                std::process::id(),
                unique_nonce()
            ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn autoplay_defaults_on_and_preserves_explicit_false() {
        assert!(UpdaterPreferences::default().autoplay_videos);
        assert!(serde_json::from_str::<UpdaterPreferences>("{}").unwrap().autoplay_videos);
        let preferences: UpdaterPreferences = serde_json::from_str(r#"{"autoplayVideos":false}"#).unwrap();
        assert!(!preferences.autoplay_videos);
        let roundtrip: UpdaterPreferences = serde_json::from_str(&serde_json::to_string(&preferences).unwrap()).unwrap();
        assert!(!roundtrip.autoplay_videos);
        let draft: UpdaterSettingsDraft = serde_json::from_value(json!({ "installDirectory": "", "startOnLogin": false, "automaticUpdatesEnabled": false, "automaticChecksEnabled": true })).unwrap();
        assert!(draft.autoplay_videos);
    }

    #[test]
    fn release_channel_defaults_to_release_and_round_trips_dev() {
        assert_eq!(UpdaterPreferences::default().release_channel, ReleaseChannel::Release);
        assert_eq!(serde_json::from_str::<UpdaterPreferences>("{}").unwrap().release_channel, ReleaseChannel::Release);
        let preferences: UpdaterPreferences = serde_json::from_str(r#"{"releaseChannel":"dev"}"#).unwrap();
        assert_eq!(preferences.release_channel, ReleaseChannel::Dev);
        let draft: UpdaterSettingsDraft = serde_json::from_value(json!({
            "installDirectory": "", "automaticUpdatesEnabled": false, "automaticChecksEnabled": true,
            "releaseChannel": "dev"
        })).unwrap();
        assert_eq!(draft.release_channel, ReleaseChannel::Dev);
        assert_eq!(ReleaseChannel::from_settings_value("main"), Some(ReleaseChannel::Release));
        assert_eq!(ReleaseChannel::from_settings_value("dev"), Some(ReleaseChannel::Dev));
        assert_eq!(ReleaseChannel::from_settings_value("beta"), None);
    }

    #[test]
    fn dev_release_labels_keep_the_requested_prefix_and_support_channel_switches() {
        assert_eq!(normalize_version_label("dev-1.4.2").as_deref(), Some("dev-1.4.2"));
        assert_eq!(release_tag_for_version("dev-1.4.2").as_deref(), Some("dev-1.4.2"));
        assert_eq!(release_tag_for_version("1.4.2").as_deref(), Some("v1.4.2"));
        assert!(release_version_is_newer("1.4.2", "1.4.1"));
        assert!(release_version_is_newer("dev-1.4.2", "1.4.2"));
        assert!(release_version_is_newer("1.4.2", "dev-1.4.2"));
        assert!(!release_version_is_newer("dev-1.4.2", "dev-1.4.2"));
        assert_eq!(
            version_label_from_metadata(r#"{"formatVersion":1,"version":"dev-1.4.2"}"#).as_deref(),
            Some("dev-1.4.2")
        );
    }

    #[test]
    fn release_videos_validate_local_paths_signatures_and_limits() {
        let root = fixture_root("video");
        fs::create_dir_all(root.join("assets/changelogs")).unwrap();
        let file = root.join("assets/changelogs/demo.mp4");
        fs::write(&file, b"\x00\x00\x00\x18ftypmp42").unwrap();
        assert!(release_note_video(&root, "assets/changelogs/demo.mp4").unwrap().starts_with("data:video/mp4;base64,"));
        for path in ["assets/changelogs/../demo.mp4", "C:/demo.mp4", "assets/changelogs/missing.mp4", "assets/changelogs/demo.png"] {
            assert!(release_note_video(&root, path).is_err());
        }
        fs::write(&file, b"not an MP4").unwrap();
        assert!(release_note_video(&root, "assets/changelogs/demo.mp4").is_err());
        fs::OpenOptions::new().write(true).open(&file).unwrap().set_len(MAX_RELEASE_VIDEO_BYTES + 1).unwrap();
        assert!(release_note_video(&root, "assets/changelogs/demo.mp4").is_err());
        assert!(release_note_history_video("../main", "assets/changelogs/demo.mp4").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn release_record_accepts_only_the_pinned_official_installer_asset() {
        let release_asset = installer_asset_name(ReleaseChannel::Release);
        let record = json!({
            "tag_name": "v1.2.0",
            "assets": [{
                "name": release_asset,
                "browser_download_url": format!("https://github.com/PainterFlow/Anytype-BlobUI/releases/download/v1.2.0/{release_asset}"),
                "size": 125,
                "digest": null
            }]
        });
        let parsed = release_info_from_record(&record).unwrap();
        assert_eq!(parsed.tag, "v1.2.0");
        assert_eq!(parsed.version_label, "1.2.0");
        assert_eq!(parsed.installer_size, 125);
        assert_eq!(parsed.installer_digest, None);

        let mut forged = record.clone();
        forged["assets"][0]["browser_download_url"] =
            json!("https://example.invalid/blobui-installer.exe");
        assert!(release_info_from_record(&forged)
            .unwrap_err()
            .contains("unexpected installer location"));
        let mut wrong_tag = record.clone();
        wrong_tag["assets"][0]["browser_download_url"] = json!(format!("https://github.com/PainterFlow/Anytype-BlobUI/releases/download/v1.2.1/{release_asset}"));
        assert!(release_info_from_record(&wrong_tag)
            .unwrap_err()
            .contains("unexpected installer location"));
        let mut bad_size = record.clone();
        bad_size["assets"][0]["size"] = json!(MAX_INSTALLER_BYTES as u64 + 1);
        assert!(release_info_from_record(&bad_size)
            .unwrap_err()
            .contains("invalid size"));
        let mut bad_digest = record;
        bad_digest["assets"][0]["digest"] = json!("sha256:bad");
        assert!(release_info_from_record(&bad_digest)
            .unwrap_err()
            .contains("digest is invalid"));

        let dev_asset = installer_asset_name(ReleaseChannel::Dev);
        let dev = json!({
            "tag_name": "dev-1.2.1",
            "prerelease": true,
            "assets": [{
                "name": dev_asset,
                "browser_download_url": format!("https://github.com/PainterFlow/Anytype-BlobUI/releases/download/dev-1.2.1/{dev_asset}"),
                "size": 125,
                "digest": null
            }]
        });
        let dev = release_info_from_record(&dev).unwrap();
        assert_eq!(dev.version_label, "dev-1.2.1");
        assert_eq!(dev.installer_asset, dev_asset);
    }

    #[test]
    fn failed_release_blocks_automatic_retry_but_keeps_manual_update_available() {
        let root = fixture_root("failed-auto-retry");
        let (install, _, _, _) = install_fixture(&root);
        let fallback = root.join("runtime");
        let mut preferences = UpdaterPreferences {
            latest_version: Some("1.2.0".into()),
            last_failed_install_version: Some("1.2.0".into()),
            last_check_status: Some("available".into()),
            ..UpdaterPreferences::default()
        };

        let state = state_for(&install, &preferences, Some(&fallback)).unwrap();
        assert!(state.update_available);
        assert!(state.automatic_update_blocked);
        assert!(state.message.unwrap().contains("choose Update now to retry"));

        preferences.latest_version = Some("1.3.0".into());
        let newer = state_for(&install, &preferences, Some(&fallback)).unwrap();
        assert!(newer.update_available);
        assert!(!newer.automatic_update_blocked);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn resolves_only_the_app_pointer_for_the_selected_anytype_install() {
        let root = fixture_root("app-pointer");
        let install = root.join("Anytype data");
        let blob = install.join("blob");
        fs::create_dir_all(&blob).unwrap();
        let mut settings = vec![0xEF, 0xBB, 0xBF];
        settings.extend_from_slice(
            &serde_json::to_vec(&json!({"installDirectory": install})).unwrap(),
        );
        fs::write(blob.join("data.json"), settings).unwrap();
        assert_eq!(
            validate_install_directory(&install).unwrap(),
            install.canonicalize().unwrap()
        );
        let local_app_data = root.join("LocalAppData");
        let app = local_app_data.join("Programs/BlobUI");
        fs::create_dir_all(app.join("settings-app/dist")).unwrap();
        let settings_name = if cfg!(windows) { "blobui-settings.exe" } else { "blobui-settings" };
        fs::write(app.join(settings_name), b"root exe").unwrap();
        fs::write(
            app.join("settings-app/dist").join(settings_name),
            b"nested exe",
        )
        .unwrap();
        fs::write(
            app.join(".blobui-install.json"),
            serde_json::to_vec(&json!({"installDirectory": install})).unwrap(),
        )
        .unwrap();
        let workspace_exe = Path::new(env!("CARGO_MANIFEST_DIR")).join("dist").join(settings_name);
        let resolved =
            resolve_app_directory(&install, Some(&workspace_exe), Some(&local_app_data)).unwrap();
        assert_eq!(resolved, app.canonicalize().unwrap());
        let installed_exe = app.join("settings-app/dist").join(settings_name);
        let (located_app, located_install) =
            locate_app_install(Some(&installed_exe), Some(&local_app_data)).unwrap();
        assert_eq!(located_app, app.canonicalize().unwrap());
        assert_eq!(located_install, install.canonicalize().unwrap());

        fs::write(
            app.join(".blobui-install.json"),
            br#"{"installDirectory":"C:\\Elsewhere"}"#,
        )
        .unwrap();
        assert!(
            resolve_app_directory(&install, Some(&workspace_exe), Some(&local_app_data))
                .unwrap_err()
                .contains("different Anytype folder")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recovery_repairs_invalid_preferences_and_preserves_valid_options() {
        let root = fixture_root("profile-recovery");
        let app_data = root.join("APPDATA/anytype");
        let first_install = root.join("First Anytype");
        let second_install = root.join("Second Anytype");
        for install in [&first_install, &second_install] {
            fs::create_dir_all(install.join("blob")).unwrap();
            fs::write(
                install.join("blob/data.json"),
                serde_json::to_vec(&json!({"installDirectory": install})).unwrap(),
            )
            .unwrap();
        }

        let path = preferences_path(&app_data);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"invalid-json").unwrap();
        recover_install_directory(&app_data, &first_install).unwrap();
        let repaired = load_preferences(&path).unwrap();
        assert_eq!(
            repaired.install_directory.as_deref(),
            Some(first_install.canonicalize().unwrap().to_string_lossy().as_ref())
        );
        assert!(!repaired.automatic_updates_enabled);
        assert!(repaired.automatic_checks_enabled);

        let mut preferences = repaired;
        preferences.automatic_updates_enabled = true;
        preferences.automatic_checks_enabled = false;
        save_preferences(&path, &preferences).unwrap();
        recover_install_directory(&app_data, &second_install).unwrap();
        let preserved = load_preferences(&path).unwrap();
        assert_eq!(
            preserved.install_directory.as_deref(),
            Some(second_install.canonicalize().unwrap().to_string_lossy().as_ref())
        );
        assert!(preserved.automatic_updates_enabled);
        assert!(!preserved.automatic_checks_enabled);
        fs::remove_dir_all(root).unwrap();
    }

    fn install_fixture(root: &Path) -> (PathBuf, Vec<u8>, Vec<u8>, Vec<u8>) {
        let install = root.join("Anytype data");
        let blob = install.join("blob");
        let data = json!({
            "installDirectory": install,
            "settings": {
                "fontFamily": "Inter", "codeFontFamily": "Consolas", "accentColor": "#2678B2",
                "bannerImage": "", "reducedMotion": false, "tabHoverEffect": false,
                "linkHoverEffect": false, "objectMentionHoverEffect": false
            },
            "apiConnection": { "enabled": false },
            "calendarObjectColors": {}
        });
        let data_bytes = serde_json::to_vec_pretty(&data).unwrap();
        let credential_bytes = b"dpapi-credential-sentinel".to_vec();
        let custom_banner = b"custom-banner-sentinel".to_vec();
        fs::create_dir_all(blob.join("runtime/Dev")).unwrap();
        fs::create_dir_all(blob.join("runtime/assets/spacebanner")).unwrap();
        fs::create_dir_all(blob.join("runtime/scripts")).unwrap();
        fs::create_dir_all(blob.join("assets/spacebanner")).unwrap();
        fs::create_dir_all(blob.join("credentials")).unwrap();
        fs::write(blob.join("data.json"), &data_bytes).unwrap();
        fs::write(
            blob.join("credentials/anytype-api-key.dpapi"),
            &credential_bytes,
        )
        .unwrap();
        fs::write(install.join("custom.css"), b"old-generated-css").unwrap();
        fs::write(blob.join("assets/spacebanner/banner.png"), &custom_banner).unwrap();
        fs::write(
            blob.join("runtime/Dev/local.css"),
            b".local-theme { color: teal; }",
        )
        .unwrap();
        fs::write(
            blob.join("runtime/Dev/old-managed.css"),
            b".obsolete { color: red; }",
        )
        .unwrap();
        fs::write(blob.join("runtime/scripts/old.ps1"), b"old managed script").unwrap();
        fs::write(blob.join("runtime/settings-app.exe"), b"running executable").unwrap();
        fs::write(blob.join("assets/obsolete.png"), b"obsolete managed asset").unwrap();
        let manifest = json!({
            "manifestVersion": 1,
            "releaseVersion": "1.0.0",
            "managedFiles": [
                "runtime/Dev/old-managed.css", "runtime/scripts/old.ps1", "assets/obsolete.png",
                "runtime/settings-app.exe"
            ]
        });
        fs::write(
            blob.join(".blobui-managed-files.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        (install, data_bytes, credential_bytes, custom_banner)
    }

    #[test]
    fn release_metadata_validates_schema_and_semantic_version() {
        assert!(version_from_metadata(RELEASE_METADATA).is_some());
        assert_eq!(
            version_from_metadata(r#"{"formatVersion":1,"version":"1.2.0"}"#).unwrap().to_string(),
            "1.2.0"
        );
        for invalid in [
            r#"{"formatVersion":2,"version":"1.2.0"}"#,
            r#"{"formatVersion":1,"version":"invalid"}"#,
            r#"{"version":"1.2.0"}"#,
            "invalid json",
        ] {
            assert!(version_from_metadata(invalid).is_none());
        }
    }

    #[test]
    fn development_build_compares_updates_with_its_compiled_version() {
        let root = fixture_root("development-version");
        let (install, _, _, _) = install_fixture(&root);
        let runtime = root.join("runtime");
        fs::create_dir_all(runtime.join(".git")).unwrap();
        let mut preferences = UpdaterPreferences {
            latest_version: Some("1.2.0".into()),
            last_check_status: Some("available".into()),
            ..UpdaterPreferences::default()
        };

        let current = state_for(&install, &preferences, Some(&runtime)).unwrap();
        assert_eq!(current.current_version, env!("BLOBUI_BUILD_VERSION"));
        assert!(!current.update_available);

        let compiled = semver::Version::parse(env!("CARGO_PKG_VERSION")).unwrap();
        preferences.latest_version = Some(format!("{}.0.0", compiled.major + 1));
        let future = state_for(&install, &preferences, Some(&runtime)).unwrap();
        assert!(future.update_available);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn pending_release_note_version_restores_release_tag_prefix() {
        assert_eq!(release_tag_for_version("1.2.0").as_deref(), Some("v1.2.0"));
        assert!(release_tag_for_version("invalid").is_none());
    }

    #[test]
    fn release_notes_are_available_only_for_the_installed_pending_version_and_ack_on_close() {
        let root = fixture_root("release-notes");
        let app_data = root.join("APPDATA/anytype");
        let (install, _, _, _) = install_fixture(&root);
        let runtime = install.join("blob/runtime");
        fs::write(runtime.join("changelogs.md"), "# BlobUI 1.0.0\n\nUpdated settings.\n").unwrap();
        fs::write(runtime.join("md-images.yaml"), "images: []\n").unwrap();
        let path = preferences_path(&app_data);
        let mut preferences = UpdaterPreferences {
            pending_changelog_version: Some("1.0.0".into()),
            ..UpdaterPreferences::default()
        };
        save_preferences(&path, &preferences).unwrap();

        // Packaged notes let an installed build show its changelog without a GitHub request.
        assert!(!is_development_runtime(&runtime));
        assert_eq!(load_preferences(&path).unwrap().pending_changelog_version.as_deref(), Some("1.0.0"));
        let notes = get_release_notes(&app_data, &install, Some(&runtime)).unwrap().unwrap();
        assert_eq!(notes.version, "1.0.0");
        assert_eq!(notes.markdown, "# BlobUI 1.0.0\n\nUpdated settings.\n");

        assert!(acknowledge_release_notes(&app_data, &install, &runtime, "1.0.0").unwrap());
        assert!(get_release_notes(&app_data, &install, Some(&runtime)).unwrap().is_none());
        assert_eq!(load_preferences(&path).unwrap().pending_changelog_version, None);

        preferences.pending_changelog_version = Some("1.1.0".into());
        save_preferences(&path, &preferences).unwrap();
        assert!(get_release_notes(&app_data, &install, Some(&runtime)).unwrap().is_none());
        assert!(!acknowledge_release_notes(&app_data, &install, &runtime, "1.1.0").unwrap());
        assert_eq!(load_preferences(&path).unwrap().pending_changelog_version.as_deref(), Some("1.1.0"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn latest_release_notes_do_not_require_or_consume_a_pending_update() {
        let root = fixture_root("latest-release-notes");
        let (install, _, _, _) = install_fixture(&root);
        let app_data = root.join("APPDATA/anytype");
        let runtime = install.join("blob/runtime");
        fs::write(runtime.join("changelogs.md"), "# Latest notes\n").unwrap();
        fs::write(runtime.join("md-images.yaml"), "images: []\n").unwrap();
        assert!(!is_development_runtime(&runtime));
        let packaged = get_latest_release_notes(Some(&install), Some(&runtime), ReleaseChannel::Release).unwrap().unwrap();
        assert_eq!(packaged.version, "1.0.0");
        assert_eq!(packaged.markdown, "# Latest notes\n");
        fs::create_dir(runtime.join(".git")).unwrap();
        assert!(is_development_runtime(&runtime));
        let notes = get_latest_release_notes(Some(&install), Some(&runtime), ReleaseChannel::Release).unwrap().unwrap();
        assert_eq!(notes.version, env!("BLOBUI_BUILD_VERSION"));
        assert_eq!(notes.markdown, "# Latest notes\n");
        assert_eq!(notes.image_manifest, "images: []\n");
        assert_eq!(load_preferences(&preferences_path(&app_data)).unwrap().pending_changelog_version, None);
        fs::remove_file(runtime.join("md-images.yaml")).unwrap();
        fs::write(runtime.join("Changelogs.yaml"), "images: []\n").unwrap();
        assert_eq!(get_latest_release_notes(Some(&install), Some(&runtime), ReleaseChannel::Release).unwrap().unwrap().image_manifest, "images: []\n");
        fs::remove_file(runtime.join("Changelogs.yaml")).unwrap();
        assert_eq!(get_latest_release_notes(Some(&install), Some(&runtime), ReleaseChannel::Release).unwrap().unwrap().image_manifest, "images: []\n");
        fs::write(runtime.join("changelogs.md"), "  \n").unwrap();
        assert!(get_latest_release_notes(Some(&install), Some(&runtime), ReleaseChannel::Release).unwrap().is_none());
        fs::write(runtime.join("changelogs.md"), "# Latest notes\n").unwrap();
        fs::remove_file(runtime.join("changelogs.md")).unwrap();
        fs::write(runtime.join("Changelogs.md"), "# Legacy notes\n").unwrap();
        assert_eq!(get_latest_release_notes(Some(&install), Some(&runtime), ReleaseChannel::Release).unwrap().unwrap().markdown, "# Legacy notes\n");
        fs::remove_file(runtime.join("Changelogs.md")).unwrap();
        assert!(get_latest_release_notes(Some(&install), Some(&runtime), ReleaseChannel::Release).unwrap().is_none());
        fs::write(runtime.join(".blobui-install.json"), "{}").unwrap();
        assert!(!is_development_runtime(&runtime));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn release_notes_load_from_the_app_package_when_runtime_is_missing() {
        let root = fixture_root("release-notes-without-runtime");
        let (install, _, _, _) = install_fixture(&root);
        let runtime = install.join("blob/runtime");
        fs::remove_dir_all(&runtime).unwrap();
        let app_directory = root.join("Programs/BlobUI");
        let executable_directory = app_directory.join("settings-app/dist");
        fs::create_dir_all(&executable_directory).unwrap();
        fs::write(app_directory.join(".blobui-install.json"), "{}\n").unwrap();
        fs::write(app_directory.join("blobui-release.json"), r#"{"formatVersion":1,"version":"1.0.0"}"#).unwrap();
        fs::write(app_directory.join("changelogs.md"), "# Packaged notes\n\nLoaded beside the app.\n").unwrap();
        fs::write(app_directory.join("md-images.yaml"), "images: []\n").unwrap();

        let app_data = root.join("APPDATA/anytype");
        let mut preferences = UpdaterPreferences {
            pending_changelog_version: Some("1.0.0".into()),
            ..UpdaterPreferences::default()
        };
        save_preferences(&preferences_path(&app_data), &preferences).unwrap();

        let pending = get_release_notes_from_paths(&app_data, &install, None, Some(&executable_directory))
            .unwrap()
            .unwrap();
        assert_eq!(pending.version, "1.0.0");
        assert_eq!(pending.markdown, "# Packaged notes\n\nLoaded beside the app.\n");
        assert_eq!(pending.image_manifest, "images: []\n");

        let latest = get_latest_release_notes_from_paths(Some(&install), None, Some(&executable_directory), ReleaseChannel::Release)
            .unwrap()
            .unwrap();
        assert_eq!(latest.version, "1.0.0");
        assert_eq!(latest.markdown, "# Packaged notes\n\nLoaded beside the app.\n");
        let latest_without_install = get_latest_release_notes_from_paths(None, None, Some(&executable_directory), ReleaseChannel::Release)
            .unwrap()
            .unwrap();
        assert_eq!(latest_without_install.version, "1.0.0");

        preferences.pending_changelog_version = None;
        save_preferences(&preferences_path(&app_data), &preferences).unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn release_note_images_are_confined_size_limited_and_signature_checked() {
        let root = fixture_root("release-note-images");
        let runtime = root.join("runtime");
        let image = runtime.join("assets/changelogs/setup.png");
        fs::create_dir_all(image.parent().unwrap()).unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nsmall-png-fixture";
        fs::write(&image, bytes).unwrap();

        let data_url = release_note_image(&runtime, "assets/changelogs/setup.png").unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));
        assert!(data_url.ends_with(&BASE64.encode(bytes)));
        assert!(release_note_image(&runtime, "assets/changelogs/../setup.png").is_err());
        assert!(release_note_image(&runtime, "assets/changelogs/setup.svg").is_err());

        fs::write(runtime.join("assets/changelogs/fake.png"), b"not a png").unwrap();
        assert!(release_note_image(&runtime, "assets/changelogs/fake.png").unwrap_err().contains("bytes do not match"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn updater_defaults_keep_auto_updates_off_and_persist_install_path() {
        let root = fixture_root("settings");
        let path = root.join("updater.json");
        let defaults = load_preferences(&path).unwrap();
        assert!(!defaults.automatic_updates_enabled);
        assert!(defaults.automatic_checks_enabled);
        let mut changed = defaults;
        changed.automatic_updates_enabled = true;
        changed.install_directory = Some("D:\\Anytype data".into());
        save_preferences(&path, &changed).unwrap();
        assert_eq!(
            load_preferences(&path)
                .unwrap()
                .install_directory
                .as_deref(),
            Some("D:\\Anytype data")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn simulated_update_changes_only_returned_display_state() {
        let root = fixture_root("simulation");
        let app_data = root.join("APPDATA/anytype");
        let (install, original_data, original_credential, original_banner) = install_fixture(&root);
        let preferences = UpdaterPreferences {
            install_directory: Some(install.to_string_lossy().into_owned()),
            ..UpdaterPreferences::default()
        };
        let preferences_path = preferences_path(&app_data);
        save_preferences(&preferences_path, &preferences).unwrap();
        let original_preferences = fs::read(&preferences_path).unwrap();

        let state = simulate_update(&app_data, &install, &root).unwrap();
        assert_eq!(state.status, "simulated");
        assert!(state.update_available);
        assert_eq!(state.latest_version.as_deref(), Some("Simulation"));
        assert_eq!(fs::read(&preferences_path).unwrap(), original_preferences);
        assert_eq!(
            fs::read(install.join("blob/data.json")).unwrap(),
            original_data
        );
        assert_eq!(
            fs::read(install.join("blob/credentials/anytype-api-key.dpapi")).unwrap(),
            original_credential
        );
        assert_eq!(
            fs::read(install.join("custom.css")).unwrap(),
            b"old-generated-css"
        );
        assert_eq!(
            fs::read(install.join("blob/assets/spacebanner/banner.png")).unwrap(),
            original_banner
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_preference_reads_survive_atomic_replacement() {
        let root = fixture_root("concurrent-preferences");
        let path = root.join("updater.json");
        let preferences = UpdaterPreferences {
            install_directory: Some("D:\\Anytype data".into()),
            ..UpdaterPreferences::default()
        };
        save_preferences(&path, &preferences).unwrap();

        let writer_path = path.clone();
        let writer_preferences = preferences.clone();
        let writer = std::thread::spawn(move || {
            for _ in 0..50 {
                save_preferences(&writer_path, &writer_preferences).unwrap();
            }
        });
        for _ in 0..50 {
            assert_eq!(
                load_preferences(&path).unwrap().install_directory.as_deref(),
                Some("D:\\Anytype data")
            );
        }
        writer.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn incomplete_settings_store_does_not_block_preference_loading() {
        let root = fixture_root("incomplete-settings-preferences");
        fs::write(root.join(".blobui-install.json"), br#"{"installDirectory":"D:\Anytype"}"#).unwrap();
        fs::create_dir_all(root.join("cache")).unwrap();
        fs::create_dir_all(root.join("Settings/themes/built-in-themes")).unwrap();
        let path = root.join("cache/updater.json");

        let preferences = load_preferences(&path).unwrap();

        assert!(preferences.install_directory.is_none());
        fs::remove_dir_all(root).unwrap();
    }

}

