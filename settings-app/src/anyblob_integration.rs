//! Codex plugin installation and connection status for the Anyblob integration.
use serde_json::{json, Value};
use semver::Version;
use std::{env, fs, path::{Path, PathBuf}};

const MAX_PLUGIN_MANIFEST_BYTES: u64 = 256 * 1024;

fn user_home_directory() -> Result<PathBuf, String> {
    let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    env::var_os(variable)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| format!("Could not find the user's profile folder. Set {variable} to an absolute path."))
}

fn codex_home_directory() -> Result<PathBuf, String> {
    Ok(user_home_directory()?.join(".codex"))
}

fn manifest_version(path: &Path) -> Result<Option<Version>, String> {
    crate::reject_reparse_component(path)?;
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("The Anyblob plugin metadata could not be inspected: {error}")),
    };
    if metadata.file_type().is_symlink() || crate::is_windows_reparse_point(&metadata) {
        return Err("The Anyblob plugin metadata must not be a symbolic link or reparse point.".into());
    }
    if !metadata.is_file() || metadata.len() > MAX_PLUGIN_MANIFEST_BYTES {
        return Err("The Anyblob plugin metadata is invalid.".into());
    }
    let bytes = fs::read(path)
        .map_err(|_| "The Anyblob plugin metadata could not be read.".to_string())?;
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "The Anyblob plugin metadata is not valid JSON.".to_string())?;
    if value.get("name").and_then(Value::as_str) != Some("anyblob") {
        return Ok(None);
    }
    let version = value
        .get("version")
        .and_then(Value::as_str)
        .and_then(|version| Version::parse(version).ok())
        .ok_or_else(|| "The Anyblob plugin metadata has no valid version.".to_string())?;
    Ok(Some(version))
}

fn materialized_anyblob_version_at(plugins_root: &Path) -> Result<Option<Version>, String> {
    let package = plugins_root.join("anyblob");
    for manifest in [
        package.join("plugin.json"),
        package.join(".codex-plugin/plugin.json"),
    ] {
        if let Some(version) = manifest_version(&manifest)? {
            return Ok(Some(version));
        }
    }
    Ok(None)
}

fn marketplace_anyblob_version_at(marketplaces_root: &Path) -> Option<Version> {
    let mut latest = None;
    let marketplaces = fs::read_dir(marketplaces_root).ok()?;
    for marketplace in marketplaces.flatten() {
        let manifest = marketplace.path().join("codex-plugin/src/plugin.json");
        if let Ok(Some(version)) = manifest_version(&manifest) {
            if latest.as_ref().is_none_or(|current: &Version| version > *current) {
                latest = Some(version);
            }
        }
    }
    latest
}

fn cached_anyblob_version_at(cache_root: &Path) -> Option<Version> {
    let mut latest = None;
    let marketplaces = fs::read_dir(cache_root).ok()?;
    for marketplace in marketplaces.flatten() {
        let marketplace_path = marketplace.path();
        if !marketplace_path.is_dir() {
            continue;
        }
        let versions = match fs::read_dir(marketplace_path.join("anyblob")) {
            Ok(versions) => versions,
            Err(_) => continue,
        };
        for package in versions.flatten() {
            let package_path = package.path();
            if !package_path.is_dir() {
                continue;
            }
            for manifest in [
                package_path.join("plugin.json"),
                package_path.join(".codex-plugin/plugin.json"),
            ] {
                if let Ok(Some(version)) = manifest_version(&manifest) {
                    if latest.as_ref().is_none_or(|current: &Version| version > *current) {
                        latest = Some(version);
                    }
                    break;
                }
            }
        }
    }
    latest
}

fn integration_status_payload(
    enabled: bool,
    installed_version: Option<Version>,
    latest_version: Option<Version>,
    connection: Option<Result<(), String>>,
) -> Value {
    let update_version = match (&installed_version, &latest_version) {
        (Some(current), Some(latest)) if latest > current => Some(latest.to_string()),
        _ => None,
    };
    let update_available = update_version.is_some();
    let status = if installed_version.is_none() {
        "notInstalled"
    } else if !enabled {
        "disabled"
    } else if connection.as_ref().is_some_and(Result::is_ok) {
        "connected"
    } else {
        "disconnected"
    };
    let errors = match (status, connection) {
        ("disconnected", Some(Err(error))) => vec![json!({
            "error": format!("Anyblob is disconnected. {error}")
        })],
        _ => Vec::new(),
    };
    json!({
        "installed": installed_version.is_some(),
        "enabled": enabled,
        "version": installed_version.map(|version| version.to_string()),
        "latestVersion": update_version,
        "updateAvailable": update_available,
        "connection": status,
        "errors": errors,
    })
}

fn verify_saved_anytype_connection_at(install: &Path) -> Result<(), String> {
    let data = crate::load_settings_data(install)?;
    let credential = crate::api_credential_path(install)?;
    if data
        .pointer("/apiConnection/enabled")
        .and_then(Value::as_bool)
        == Some(false)
        || !credential.is_file()
    {
        return Err("Add an Anytype API key in Advanced Settings to connect Anyblob.".into());
    }
    let key = crate::SecretString::new(crate::read_saved_api_key_at(install)?);
    let ip = crate::normalize_api_ip(
        data.pointer("/apiConnection/ip").and_then(Value::as_str),
    )?;
    let port = data
        .pointer("/apiConnection/port")
        .and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok())
        .filter(|port| *port > 0)
        .unwrap_or(31009);
    crate::api::verify_connection_quick(&key, &ip, port)
}

fn integration_status_at(install: &Path, codex_home: &Path, enabled: bool) -> Result<Value, String> {
    let plugins = codex_home.join("plugins");
    let materialized = materialized_anyblob_version_at(&plugins)?;
    let cached = cached_anyblob_version_at(&plugins.join("cache"));
    let installed = cached.or(materialized);
    let latest = marketplace_anyblob_version_at(&codex_home.join(".tmp/marketplaces"));
    let connection = if installed.is_some() && enabled {
        Some(verify_saved_anytype_connection_at(install))
    } else {
        None
    };
    Ok(integration_status_payload(enabled, installed, latest, connection))
}

fn integration_status() -> Result<Value, String> {
    let current = crate::anyblob::anyblob_status()?;
    let enabled = current["enabled"] == true;
    let install = crate::resolve_install_directory(&crate::app_data_directory())?;
    integration_status_at(&install, &codex_home_directory()?, enabled)
}

#[tauri::command]
pub async fn anyblob_integration_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(integration_status)
        .await
        .map_err(|_| "The Anyblob status task stopped unexpectedly.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture(name: &str) -> PathBuf {
        let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = workspace.join(".test-run").join(format!("anyblob-integration-{name}-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_manifest(path: &Path, version: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, serde_json::to_vec(&json!({"name":"anyblob","version":version})).unwrap()).unwrap();
    }

    #[test]
    fn installed_and_cached_versions_use_current_plugin_manifests() {
        let root = fixture("versions");
        let plugins = root.join("plugins");
        write_manifest(&plugins.join("anyblob/plugin.json"), "0.3.15");
        write_manifest(&plugins.join("cache/blobui/anyblob/1.4.0/plugin.json"), "1.4.0");
        write_manifest(&plugins.join("cache/blobui/anyblob/1.3.9/plugin.json"), "1.3.9");
        write_manifest(&plugins.join("cache/other/anyblob/1.5.0/.codex-plugin/plugin.json"), "1.5.0");
        write_manifest(&root.join(".tmp/marketplaces/blobui/codex-plugin/src/plugin.json"), "1.6.0");
        fs::create_dir_all(plugins.join("cache/blobui/anyblob/not-a-version")).unwrap();

        assert_eq!(materialized_anyblob_version_at(&plugins).unwrap(), Some(Version::parse("0.3.15").unwrap()));
        assert_eq!(cached_anyblob_version_at(&plugins.join("cache")), Some(Version::parse("1.5.0").unwrap()));
        assert_eq!(marketplace_anyblob_version_at(&root.join(".tmp/marketplaces")), Some(Version::parse("1.6.0").unwrap()));
        let payload = integration_status_at(&root.join("install"), &root, false).unwrap();
        assert_eq!(payload["version"], "1.5.0");
        assert_eq!(payload["latestVersion"], "1.6.0");
        assert_eq!(payload["updateAvailable"], true);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn status_payload_covers_installation_enablement_and_connection_states() {
        let current = Some(Version::parse("0.3.15").unwrap());
        let latest = Some(Version::parse("1.4.0").unwrap());

        let missing = integration_status_payload(true, None, latest.clone(), None);
        assert_eq!(missing["connection"], "notInstalled");
        assert!(missing["version"].is_null());
        assert!(missing["latestVersion"].is_null());
        assert_eq!(missing["errors"], json!([]));

        let disabled = integration_status_payload(false, current.clone(), latest.clone(), None);
        assert_eq!(disabled["connection"], "disabled");
        assert_eq!(disabled["version"], "0.3.15");
        assert_eq!(disabled["latestVersion"], "1.4.0");
        assert_eq!(disabled["updateAvailable"], true);
        assert_eq!(disabled["errors"], json!([]));

        let connected = integration_status_payload(true, current.clone(), latest.clone(), Some(Ok(())));
        assert_eq!(connected["connection"], "connected");
        assert_eq!(connected["errors"], json!([]));

        let disconnected = integration_status_payload(true, current, latest, Some(Err("offline".into())));
        assert_eq!(disconnected["connection"], "disconnected");
        assert_eq!(disconnected["errors"][0]["error"], "Anyblob is disconnected. offline");
    }

    #[test]
    fn status_payload_hides_updates_that_are_not_newer() {
        let current = Some(Version::parse("1.4.0").unwrap());
        for latest in [None, Some(Version::parse("1.4.0").unwrap())] {
            let payload = integration_status_payload(true, current.clone(), latest, Some(Ok(())));
            assert!(payload["latestVersion"].is_null());
            assert_eq!(payload["updateAvailable"], false);
        }
    }
}
