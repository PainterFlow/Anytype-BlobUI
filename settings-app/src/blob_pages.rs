use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const HOST_NAME: &str = "com.blobui.blobpages";
pub const HOST_EXECUTABLE: &str = "bin/blob-pages-host.exe";
const MAX_MESSAGE_BYTES: usize = 256 * 1024;
const FORMAT_VERSION: u64 = 1;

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
    object.insert("formatVersion".into(), json!(FORMAT_VERSION));
    object.entry("enabled").or_insert(json!(false));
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
    let font = value.as_str().ok_or("The Blob-Pages font override must be a string or null.")?.trim();
    if font.is_empty() { return Ok(None); }
    if font.len() > 120 || font.chars().any(|c| c.is_control() || matches!(c, '{' | '}' | '<' | '>' | ';')) {
        return Err("The Blob-Pages font override is invalid.".into());
    }
    Ok(Some(font.to_string()))
}

pub fn read_overrides(settings_root: &Path) -> Result<Value, String> {
    let path = blob_pages_directory(settings_root).join("web-overrides.json");
    let value = read_optional_json(&path)?;
    let mut object = value.as_object().cloned().unwrap_or_default();
    object.insert("formatVersion".into(), json!(FORMAT_VERSION));
    let mut overrides = object.get("overrides").and_then(Value::as_object).cloned().unwrap_or_default();
    if !valid_theme_mode(overrides.get("themeMode").unwrap_or(&Value::Null)).is_some() {
        overrides.insert("themeMode".into(), Value::Null);
    }
    let font = valid_font(overrides.get("fontFamily").unwrap_or(&Value::Null))?;
    overrides.insert("fontFamily".into(), font.map(Value::String).unwrap_or(Value::Null));
    object.insert("overrides".into(), Value::Object(overrides));
    Ok(Value::Object(object))
}

fn revision() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
    format!("{nanos:x}-{}", std::process::id())
}

pub fn save_overrides_at(settings_root: &Path, patch: &Value) -> Result<Value, String> {
    let patch_object = patch.as_object().ok_or("Blob-Pages overrides must be a JSON object.")?;
    let mut document = read_overrides(settings_root)?;
    let mut overrides = document["overrides"].as_object().cloned().unwrap_or_default();
    if let Some(value) = patch_object.get("themeMode") {
        overrides.insert("themeMode".into(), valid_theme_mode(value).unwrap_or(Value::Null));
    }
    if let Some(value) = patch_object.get("fontFamily") {
        let font = valid_font(value)?;
        overrides.insert("fontFamily".into(), font.map(Value::String).unwrap_or(Value::Null));
    }
    document["overrides"] = Value::Object(overrides);
    document["revision"] = json!(revision());
    write_json(&blob_pages_directory(settings_root).join("web-overrides.json"), &document)?;
    Ok(document)
}

fn client_state(settings_root: &Path, request: &Value) {
    let browser = request.get("browser").and_then(Value::as_str).unwrap_or("unknown");
    let version = request.get("extensionVersion").and_then(Value::as_str).unwrap_or("unknown");
    if browser.len() > 32 || version.len() > 32 { return; }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
    let value = json!({"formatVersion":1,"browser":browser,"extensionVersion":version,"lastSeenAt":now});
    let _ = write_json(&blob_pages_directory(settings_root).join("client-state.json"), &value);
}

fn web_theme_data(data: &Value) -> Value {
    let mut data = data.clone();
    let mut settings = data.get("settings").and_then(Value::as_object).cloned().unwrap_or_default();
    if settings.get("enableCustomThemes") != Some(&Value::Bool(true)) {
        settings.insert("enableCustomThemes".into(), json!(true));
        settings.insert("themePreset".into(), json!(""));
        settings.insert("themeColor".into(), json!("#191918"));
    }
    settings.insert("basedTheme".into(), json!("auto"));
    data["settings"] = Value::Object(settings);
    data
}

fn response(settings_root: &Path, install: &Path, request: &Value) -> Result<Value, String> {
    client_state(settings_root, request);
    let settings = read_settings(settings_root)?;
    if settings["enabled"] != true {
        return Ok(json!({"ok":true,"enabled":false}));
    }
    let data = crate::load_settings_data(install)?;
    let theme_data = web_theme_data(&data);
    let app_settings = data.get("settings").cloned().unwrap_or_else(|| json!({}));
    let overrides_document = read_overrides(settings_root)?;
    let overrides = overrides_document.get("overrides").cloned().unwrap_or_else(|| json!({}));
    let app_theme = crate::read_anytype_theme(&install.join("devconfig.json"));
    let system_dark = request.get("prefersDark") != Some(&Value::Bool(false));
    let synced_mode = match app_theme.as_str() {
        "dark" => "dark",
        "light" => "light",
        _ => if system_dark { "dark" } else { "light" },
    };
    let theme_mode = overrides.get("themeMode").and_then(Value::as_str).unwrap_or(synced_mode);
    let font = overrides.get("fontFamily").and_then(Value::as_str)
        .or_else(|| app_settings.get("fontFamily").and_then(Value::as_str))
        .unwrap_or(crate::DEFAULT_FONT);
    let code_font = app_settings.get("codeFontFamily").and_then(Value::as_str).unwrap_or(crate::DEFAULT_CODE_FONT);
    let css = crate::themes::render_generated_css(&settings_root.join("Settings"), &theme_data)?;
    Ok(json!({
        "ok": true,
        "enabled": true,
        "settingsRevision": overrides_document.get("revision").cloned().unwrap_or(Value::Null),
        "overrides": overrides,
        "effective": {"themeMode": theme_mode, "fontFamily": font, "codeFontFamily": code_font},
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
            "save_overrides" => {
                save_overrides_at(&root, request.get("overrides").unwrap_or(&Value::Null))?;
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
pub async fn configure_blob_pages(enabled: bool) -> Result<Value, String> {
    blocking(move || {
        let _guard = crate::wait_save_guard("Wait for the current save before changing Blob-Pages.")?;
        let install = crate::resolve_install_directory(&crate::app_data_directory())?;
        configure_at(&crate::settings_root_for_install(&install)?, enabled)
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
    fn settings_default_and_preserve_unknown_fields() {
        let root = fixture("settings");
        assert_eq!(read_settings(&root).unwrap()["enabled"], false);
        let path = blob_pages_directory(&root).join("settings.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, br#"{"formatVersion":1,"enabled":true,"future":7}"#).unwrap();
        configure_at(&root, false).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["enabled"], false); assert_eq!(saved["future"], 7);
        let _ = fs::remove_dir_all(root);
    }
    #[test]
    fn overrides_are_validated_and_written_atomically() {
        let root = fixture("overrides");
        save_overrides_at(&root, &json!({"themeMode":"light","fontFamily":"Inter"})).unwrap();
        let saved = read_overrides(&root).unwrap();
        assert_eq!(saved["overrides"]["themeMode"], "light"); assert_eq!(saved["overrides"]["fontFamily"], "Inter");
        assert!(save_overrides_at(&root, &json!({"fontFamily":"bad;font"})).is_err());
        let _ = fs::remove_dir_all(root);
    }
}
