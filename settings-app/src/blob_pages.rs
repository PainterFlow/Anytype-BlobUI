use crate::blob_bookmarks as bookmark_sync;
use serde_json::{json, Map, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const HOST_NAME: &str = "com.blobui.blobpages";
pub const HOST_EXECUTABLE: &str = "bin/blob-pages-host.exe";
const MAX_MESSAGE_BYTES: usize = 4 * 1024 * 1024;
const FORMAT_VERSION: u64 = 5;
const SYNCED_FORMAT_VERSION: u64 = 1;

fn blob_pages_directory(settings_root: &Path) -> PathBuf {
    settings_root.join("Settings").join("blob-pages")
}

fn read_optional_json(path: &Path) -> Result<Value, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes))
            .map_err(|_| format!("Blob-Pages settings file is invalid JSON: {}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(error) => Err(format!("Could not read {}: {error}", path.display())),
    }
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not prepare {}: {error}", parent.display()))?;
    }
    crate::reject_reparse_component(path)?;
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|_| "Could not encode Blob-Pages settings.".to_string())?;
    bytes.push(b'\n');
    crate::storage::write_atomic(path, &bytes)
}

pub fn read_settings(settings_root: &Path) -> Result<Value, String> {
    let path = blob_pages_directory(settings_root).join("settings.json");
    let value = read_optional_json(&path)?;
    if value.is_null() || value.as_object().is_none() {
        return Err("Blob-Pages settings must contain a JSON object.".into());
    }
    let mut object = value.as_object().cloned().unwrap_or_default();
    let existed = path.is_file();
    let legacy_version = object
        .get("formatVersion")
        .and_then(Value::as_u64)
        .unwrap_or(1);
    object.insert("formatVersion".into(), json!(FORMAT_VERSION));
    object.entry("enabled").or_insert(json!(false));

    let preferences = normalize_preferences(object.get("preferences"))?;
    object.insert("preferences".into(), Value::Object(preferences));
    let bookmarks = normalize_bookmark_settings(object.get("bookmarks"))?;
    object.insert("bookmarks".into(), Value::Object(bookmarks));

    if existed && legacy_version < FORMAT_VERSION {
        write_json(&path, &Value::Object(object.clone()))?;
    }
    Ok(Value::Object(object))
}

pub fn configure_at(settings_root: &Path, enabled: bool) -> Result<Value, String> {
    let mut settings = read_settings(settings_root)?;
    settings["enabled"] = json!(enabled);
    settings["formatVersion"] = json!(FORMAT_VERSION);
    write_json(&blob_pages_directory(settings_root).join("settings.json"), &settings)?;
    if enabled {
        let _ = ensure_registered(settings_root);
    }
    Ok(settings)
}

fn valid_theme_mode(value: &Value) -> Option<Value> {
    match value.as_str() {
        Some("dark") => Some(json!("dark")),
        Some("light") => Some(json!("light")),
        _ => None,
    }
}

fn valid_font(value: &Value) -> Result<Option<String>, String> {
    if value.is_null() { return Ok(None); }
    let font = value.as_str().ok_or("The Blob-Pages font preference must be a string or null.")?.trim();
    if font.is_empty() { return Ok(None); }
    if font.len() > 120 || font.chars().any(|c| c.is_control() || matches!(c, '{' | '}' | '<' | '>' | ';')) {
        return Err("The Blob-Pages font preference is invalid.".into());
    }
    Ok(Some(font.to_string()))
}

fn valid_accent(value: &Value) -> Result<Option<String>, String> {
    if value.is_null() { return Ok(None); }
    let accent = value.as_str().ok_or("The Blob-Pages accent color preference must be a string or null.")?.trim();
    if accent.is_empty() { return Ok(None); }
    crate::css::normalize_accent(accent).map(Some)
}

fn valid_hide_anytype_watermark(value: &Value) -> Result<bool, String> {
    if value.is_null() { return Ok(true); }
    value.as_bool().ok_or("The Blob-Pages watermark preference must be a boolean or null.".into())
}

fn normalize_preferences(value: Option<&Value>) -> Result<Map<String, Value>, String> {
    let source = value.and_then(Value::as_object).cloned().unwrap_or_default();
    let mut preferences = Map::new();
    let theme_mode = valid_theme_mode(source.get("themeMode").unwrap_or(&Value::Null)).unwrap_or(Value::Null);
    let font = valid_font(source.get("fontFamily").unwrap_or(&Value::Null))?;
    let accent = valid_accent(source.get("accentColor").unwrap_or(&Value::Null))?;
    let hide_watermark = valid_hide_anytype_watermark(source.get("hideAnytypeWatermark").unwrap_or(&Value::Null))?;
    preferences.insert("themeMode".into(), theme_mode);
    preferences.insert("fontFamily".into(), font.map(Value::String).unwrap_or(Value::Null));
    preferences.insert("accentColor".into(), accent.map(Value::String).unwrap_or(Value::Null));
    preferences.insert("hideAnytypeWatermark".into(), json!(hide_watermark));
    Ok(preferences)
}

fn normalize_bookmark_settings(value: Option<&Value>) -> Result<Map<String, Value>, String> {
    let source = value.and_then(Value::as_object).cloned().unwrap_or_default();
    let enabled = source.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let direction = source.get("direction").and_then(Value::as_str).unwrap_or(bookmark_sync::DIRECTION_ANYTYPE_TO_BROWSER);
    if !bookmark_sync::valid_direction(direction) {
        return Err("The Blob-Pages bookmark sync direction is invalid.".into());
    }
    let space_id = source.get("spaceId").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()).map(str::to_string);
    let mut bookmarks = Map::new();
    bookmarks.insert("enabled".into(), json!(enabled));
    bookmarks.insert("direction".into(), json!(direction));
    bookmarks.insert("spaceId".into(), space_id.map(Value::String).unwrap_or(Value::Null));
    Ok(bookmarks)
}

pub fn configure_bookmarks_at(settings_root: &Path, patch: &Value) -> Result<Value, String> {
    let patch_object = patch.as_object().ok_or("Blob-Pages bookmark settings must be a JSON object.")?;
    let mut settings = read_settings(settings_root)?;
    let mut bookmarks = settings["bookmarks"].as_object().cloned().unwrap_or_default();
    if let Some(value) = patch_object.get("enabled") {
        bookmarks.insert("enabled".into(), json!(value.as_bool().ok_or("The bookmark sync enabled setting must be boolean.")?));
    }
    if let Some(value) = patch_object.get("direction") {
        let direction = value.as_str().ok_or("The bookmark sync direction must be a string.")?;
        if !bookmark_sync::valid_direction(direction) { return Err("The bookmark sync direction is invalid.".into()); }
        bookmarks.insert("direction".into(), json!(direction));
    }
    if let Some(value) = patch_object.get("spaceId") {
        if value.is_null() {
            bookmarks.insert("spaceId".into(), Value::Null);
        } else {
            let space = value.as_str().ok_or("The bookmark sync space must be a string or null.")?.trim();
            if space.is_empty() || space.len() > 512 || space.chars().any(char::is_control) { return Err("The bookmark sync space is invalid.".into()); }
            bookmarks.insert("spaceId".into(), json!(space));
        }
    }
    settings["bookmarks"] = Value::Object(bookmarks);
    settings["formatVersion"] = json!(FORMAT_VERSION);
    settings["revision"] = json!(revision());
    write_json(&blob_pages_directory(settings_root).join("settings.json"), &settings)?;
    Ok(settings)
}

fn revision() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
    format!("{nanos:x}-{}", std::process::id())
}

pub fn save_preferences_at(settings_root: &Path, patch: &Value) -> Result<Value, String> {
    let patch_object = patch.as_object().ok_or("Blob-Pages preferences must be a JSON object.")?;
    let mut settings = read_settings(settings_root)?;
    let mut preferences = settings["preferences"].as_object().cloned().unwrap_or_default();
    if let Some(value) = patch_object.get("themeMode") {
        preferences.insert("themeMode".into(), valid_theme_mode(value).unwrap_or(Value::Null));
    }
    if let Some(value) = patch_object.get("fontFamily") {
        let font = valid_font(value)?;
        preferences.insert("fontFamily".into(), font.map(Value::String).unwrap_or(Value::Null));
    }
    if let Some(value) = patch_object.get("accentColor") {
        let accent = valid_accent(value)?;
        preferences.insert("accentColor".into(), accent.map(Value::String).unwrap_or(Value::Null));
    }
    if let Some(value) = patch_object.get("hideAnytypeWatermark") {
        preferences.insert("hideAnytypeWatermark".into(), json!(valid_hide_anytype_watermark(value)?));
    }
    settings["preferences"] = Value::Object(preferences);
    settings["revision"] = json!(revision());
    write_json(&blob_pages_directory(settings_root).join("settings.json"), &settings)?;
    Ok(settings)
}

fn client_state(settings_root: &Path, request: &Value) {
    let browser = request.get("browser").and_then(Value::as_str).unwrap_or("unknown");
    let version = request.get("extensionVersion").and_then(Value::as_str).unwrap_or("unknown");
    if browser.len() > 32 || version.len() > 32 { return; }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
    let bookmark_permission = request.get("browserPermission").and_then(Value::as_bool);
    let mut value = json!({"formatVersion":1,"browser":browser,"extensionVersion":version,"lastSeenAt":now,"bookmarkPermission":bookmark_permission});
    if let Some(profile) = bookmark_sync::profile_id(request) {
        value["bookmarkProfileId"] = json!(profile);
    } else if let Ok(previous) = read_optional_json(&blob_pages_directory(settings_root).join("client-state.json")) {
        value["bookmarkProfileId"] = previous.get("bookmarkProfileId").cloned().unwrap_or(Value::Null);
    }
    let _ = write_json(&blob_pages_directory(settings_root).join("client-state.json"), &value);
}

fn capture_synced_settings(settings_root: &Path, install: &Path, request: &Value) -> Result<Map<String, Value>, String> {
    let settings_directory = settings_root.join("Settings");
    let data = crate::load_settings_data(install)?;
    let empty_settings = Map::new();
    let app_settings = data
        .get("settings")
        .and_then(Value::as_object)
        .unwrap_or(&empty_settings);
    let include_selections = crate::themes::effective_include_selections(&settings_directory, &data)?;
    let accent = crate::themes::effective_accent(&settings_directory, &data)?;
    let custom_themes = app_settings
        .get("enableCustomThemes")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let theme_scope = if custom_themes {
        match crate::themes::preview_mode(&data)?.as_str() {
            "light" => "light",
            "dark" => "dark",
            _ => "both",
        }
    } else {
        "both"
    };
    let theme_css = if custom_themes {
        crate::themes::render_generated_css_without_accent(&settings_directory, &data)?
    } else {
        crate::themes::render_publication_default_css("", include_selections, false)?
    };
    let fallback_css = crate::themes::render_publication_default_css("", include_selections, false)?;

    let app_theme = crate::read_anytype_theme(&install.join("devconfig.json"));
    let system_dark = request.get("prefersDark") != Some(&Value::Bool(false));
    let system_mode = match app_theme.as_str() {
        "dark" => "dark",
        "light" => "light",
        _ => if system_dark { "dark" } else { "light" },
    };
    let theme_mode = if theme_scope == "both" { system_mode } else { theme_scope };
    let font = app_settings
        .get("fontFamily")
        .and_then(Value::as_str)
        .filter(|font| !font.trim().is_empty())
        .unwrap_or(crate::DEFAULT_FONT)
        .to_string();
    let code_font = app_settings
        .get("codeFontFamily")
        .and_then(Value::as_str)
        .filter(|font| !font.trim().is_empty())
        .unwrap_or(crate::DEFAULT_CODE_FONT)
        .to_string();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);

    let mut synced = Map::new();
    synced.insert("formatVersion".into(), json!(SYNCED_FORMAT_VERSION));
    synced.insert("syncedAt".into(), json!(now));
    synced.insert("themeMode".into(), json!(theme_mode));
    synced.insert("themeScope".into(), json!(theme_scope));
    synced.insert("fontFamily".into(), json!(font));
    synced.insert("codeFontFamily".into(), json!(code_font));
    synced.insert("accentColor".into(), json!(accent));
    synced.insert("includeSelections".into(), json!(include_selections));
    synced.insert("themeCss".into(), json!(theme_css));
    synced.insert("fallbackThemeCss".into(), json!(fallback_css));
    Ok(synced)
}

fn write_settings_at(settings_root: &Path, settings: &Value) -> Result<(), String> {
    write_json(&blob_pages_directory(settings_root).join("settings.json"), settings)
}

pub(crate) fn write_settings_public(settings_root: &Path, settings: &Value) -> Result<(), String> {
    write_settings_at(settings_root, settings)
}

pub fn sync_settings_at(settings_root: &Path, install: &Path, request: &Value) -> Result<Value, String> {
    let mut settings = read_settings(settings_root)?;
    let synced = capture_synced_settings(settings_root, install, request)?;
    if let Some(object) = settings.as_object_mut() {
        let hide_anytype_watermark = object
            .get("preferences")
            .and_then(Value::as_object)
            .and_then(|preferences| preferences.get("hideAnytypeWatermark"))
            .and_then(Value::as_bool)
            .unwrap_or(true);
        object.insert("synced".into(), Value::Object(synced));
        object.insert("preferences".into(), json!({
            "themeMode": null,
            "fontFamily": null,
            "accentColor": null,
            "hideAnytypeWatermark": hide_anytype_watermark,
        }));
        object.remove("syncSettings");
        object.insert("revision".into(), json!(revision()));
    }
    write_settings_at(settings_root, &settings)?;
    Ok(settings)
}

fn text_setting<'a>(object: Option<&'a Map<String, Value>>, key: &str) -> Option<&'a str> {
    object
        .and_then(|object| object.get(key))
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
}

fn response(settings_root: &Path, _install: &Path, request: &Value) -> Result<Value, String> {
    client_state(settings_root, request);
    let settings = read_settings(settings_root)?;
    if settings["enabled"] != true {
        return Ok(json!({"ok":true,"enabled":false}));
    }

    let preferences = settings.get("preferences").cloned().unwrap_or_else(|| json!({}));
    let preferences_object = preferences.as_object();
    let synced = settings.get("synced").and_then(Value::as_object);
    let synced_theme_mode = text_setting(synced, "themeMode")
        .filter(|mode| matches!(*mode, "light" | "dark"));
    let synced_font = text_setting(synced, "fontFamily");
    let synced_code_font = text_setting(synced, "codeFontFamily");
    let synced_accent = text_setting(synced, "accentColor")
        .and_then(|accent| crate::css::normalize_accent(accent).ok());
    let manual_mode = text_setting(preferences_object, "themeMode")
        .filter(|mode| matches!(*mode, "light" | "dark"));
    let manual_font = text_setting(preferences_object, "fontFamily");
    let manual_accent = text_setting(preferences_object, "accentColor")
        .and_then(|accent| crate::css::normalize_accent(accent).ok());
    let hide_anytype_watermark = preferences_object
        .and_then(|preferences| preferences.get("hideAnytypeWatermark"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let theme_mode = manual_mode.or(synced_theme_mode).unwrap_or("dark");
    let font = manual_font.or(synced_font);
    let accent = manual_accent.or_else(|| synced_accent.clone());
    let include_selections = synced
        .and_then(|synced| synced.get("includeSelections"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let theme_scope = text_setting(synced, "themeScope")
        .filter(|scope| matches!(*scope, "light" | "dark"))
        .unwrap_or("both");
    let fallback_css = text_setting(synced, "fallbackThemeCss")
        .map(str::to_string)
        .map(Ok)
        .unwrap_or_else(|| crate::themes::render_publication_default_css("", include_selections, false))?;
    let theme_css = text_setting(synced, "themeCss")
        .map(str::to_string)
        .unwrap_or_else(|| fallback_css.clone());
    let has_synced = synced.is_some();
    let synced_values = if has_synced {
        json!({
            "themeMode": synced_theme_mode,
            "fontFamily": synced_font,
            "codeFontFamily": synced_code_font,
            "accentColor": synced_accent,
        })
    } else {
        Value::Null
    };

    Ok(json!({
        "ok": true,
        "enabled": true,
        "hasSynced": has_synced,
        "syncedAt": synced.and_then(|synced| synced.get("syncedAt")).cloned().unwrap_or(Value::Null),
        "settingsRevision": settings.get("revision").cloned().unwrap_or(Value::Null),
        "preferences": preferences,
        "syncedValues": synced_values,
        "themeScope": theme_scope,
        "includeSelections": include_selections,
        "effective": {
            "themeMode": theme_mode,
            "fontFamily": font,
            "codeFontFamily": synced_code_font,
            "accentColor": accent,
            "hideAnytypeWatermark": hide_anytype_watermark,
        },
        "themeCss": theme_css,
        "fallbackThemeCss": fallback_css,
        "hostVersion": env!("BLOBUI_BUILD_VERSION"),
    }))
}

fn context() -> Result<(PathBuf, PathBuf), String> {
    let install = crate::resolve_install_directory(&crate::app_data_directory())?;
    let root = crate::settings_root_for_install(&install)?;
    Ok((root, install))
}

const PERMISSION_WARNINGS_FILE: &str = "permission-warnings.json";

fn permission_warnings_at(root: &Path) -> Result<Vec<Value>, String> {
    let previous = read_optional_json(&blob_pages_directory(root).join(PERMISSION_WARNINGS_FILE))?;
    Ok(previous.as_array().cloned().unwrap_or_default())
}

fn record_permission_warnings_at(root: &Path, request: &Value) -> Result<Value, String> {
    let settings = read_settings(root)?;
    if settings["enabled"] != true { return Ok(json!({"ok":true,"enabled":false})); }
    let settings_missing = request["settingsSharingMissing"] == true;
    let bookmarks_missing = request["bookmarkSharingMissing"] == true
        && settings.pointer("/bookmarks/enabled") == Some(&Value::Bool(true));
    if !settings_missing && !bookmarks_missing { return Ok(json!({"ok":true,"enabled":true})); }

    let at = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
    let batch = revision();
    let mut entries = permission_warnings_at(root)?;
    for (missing, key, message) in [
        (settings_missing, "settings", "Blob-Pages settings sharing is off in Firefox or Zen. Changes stay in the browser until sharing is enabled."),
        (bookmarks_missing, "bookmarks", "Blob-Pages bookmark sync is enabled, but bookmark sharing is off in Firefox or Zen."),
    ] {
        if missing {
            entries.push(json!({"id":format!("blob-pages-permission-{batch}-{key}"),"at":at,"atMicros":chrono::Utc::now().timestamp_micros(),"level":"warning","message":message}));
        }
    }
    if entries.len() > 40 { entries.drain(..entries.len() - 40); }
    write_json(&blob_pages_directory(root).join(PERMISSION_WARNINGS_FILE), &json!(entries))?;
    Ok(json!({"ok":true,"enabled":true}))
}

fn handle(request: &Value) -> Value {
    let result = (|| {
        let command = request.get("command").and_then(Value::as_str).ok_or("The Blob-Pages host command is missing.")?;
        let (root, install) = context()?;
        match command {
            "ping" => {
                client_state(&root, request);
                Ok(json!({"ok":true,"hostVersion":env!("BLOBUI_BUILD_VERSION")}))
            }
            "get_settings" => response(&root, &install, request),
            "permission_warnings" => record_permission_warnings_at(&root, request),
            "save_preferences" => {
                save_preferences_at(&root, request.get("preferences").unwrap_or(&Value::Null))?;
                response(&root, &install, request)
            }
            "sync_settings" => {
                sync_settings_at(&root, &install, request)?;
                response(&root, &install, request)
            }
            "save_overrides" => {
                save_preferences_at(&root, request.get("overrides").unwrap_or(&Value::Null))?;
                response(&root, &install, request)
            }
            "bookmark_sync_status" => {
                let settings = read_settings(&root)?;
                let enabled = settings["enabled"] == true
                    && settings.pointer("/bookmarks/enabled") == Some(&Value::Bool(true));
                Ok(json!({"ok":true,"bookmarkSyncEnabled":enabled}))
            }
            "sync_bookmarks" => {
                client_state(&root, request);
                crate::blob_bookmarks_host::sync_bookmarks_at(&root, &install, request)
            }
            "complete_bookmark_sync" => {
                client_state(&root, request);
                crate::blob_bookmarks_host::complete_bookmarks_at(&root, request)
            }
            _ => Err("Unsupported Blob-Pages host command.".into()),
        }
    })();
    result.unwrap_or_else(|error| json!({"ok":false,"error":error}))
}

pub fn run_host_stdio() {
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    loop {
        let mut length = [0u8; 4];
        if input.read_exact(&mut length).is_err() { return; }
        let length = u32::from_le_bytes(length) as usize;
        if length == 0 || length > MAX_MESSAGE_BYTES { return; }
        let mut bytes = vec![0u8; length];
        if input.read_exact(&mut bytes).is_err() { return; }
        let reply = match serde_json::from_slice::<Value>(&bytes) {
            Ok(request) => handle(&request),
            Err(_) => json!({"ok":false,"error":"The Blob-Pages host request is invalid JSON."}),
        };
        let reply = serde_json::to_vec(&reply).unwrap_or_else(|_| b"{\"ok\":false}".to_vec());
        if output.write_all(&(reply.len() as u32).to_le_bytes()).is_err()
            || output.write_all(&reply).is_err() || output.flush().is_err() { return; }
    }
}

pub fn host_manifest_files(app: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    let metadata = read_optional_json(&app.join("blob-pages/install-metadata.json"))?;
    let chromium = metadata.get("chromiumExtensionId").and_then(Value::as_str).unwrap_or("gdbhncfmeflehaoicappobifpdpffofk");
    let firefox = metadata.get("firefoxExtensionId").and_then(Value::as_str).unwrap_or("blob-pages@blobui");
    let host = app.join(HOST_EXECUTABLE).to_string_lossy().into_owned();
    let chromium_json = serde_json::to_vec_pretty(&json!({
        "name": HOST_NAME,
        "description": "Blob-Pages settings host",
        "path": host.clone(),
        "type": "stdio",
        "allowed_origins": [format!("chrome-extension://{chromium}/")],
    })).map_err(|_| "Could not encode the Chromium Blob-Pages host manifest.".to_string())?;
    let firefox_json = serde_json::to_vec_pretty(&json!({
        "name": HOST_NAME,
        "description": "Blob-Pages settings host",
        "path": host,
        "type": "stdio",
        "allowed_extensions": [firefox],
    })).map_err(|_| "Could not encode the Firefox Blob-Pages host manifest.".to_string())?;
    Ok(vec![
        ("blob-pages/native/chromium-host.json".into(), chromium_json),
        ("blob-pages/native/firefox-host.json".into(), firefox_json),
    ])
}

pub fn ensure_registered(app: &Path) -> Result<(), String> {
    for (relative, contents) in host_manifest_files(app)? {
        let path = app.join(relative);
        if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
        crate::storage::write_atomic(&path, &contents)?;
    }
    #[cfg(windows)]
    register_windows(app)?;
    Ok(())
}

#[cfg(windows)]
fn register_windows(app: &Path) -> Result<(), String> {
    use windows_sys::Win32::System::Registry::*;
    fn wide(value: &str) -> Vec<u16> { value.encode_utf16().chain(Some(0)).collect() }
    for (key_path, manifest) in [
        (r"Software\Google\Chrome\NativeMessagingHosts\com.blobui.blobpages", "blob-pages/native/chromium-host.json"),
        (r"Software\Chromium\NativeMessagingHosts\com.blobui.blobpages", "blob-pages/native/chromium-host.json"),
        (r"Software\Microsoft\Edge\NativeMessagingHosts\com.blobui.blobpages", "blob-pages/native/chromium-host.json"),
        (r"Software\Mozilla\NativeMessagingHosts\com.blobui.blobpages", "blob-pages/native/firefox-host.json"),
    ] {
        let mut key = std::ptr::null_mut();
        let path = wide(key_path);
        let status = unsafe { RegCreateKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, std::ptr::null(), 0, KEY_SET_VALUE, std::ptr::null(), &mut key, std::ptr::null_mut()) };
        if status != 0 { return Err(format!("Windows could not register the Blob-Pages native host: {status}")); }
        let value = wide(&app.join(manifest).to_string_lossy());
        let bytes = unsafe { std::slice::from_raw_parts(value.as_ptr() as *const u8, value.len() * 2) };
        let status = unsafe { RegSetValueExW(key, std::ptr::null(), 0, REG_SZ, bytes.as_ptr(), bytes.len() as u32) };
        unsafe { RegCloseKey(key) };
        if status != 0 { return Err(format!("Windows could not save the Blob-Pages native host registration: {status}")); }
    }
    Ok(())
}

fn runtime_metadata() -> Value {
    let Ok(exe) = std::env::current_exe() else { return Value::Null };
    let mut candidates = Vec::new();
    if let Some(parent) = exe.parent() {
        candidates.push(parent.join("blob-pages/install-metadata.json"));
        if let Some(root) = parent.parent().and_then(Path::parent) {
            candidates.push(root.join("blob-pages/install-metadata.json"));
        }
    }
    for path in candidates {
        if path.is_file() { return read_optional_json(&path).unwrap_or(Value::Null); }
    }
    Value::Null
}

// The extension reports its status through the browser alarm every five minutes
// while a browser has it installed. Native messaging is browser-initiated, so a
// freshly checked timestamp is the only liveness signal: treat clients that
// have not been seen for three heartbeat periods as disconnected instead of
// staying "connected" forever after the extension is removed everywhere.
pub const CONNECTION_TIMEOUT_SECONDS: u64 = 15 * 60;

fn connection_status(installed: bool, enabled: bool, client: &Value, now: u64) -> &'static str {
    let connected = client.get("lastSeenAt").and_then(Value::as_u64)
        .is_some_and(|seen| now.saturating_sub(seen) <= CONNECTION_TIMEOUT_SECONDS);
    if !installed { "notInstalled" } else if !enabled { "disabled" } else if connected { "connected" } else { "disconnected" }
}

fn browser_version_status<'a>(status: &str, client: &'a Value, bundled: Option<&'a str>) -> (Option<&'a str>, Option<&'a str>) {
    let Some(reported) = client["extensionVersion"].as_str().filter(|_| status == "connected") else { return (None, None); };
    let Ok(current) = semver::Version::parse(reported) else { return (None, None); };
    let newer = bundled.filter(|value| semver::Version::parse(value).is_ok_and(|candidate| candidate > current));
    (Some(reported), newer)
}

fn integration_status_at(app: &Path, status_only: bool) -> Result<Value, String> {
    let settings = read_settings(app)?;
    let enabled = settings["enabled"] == true;
    if enabled && !status_only { let _ = ensure_registered(app); }
    let installed = app.join("blob-pages/extension/chromium/manifest.json").is_file()
        && app.join("blob-pages/extension/firefox/manifest.json").is_file()
        && app.join(HOST_EXECUTABLE).is_file();
    let client = read_optional_json(&app.join("Settings/blob-pages/client-state.json"))?;
    let metadata = read_optional_json(&app.join("blob-pages/install-metadata.json"))?;
    let runtime_metadata = runtime_metadata();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
    let status = connection_status(installed, enabled, &client, now);
    let bundled = metadata.get("version").and_then(Value::as_str)
        .or_else(|| runtime_metadata.get("version").and_then(Value::as_str));
    let (version, latest_version) = browser_version_status(status, &client, bundled);
    let bookmark_sync_enabled = !status_only && enabled && settings.pointer("/bookmarks/enabled").and_then(Value::as_bool) == Some(true);
    let mut errors: Vec<Value> = if bookmark_sync_enabled {
        let space = settings.pointer("/bookmarks/spaceId").and_then(Value::as_str).unwrap_or("");
        let sync_state = bookmark_sync::profile_id(&client)
            .map(|profile| bookmark_sync::load_state(app, profile, space)).unwrap_or_default();
        sync_state.warnings.iter().map(|warning| json!({
            "error": warning.get("message").cloned().unwrap_or(Value::Null),
            "level": "warning",
            "at": warning.get("at").cloned().unwrap_or(Value::Null),
        })).collect()
    } else {
        Vec::new()
    };
    if bookmark_sync_enabled
        && client.get("bookmarkPermission") == Some(&Value::Bool(false))
        && !errors.iter().any(|error| error.get("error").and_then(Value::as_str).is_some_and(|message| message.contains("browser bookmark permission"))) {
        errors.push(json!({"error":"Bookmark syncing requires browser bookmark permission. Reload or reinstall the Blob-Pages extension and approve bookmark access if the browser asks.","level":"warning"}));
    }
    Ok(json!({
        "installed": installed,
        "enabled": enabled,
        "version": version,
        "latestVersion": latest_version,
        "updateAvailable": latest_version.is_some(),
        "connection": status,
        "everConnected": client.get("lastSeenAt").and_then(Value::as_u64).is_some(),
        "browser": client.get("browser").cloned().unwrap_or(Value::Null),
        "errors": errors,
    }))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|_| "The Blob-Pages task stopped unexpectedly.")?
}

#[tauri::command]
pub async fn blob_pages_status() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        read_settings(&crate::settings_root_for_install(&install)?)
    }).await
}

#[tauri::command]
pub async fn configure_blob_pages(enabled: bool, _sync_settings: Option<bool>) -> Result<Value, String> {
    blocking(move || {
        let _guard = crate::wait_save_guard("Wait for the current save before changing Blob-Pages.")?;
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        configure_at(&crate::settings_root_for_install(&install)?, enabled)
    }).await
}

#[tauri::command]
pub async fn configure_blob_pages_bookmarks(settings: Value) -> Result<Value, String> {
    blocking(move || {
        let _guard = crate::wait_save_guard("Wait for the current save before changing Blob-Pages bookmark syncing.")?;
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        configure_bookmarks_at(&crate::settings_root_for_install(&install)?, &settings)
    }).await
}

#[tauri::command]
pub async fn discover_blob_pages_bookmark_spaces() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        crate::blob_bookmarks_host::discover_spaces_at(&crate::settings_root_for_install(&install)?, &install)
    }).await
}

#[tauri::command]
pub async fn blob_pages_integration_status(status_only: Option<bool>) -> Result<Value, String> {
    blocking(move || {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        integration_status_at(&crate::settings_root_for_install(&install)?, status_only.unwrap_or(false))
    }).await
}

fn bookmark_log_at(app: &Path) -> Result<Value, String> {
    let settings = read_settings(app)?;
    if settings["enabled"] != true || settings.pointer("/bookmarks/enabled") != Some(&Value::Bool(true)) {
        return Ok(json!([]));
    }
    let Some(space) = settings.pointer("/bookmarks/spaceId").and_then(Value::as_str) else { return Ok(json!([])); };
    let client = read_optional_json(&app.join("Settings/blob-pages/client-state.json"))?;
    let Some(profile) = bookmark_sync::profile_id(&client) else { return Ok(json!([])); };
    let browser = match client["browser"].as_str() {
        Some("firefox") => "Firefox-family browser",
        Some("chromium") => "Chromium browser",
        Some("edge") => "Edge",
        Some("brave") => "Brave",
        Some("opera") => "Opera",
        _ => "browser",
    };
    let state = bookmark_sync::load_state(app, profile, space);
    Ok(json!(state.unlinked_log.iter().filter_map(|row| {
        if !crate::session_log::current_row(row) { return None; }
        let id = row["id"].as_str()?;
        let browser_count = row["browser"].as_u64()?;
        let anytype_count = row["anytype"].as_u64()?;
        Some(json!({
            "id": id, "at": row["at"],
            "message": format!("Bookmark sync: {browser_count} unlinked in {browser}, {anytype_count} in Anytype"),
        }))
    }).collect::<Vec<_>>()))
}

#[tauri::command]
pub async fn blob_pages_bookmark_log() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let root = crate::settings_root_for_install(&install)?;
        let mut rows = permission_warnings_at(&root)?;
        rows.retain(crate::session_log::current_row);
        if let Some(bookmark_rows) = bookmark_log_at(&root)?.as_array() {
            rows.extend(bookmark_rows.iter().cloned());
        }
        rows.sort_by_key(|row| row["at"].as_u64().unwrap_or(0));
        Ok(json!(rows))
    }).await
}

#[tauri::command]
pub async fn blob_pages_install_info() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let app = crate::settings_root_for_install(&install)?;
        Ok(json!({
            "chromiumPath": app.join("blob-pages/extension/chromium").to_string_lossy(),
            "firefoxPath": app.join("blob-pages/extension/firefox").to_string_lossy(),
            "firefoxManifestPath": app.join("blob-pages/extension/firefox/manifest.json").to_string_lossy(),
        }))
    }).await
}

#[tauri::command]
pub async fn reveal_blob_pages_extension(browser: String) -> Result<(), String> {
    blocking(move || {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        let app = crate::settings_root_for_install(&install)?;
        let path = match browser.as_str() {
            "chromium" => app.join("blob-pages/extension/chromium"),
            "firefox" => app.join("blob-pages/extension/firefox"),
            _ => return Err("Unknown Blob-Pages browser target.".into()),
        };
        if !path.is_dir() { return Err("The Blob-Pages extension files are not installed.".into()); }
        #[cfg(windows)]
        std::process::Command::new("explorer.exe").arg(&path).spawn().map_err(|e| e.to_string())?;
        #[cfg(not(windows))]
        return Err("Revealing the Blob-Pages extension folder is currently supported on Windows.".into());
        #[cfg(windows)]
        Ok(())
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> PathBuf {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join(".test-run").join(format!("blob-pages-{name}-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap(); root
    }

    fn write_install(root: &Path, data: Value, theme: &str) -> PathBuf {
        let install = root.join("install");
        fs::create_dir_all(install.join("blob")).unwrap();
        fs::write(install.join("devconfig.json"), serde_json::to_vec(&json!({"theme": theme})).unwrap()).unwrap();
        fs::write(install.join("blob/data.json"), serde_json::to_vec(&data).unwrap()).unwrap();
        install
    }

    fn write_settings_file(root: &Path, value: Value) {
        let path = blob_pages_directory(root).join("settings.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, serde_json::to_vec(&value).unwrap()).unwrap();
    }

    #[test]
    fn connection_status_treats_only_fresh_clients_as_connected() {
        let now = 1_000_000;
        let fresh = json!({"lastSeenAt": now - CONNECTION_TIMEOUT_SECONDS + 1});
        let boundary = json!({"lastSeenAt": now - CONNECTION_TIMEOUT_SECONDS});
        let stale = json!({"lastSeenAt": now - CONNECTION_TIMEOUT_SECONDS - 1});
        let ancient = json!({"lastSeenAt": 1});
        assert_eq!(connection_status(true, true, &fresh, now), "connected");
        assert_eq!(connection_status(true, true, &boundary, now), "connected");
        assert_eq!(connection_status(true, true, &stale, now), "disconnected");
        assert_eq!(connection_status(true, true, &ancient, now), "disconnected");
        assert_eq!(connection_status(true, true, &json!({}), now), "disconnected");
        assert_eq!(connection_status(true, true, &json!({"lastSeenAt":"not-a-number"}), now), "disconnected");
        assert_eq!(connection_status(true, true, &json!({"lastSeenAt": now + 60}), now), "connected", "clock skew must not disconnect a live client");
        assert_eq!(connection_status(false, true, &fresh, now), "notInstalled");
        assert_eq!(connection_status(true, false, &fresh, now), "disabled");
        assert_eq!(connection_status(false, false, &fresh, now), "notInstalled");
    }

    #[test]
    fn browser_version_never_falls_back_to_bundle_and_only_flags_newer_versions() {
        let client = json!({"extensionVersion":"1.1.6"});
        assert_eq!(browser_version_status("connected", &client, Some("1.1.7")), (Some("1.1.6"), Some("1.1.7")));
        assert_eq!(browser_version_status("connected", &client, Some("1.1.6")), (Some("1.1.6"), None));
        assert_eq!(browser_version_status("connected", &client, Some("1.1.5")), (Some("1.1.6"), None));
        assert_eq!(browser_version_status("disconnected", &client, Some("1.1.7")), (None, None));
        assert_eq!(browser_version_status("connected", &json!({"extensionVersion":"unknown"}), Some("1.1.7")), (None, None));
    }

    #[test]
    fn bookmark_log_exposes_only_active_profile_counts_and_no_bookmark_details() {
        let root = fixture("bookmark-log");
        write_settings_file(&root, json!({"enabled":true,
            "bookmarks":{"enabled":true,"direction":"both","spaceId":"space"}}));
        assert_eq!(bookmark_log_at(&root).unwrap(), json!([]));
        let current = "a".repeat(32);
        let other = "b".repeat(32);
        fs::write(blob_pages_directory(&root).join("client-state.json"),
            serde_json::to_vec(&json!({"bookmarkProfileId":current,"browser":"edge"})).unwrap()).unwrap();
        let mut state = bookmark_sync::SyncState::default();
        let start = crate::session_log::started_at();
        bookmark_sync::record_unlinked(&mut state, bookmark_sync::UnlinkedBookmarks {
            browser: ["browser-private-id".into()].into_iter().collect(),
            anytype: ["anytype-private-id".into()].into_iter().collect(),
        }, "sync-id");
        state.unlinked_log.push(json!({"id":"previous","atMicros":start - 1,"browser":2,"anytype":0}));
        bookmark_sync::save_state(&root, &current, "space", &state).unwrap();
        let mut other_state = bookmark_sync::SyncState::default();
        bookmark_sync::record_unlinked(&mut other_state, Default::default(), "other-sync-id");
        bookmark_sync::save_state(&root, &other, "space", &other_state).unwrap();
        let rows = bookmark_log_at(&root).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["id"], "sync-id");
        assert_eq!(rows[0]["message"], "Bookmark sync: 1 unlinked in Edge, 1 in Anytype");
        assert!(!rows.to_string().contains("private-id"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn permission_warnings_follow_the_integration_and_bookmark_toggles() {
        let root = fixture("permission-warnings");
        let denied = json!({"settingsSharingMissing":true,"bookmarkSharingMissing":true,"browser":"private"});
        write_settings_file(&root, json!({"enabled":false,"bookmarks":{"enabled":true}}));
        assert_eq!(record_permission_warnings_at(&root, &denied).unwrap()["enabled"], false);
        assert!(permission_warnings_at(&root).unwrap().is_empty());

        write_settings_file(&root, json!({"enabled":true,"bookmarks":{"enabled":false}}));
        record_permission_warnings_at(&root, &denied).unwrap();
        let rows = permission_warnings_at(&root).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["level"], "warning");
        assert!(rows[0]["message"].as_str().unwrap().contains("settings sharing"));

        write_settings_file(&root, json!({"enabled":true,"bookmarks":{"enabled":true}}));
        record_permission_warnings_at(&root, &json!({"bookmarkSharingMissing":true})).unwrap();
        let rows = permission_warnings_at(&root).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1]["level"], "warning");
        assert!(rows[1]["message"].as_str().unwrap().contains("bookmark sharing"));
        assert!(!json!(rows).to_string().contains("private"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn settings_default_to_manual_sync_and_preserve_unknown_fields() {
        let root = fixture("settings");
        let initial = read_settings(&root).unwrap();
        assert_eq!(initial["formatVersion"], FORMAT_VERSION);
        assert_eq!(initial["enabled"], false);
        assert!(initial.get("syncSettings").is_none());
        assert_eq!(initial["preferences"]["themeMode"], Value::Null);
        assert_eq!(initial["preferences"]["accentColor"], Value::Null);
        assert_eq!(initial["preferences"]["hideAnytypeWatermark"], true);
        write_settings_file(&root, json!({"formatVersion":2,"enabled":true,"syncSettings":false,"future":7}));
        configure_at(&root, false).unwrap();
        let saved = read_settings(&root).unwrap();
        assert_eq!(saved["enabled"], false);
        assert_eq!(saved["syncSettings"], false);
        assert_eq!(saved["future"], 7);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn preferences_validate_blobui_fonts_and_accent_values() {
        let root = fixture("preferences");
        save_preferences_at(&root, &json!({"themeMode":"light","fontFamily":"Inter","accentColor":"Blob Pink"})).unwrap();
        let saved = read_settings(&root).unwrap();
        assert_eq!(saved["preferences"]["themeMode"], "light");
        assert_eq!(saved["preferences"]["fontFamily"], "Inter");
        assert_eq!(saved["preferences"]["accentColor"], "#DE50DE");
        save_preferences_at(&root, &json!({"accentColor":"teal"})).unwrap();
        assert_eq!(read_settings(&root).unwrap()["preferences"]["accentColor"], "var(--color-teal)");
        save_preferences_at(&root, &json!({"accentColor":"#abc"})).unwrap();
        assert_eq!(read_settings(&root).unwrap()["preferences"]["accentColor"], "#ABC");
        save_preferences_at(&root, &json!({"hideAnytypeWatermark":false})).unwrap();
        assert_eq!(read_settings(&root).unwrap()["preferences"]["hideAnytypeWatermark"], false);
        save_preferences_at(&root, &json!({"hideAnytypeWatermark":true})).unwrap();
        assert_eq!(read_settings(&root).unwrap()["preferences"]["hideAnytypeWatermark"], true);
        save_preferences_at(&root, &json!({"hideAnytypeWatermark":null})).unwrap();
        assert_eq!(read_settings(&root).unwrap()["preferences"]["hideAnytypeWatermark"], true, "null resets the watermark preference to its default");
        assert!(save_preferences_at(&root, &json!({"hideAnytypeWatermark":"yes"})).is_err());
        assert!(save_preferences_at(&root, &json!({"accentColor":"white"})).is_err());
        assert!(save_preferences_at(&root, &json!({"fontFamily":"bad;font"})).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn bookmark_settings_validate_and_persist_without_replacing_blob_pages_settings() {
        let root = fixture("bookmark-settings");
        write_settings_file(&root, json!({"formatVersion":3,"enabled":true,"future":7}));
        let saved = configure_bookmarks_at(&root, &json!({
            "enabled": true,
            "direction": "both",
            "spaceId": " space-one ",
        })).unwrap();
        assert_eq!(saved["enabled"], true);
        assert_eq!(saved["future"], 7);
        assert_eq!(saved["bookmarks"]["enabled"], true);
        assert_eq!(saved["bookmarks"]["direction"], "both");
        assert_eq!(saved["bookmarks"]["spaceId"], "space-one");
        assert!(configure_bookmarks_at(&root, &json!({"enabled":true,"direction":"sideways"})).is_err());
        assert!(configure_bookmarks_at(&root, &json!({"enabled":"yes"})).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn manual_sync_snapshots_blobui_settings_and_preferences_override_it() {
        let root = fixture("manual-sync");
        write_settings_file(&root, json!({
            "formatVersion":3,
            "enabled":true,
            "preferences":{"themeMode":"dark","fontFamily":"Arial","accentColor":"#123456","hideAnytypeWatermark":false}
        }));
        let install = write_install(&root, json!({"settings":{
            "fontFamily":"Inter",
            "codeFontFamily":"Consolas",
            "accentColor":"#DE50DE",
            "includeSelections":true,
            "enableCustomThemes":false
        }}), "light");

        let synced = sync_settings_at(&root, &install, &json!({"prefersDark":true})).unwrap();
        assert_eq!(synced["preferences"]["themeMode"], Value::Null);
        assert_eq!(synced["preferences"]["hideAnytypeWatermark"], false, "appearance sync must not reset the browser watermark choice");
        assert_eq!(synced["synced"]["themeMode"], "light");
        assert_eq!(synced["synced"]["fontFamily"], "Inter");
        assert_eq!(synced["synced"]["accentColor"], "#DE50DE");
        assert!(synced.get("syncSettings").is_none());

        let value = response(&root, &install, &json!({"prefersDark":true})).unwrap();
        assert_eq!(value["hasSynced"], true);
        assert_eq!(value["effective"]["themeMode"], "light");
        assert_eq!(value["effective"]["fontFamily"], "Inter");
        assert_eq!(value["effective"]["codeFontFamily"], "Consolas");
        assert_eq!(value["effective"]["accentColor"], "#DE50DE");
        assert_eq!(value["effective"]["hideAnytypeWatermark"], false);
        assert!(!value["themeCss"].as_str().unwrap().contains("--color-blob-accent"));

        write_install(&root, json!({"settings":{
            "fontFamily":"Changed",
            "codeFontFamily":"Changed Code",
            "accentColor":"#00FF00",
            "includeSelections":true,
            "enableCustomThemes":false
        }}), "dark");
        let cached = response(&root, &install, &json!({"prefersDark":false})).unwrap();
        assert_eq!(cached["effective"]["themeMode"], "light", "BlobUI changes must wait for another explicit sync");
        assert_eq!(cached["effective"]["fontFamily"], "Inter");
        assert_eq!(cached["effective"]["accentColor"], "#DE50DE");

        save_preferences_at(&root, &json!({"themeMode":"dark","fontFamily":"Arial","accentColor":"teal"})).unwrap();
        let overridden = response(&root, &install, &json!({"prefersDark":true})).unwrap();
        assert_eq!(overridden["effective"]["themeMode"], "dark");
        assert_eq!(overridden["effective"]["fontFamily"], "Arial");
        assert_eq!(overridden["effective"]["accentColor"], "var(--color-teal)");
        assert_eq!(overridden["effective"]["hideAnytypeWatermark"], false, "visual edits preserve the watermark preference");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn light_custom_themes_select_the_synced_light_scope() {
        let root = fixture("light-custom-theme");
        write_settings_file(&root, json!({"formatVersion":3,"enabled":true}));
        let install = write_install(&root, json!({"settings":{
            "fontFamily":"Inter",
            "codeFontFamily":"Consolas",
            "accentColor":"#DE50DE",
            "includeSelections":true,
            "enableCustomThemes":true,
            "basedTheme":"light",
            "themePreset":"",
            "themeColor":"#FFFFFF"
        }}), "dark");
        sync_settings_at(&root, &install, &json!({"prefersDark":true})).unwrap();
        let value = response(&root, &install, &json!({"prefersDark":true})).unwrap();
        assert_eq!(value["themeScope"], "light");
        assert_eq!(value["effective"]["themeMode"], "light");
        assert!(value["themeCss"].as_str().unwrap().contains("--color-bg-primary: #FFFFFF"));
        assert!(value["fallbackThemeCss"].as_str().unwrap().contains("--color-bg-primary: #191918"));

        save_preferences_at(&root, &json!({"themeMode":"dark"})).unwrap();
        let overridden = response(&root, &install, &json!({"prefersDark":true})).unwrap();
        assert_eq!(overridden["effective"]["themeMode"], "dark");
        assert_eq!(overridden["themeScope"], "light");
        assert_ne!(overridden["themeCss"], overridden["fallbackThemeCss"]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn stale_web_overrides_are_not_migrated() {
        let root = fixture("no-migration");
        let directory = blob_pages_directory(&root);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("settings.json"), br#"{"formatVersion":1,"enabled":true}"#).unwrap();
        fs::write(directory.join("web-overrides.json"), br#"{"formatVersion":1,"overrides":{"themeMode":"light","fontFamily":"Inter"}}"#).unwrap();
        let migrated = read_settings(&root).unwrap();
        assert_eq!(migrated["formatVersion"], FORMAT_VERSION);
        assert_eq!(migrated["preferences"]["themeMode"], Value::Null);
        assert_eq!(migrated["preferences"]["fontFamily"], Value::Null);
        assert_eq!(migrated["preferences"]["accentColor"], Value::Null);
        assert_eq!(migrated["preferences"]["hideAnytypeWatermark"], true);
        let _ = fs::remove_dir_all(root);
    }
}
