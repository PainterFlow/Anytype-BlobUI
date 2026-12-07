use serde_json::{json, Map, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const HOST_NAME: &str = "com.blobui.blobpages";
pub const HOST_EXECUTABLE: &str = "bin/blob-pages-host.exe";
const MAX_MESSAGE_BYTES: usize = 256 * 1024;
const FORMAT_VERSION: u64 = 2;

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
    if !object.get("syncSettings").is_some_and(Value::is_boolean) {
        object.insert("syncSettings".into(), json!(true));
    }

    let mut preferences = normalize_preferences(object.get("preferences"))?;
    let mut migrated_legacy = false;
    if legacy_version < FORMAT_VERSION {
        if let Some(legacy) = legacy_preferences(settings_root)? {
            for key in ["themeMode", "fontFamily"] {
                if preferences.get(key).is_none_or(Value::is_null)
                    && !legacy.get(key).is_none_or(Value::is_null)
                {
                    preferences.insert(key.into(), legacy.get(key).cloned().unwrap_or(Value::Null));
                    migrated_legacy = true;
                }
            }
        }
    }
    object.insert("preferences".into(), Value::Object(preferences));

    let legacy_path = blob_pages_directory(settings_root).join("web-overrides.json");
    if (existed && legacy_version < FORMAT_VERSION) || (!existed && migrated_legacy && legacy_path.is_file()) {
        write_json(&path, &Value::Object(object.clone()))?;
    }
    Ok(Value::Object(object))
}

pub fn configure_at(settings_root: &Path, enabled: bool, sync_settings: Option<bool>) -> Result<Value, String> {
    let mut settings = read_settings(settings_root)?;
    settings["enabled"] = json!(enabled);
    if let Some(sync_settings) = sync_settings {
        settings["syncSettings"] = json!(sync_settings);
    }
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

fn normalize_preferences(value: Option<&Value>) -> Result<Map<String, Value>, String> {
    let source = value.and_then(Value::as_object).cloned().unwrap_or_default();
    let mut preferences = Map::new();
    let theme_mode = valid_theme_mode(source.get("themeMode").unwrap_or(&Value::Null)).unwrap_or(Value::Null);
    let font = valid_font(source.get("fontFamily").unwrap_or(&Value::Null))?;
    preferences.insert("themeMode".into(), theme_mode);
    preferences.insert("fontFamily".into(), font.map(Value::String).unwrap_or(Value::Null));
    Ok(preferences)
}

fn legacy_preferences(settings_root: &Path) -> Result<Option<Map<String, Value>>, String> {
    let path = blob_pages_directory(settings_root).join("web-overrides.json");
    if !path.is_file() { return Ok(None); }
    let value = read_optional_json(&path)?;
    let Some(document) = value.as_object() else { return Ok(None) };
    normalize_preferences(document.get("overrides")).map(Some)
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
    let value = json!({"formatVersion":1,"browser":browser,"extensionVersion":version,"lastSeenAt":now});
    let _ = write_json(&blob_pages_directory(settings_root).join("client-state.json"), &value);
}

fn response(settings_root: &Path, install: &Path, request: &Value) -> Result<Value, String> {
    client_state(settings_root, request);
    let settings = read_settings(settings_root)?;
    if settings["enabled"] != true {
        return Ok(json!({"ok":true,"enabled":false}));
    }

    let data = crate::load_settings_data(install)?;
    let empty_settings = Map::new();
    let app_settings = data
        .get("settings")
        .and_then(Value::as_object)
        .unwrap_or(&empty_settings);
    let preferences = settings.get("preferences").cloned().unwrap_or_else(|| json!({}));
    let sync_settings = settings
        .get("syncSettings")
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let app_theme = crate::read_anytype_theme(&install.join("devconfig.json"));
    let system_dark = request.get("prefersDark") != Some(&Value::Bool(false));
    let synced_mode = match app_theme.as_str() {
        "dark" => "dark",
        "light" => "light",
        _ => if system_dark { "dark" } else { "light" },
    };
    let manual_mode = preferences.get("themeMode").and_then(Value::as_str);
    let theme_mode = manual_mode
        .unwrap_or(if sync_settings { synced_mode } else { "dark" })
        .to_string();

    let raw_accent = app_settings
        .get("accentColor")
        .and_then(Value::as_str)
        .unwrap_or(crate::DEFAULT_ACCENT);
    let accent = if sync_settings {
        crate::css::normalize_accent(raw_accent)?
    } else {
        crate::DEFAULT_ACCENT.to_string()
    };
    let include_selections = app_settings
        .get("includeSelections")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let custom_themes = sync_settings
        && app_settings
            .get("enableCustomThemes")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    let css = if custom_themes {
        crate::themes::render_generated_css(&settings_root.join("Settings"), &data)?
    } else {
        crate::themes::render_publication_default_css(&accent, include_selections, sync_settings)?
    };

    let synced_font = app_settings
        .get("fontFamily")
        .and_then(Value::as_str)
        .filter(|font| !font.trim().is_empty())
        .unwrap_or(crate::DEFAULT_FONT)
        .to_string();
    let synced_code_font = app_settings
        .get("codeFontFamily")
        .and_then(Value::as_str)
        .filter(|font| !font.trim().is_empty())
        .unwrap_or(crate::DEFAULT_CODE_FONT)
        .to_string();
    let manual_font = preferences
        .get("fontFamily")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let font = if !manual_font.trim().is_empty() { manual_font } else if sync_settings { synced_font } else { String::new() };
    let code_font = if sync_settings { synced_code_font } else { String::new() };

    Ok(json!({
        "ok": true,
        "enabled": true,
        "syncSettings": sync_settings,
        "settingsRevision": settings.get("revision").cloned().unwrap_or(Value::Null),
        "preferences": preferences,
        "effective": {
            "themeMode": theme_mode,
            "fontFamily": if font.is_empty() { Value::Null } else { json!(font) },
            "codeFontFamily": if code_font.is_empty() { Value::Null } else { json!(code_font) },
        },
        "themeCss": css,
        "hostVersion": env!("BLOBUI_BUILD_VERSION"),
    }))
}

fn context() -> Result<(PathBuf, PathBuf), String> {
    let install = crate::resolve_install_directory(&crate::app_data_directory())?;
    let root = crate::settings_root_for_install(&install)?;
    Ok((root, install))
}

fn handle(request: &Value) -> Value {
    let result = (|| {
        let command = request.get("command").and_then(Value::as_str).ok_or("The Blob-Pages host command is missing.")?;
        let (root, install) = context()?;
        match command {
            "ping" => Ok(json!({"ok":true,"hostVersion":env!("BLOBUI_BUILD_VERSION")})),
            "get_settings" => response(&root, &install, request),
            "save_preferences" => {
                save_preferences_at(&root, request.get("preferences").unwrap_or(&Value::Null))?;
                response(&root, &install, request)
            }
            "save_overrides" => {
                save_preferences_at(&root, request.get("overrides").unwrap_or(&Value::Null))?;
                response(&root, &install, request)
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

pub fn integration_status_at(app: &Path) -> Result<Value, String> {
    let settings = read_settings(app)?;
    let enabled = settings["enabled"] == true;
    if enabled { let _ = ensure_registered(app); }
    let installed = app.join("blob-pages/extension/chromium/manifest.json").is_file()
        && app.join("blob-pages/extension/firefox/manifest.json").is_file()
        && app.join(HOST_EXECUTABLE).is_file();
    let client = read_optional_json(&app.join("Settings/blob-pages/client-state.json"))?;
    let metadata = read_optional_json(&app.join("blob-pages/install-metadata.json"))?;
    let connected = client.get("lastSeenAt").and_then(Value::as_u64).is_some();
    let status = if !installed { "notInstalled" } else if !enabled { "disabled" } else if connected { "connected" } else { "disconnected" };
    Ok(json!({
        "installed": installed,
        "enabled": enabled,
        "version": client.get("extensionVersion").and_then(Value::as_str).or_else(|| metadata.get("version").and_then(Value::as_str)),
        "latestVersion": null,
        "updateAvailable": false,
        "connection": status,
        "browser": client.get("browser").cloned().unwrap_or(Value::Null),
        "errors": [],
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
pub async fn configure_blob_pages(enabled: bool, sync_settings: Option<bool>) -> Result<Value, String> {
    blocking(move || {
        let _guard = crate::wait_save_guard("Wait for the current save before changing Blob-Pages.")?;
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        configure_at(&crate::settings_root_for_install(&install)?, enabled, sync_settings)
    }).await
}

#[tauri::command]
pub async fn blob_pages_integration_status() -> Result<Value, String> {
    blocking(|| {
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        integration_status_at(&crate::settings_root_for_install(&install)?)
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

    #[test]
    fn settings_default_sync_on_and_preserve_unknown_fields() {
        let root = fixture("settings");
        let initial = read_settings(&root).unwrap();
        assert_eq!(initial["enabled"], false);
        assert_eq!(initial["syncSettings"], true);
        assert_eq!(initial["preferences"]["themeMode"], Value::Null);
        let path = blob_pages_directory(&root).join("settings.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, br#"{"formatVersion":2,"enabled":true,"syncSettings":false,"future":7}"#).unwrap();
        configure_at(&root, false, None).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["enabled"], false);
        assert_eq!(saved["syncSettings"], false);
        assert_eq!(saved["future"], 7);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn preferences_are_validated_and_written_atomically() {
        let root = fixture("preferences");
        save_preferences_at(&root, &json!({"themeMode":"light","fontFamily":"Inter"})).unwrap();
        let saved = read_settings(&root).unwrap();
        assert_eq!(saved["preferences"]["themeMode"], "light");
        assert_eq!(saved["preferences"]["fontFamily"], "Inter");
        assert!(save_preferences_at(&root, &json!({"fontFamily":"bad;font"})).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn response_uses_global_preferences_when_sync_is_disabled() {
        let root = fixture("response-unsynced");
        let directory = blob_pages_directory(&root);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("settings.json"), br#"{"formatVersion":2,"enabled":true,"syncSettings":false,"preferences":{"themeMode":"light","fontFamily":"Arial"}}"#).unwrap();
        let install = root.join("install");
        fs::create_dir_all(install.join("blob")).unwrap();
        fs::write(install.join("devconfig.json"), br#"{"theme":"dark"}"#).unwrap();
        fs::write(install.join("blob/data.json"), br##"{"settings":{"fontFamily":"Inter","codeFontFamily":"Consolas","accentColor":"#DE50DE"}}"##).unwrap();
        let value = response(&root, &install, &json!({"prefersDark":true})).unwrap();
        assert_eq!(value["syncSettings"], false);
        assert_eq!(value["effective"]["themeMode"], "light");
        assert_eq!(value["effective"]["fontFamily"], "Arial");
        assert_eq!(value["effective"]["codeFontFamily"], Value::Null);
        let css = value["themeCss"].as_str().unwrap();
        assert!(css.contains("html:not(.themeDark)"));
        assert!(css.contains("html.themeDark"));
        assert!(!css.contains("--color-blob-accent"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn response_syncs_app_theme_fonts_and_accent_when_enabled() {
        let root = fixture("response-synced");
        let directory = blob_pages_directory(&root);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("settings.json"), br#"{"formatVersion":2,"enabled":true,"syncSettings":true,"preferences":{"themeMode":"dark","fontFamily":"Arial"}}"#).unwrap();
        let install = root.join("install");
        fs::create_dir_all(install.join("blob")).unwrap();
        fs::write(install.join("devconfig.json"), br#"{"theme":"light"}"#).unwrap();
        fs::write(install.join("blob/data.json"), br##"{"settings":{"fontFamily":"Inter","codeFontFamily":"Consolas","accentColor":"#DE50DE","includeSelections":true}}"##).unwrap();
        let value = response(&root, &install, &json!({"prefersDark":true})).unwrap();
        assert_eq!(value["syncSettings"], true);
        assert_eq!(value["effective"]["themeMode"], "dark");
        assert_eq!(value["effective"]["fontFamily"], "Arial");
        assert_eq!(value["effective"]["codeFontFamily"], "Consolas");
        let css = value["themeCss"].as_str().unwrap();
        assert!(css.contains("--color-blob-accent: #DE50DE"));
        assert!(css.contains("--color-control-accent: var(--color-blob-accent)"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn legacy_web_overrides_migrate_into_global_preferences_once() {
        let root = fixture("migration");
        let directory = blob_pages_directory(&root);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("settings.json"), br#"{"formatVersion":1,"enabled":true}"#).unwrap();
        fs::write(directory.join("web-overrides.json"), br#"{"formatVersion":1,"overrides":{"themeMode":"light","fontFamily":"Inter"}}"#).unwrap();
        let migrated = read_settings(&root).unwrap();
        assert_eq!(migrated["formatVersion"], 2);
        assert_eq!(migrated["preferences"]["themeMode"], "light");
        assert_eq!(migrated["preferences"]["fontFamily"], "Inter");
        save_preferences_at(&root, &json!({"fontFamily": null})).unwrap();
        let saved = read_settings(&root).unwrap();
        assert_eq!(saved["preferences"]["fontFamily"], Value::Null);
        let _ = fs::remove_dir_all(root);
    }
}
