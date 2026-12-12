use crate::settings_store::GITHUB_CREDENTIAL_FILE;
use crate::web_embeds_http::{self as http, PublicHttpResponse};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[cfg(windows)]
mod legacy {
    use windows_sys::Win32::Security::Credentials::*;
    const TARGET: *const u16 = windows_sys::w!("BlobUI/GitHub");
    pub fn read() -> Result<String, String> {
        let mut ptr = std::ptr::null_mut();
        unsafe {
            if CredReadW(TARGET, CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
                if std::io::Error::last_os_error().raw_os_error() == Some(1168) {
                    return Ok(String::new());
                }
                return Err("Windows Credential Manager could not read the GitHub token.".into());
            }
            let cred = &*ptr;
            let bytes = if cred.CredentialBlobSize == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(cred.CredentialBlob, cred.CredentialBlobSize as usize)
                    .to_vec()
            };
            CredFree(ptr.cast());
            String::from_utf8(bytes).map_err(|_| "Invalid saved GitHub token.".into())
        }
    }

    pub fn remove() -> Result<(), String> {
        if unsafe { CredDeleteW(TARGET, CRED_TYPE_GENERIC, 0) } != 0
            || std::io::Error::last_os_error().raw_os_error() == Some(1168)
        {
            Ok(())
        } else {
            Err("Could not remove the migrated GitHub token from Credential Manager.".into())
        }
    }
}

#[cfg(target_os = "macos")]
mod legacy {
    use security_framework::passwords::*;
    const SERVICE: &str = "io.blobui.settings.github";
    pub fn read() -> Result<String, String> {
        match get_generic_password(SERVICE, "pat") {
            Ok(bytes) => String::from_utf8(bytes).map_err(|_| "Invalid saved GitHub token.".into()),
            Err(e) if e.code() == -25300 => Ok(String::new()),
            Err(_) => Err("Keychain could not read the GitHub token.".into()),
        }
    }
    pub fn remove() -> Result<(), String> {
        delete_generic_password(SERVICE, "pat")
            .map_err(|_| "Could not remove the migrated GitHub token from Keychain.".into())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod legacy {
    pub fn read() -> Result<String, String> {
        Ok(String::new())
    }
    pub fn remove() -> Result<(), String> {
        Ok(())
    }
}

fn path() -> Result<PathBuf, String> {
    let install = crate::resolve_install_directory(&crate::app_data_directory())?;
    Ok(crate::settings_root_for_install(&install)?
        .join("Settings")
        .join(GITHUB_CREDENTIAL_FILE))
}

fn read_at(path: &Path) -> Result<String, String> {
    crate::reject_reparse_component(path)?;
    if fs::metadata(path).is_ok_and(|meta| !meta.is_file() || meta.len() > 64 * 1024) {
        return Err("Invalid GitHub token file.".into());
    }
    let protected = match fs::read_to_string(path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(_) => return Err("Could not read the GitHub token file.".into()),
    };
    crate::connection::decrypt_saved_key(protected.trim())
        .ok()
        .filter(|token| valid(token))
        .ok_or_else(|| "Could not decrypt the saved GitHub token for this account.".into())
}

fn save_at(path: &Path, token: &str) -> Result<(), String> {
    crate::reject_reparse_component(path)?;
    if token.is_empty() {
        return match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Could not remove the saved GitHub token.".into()),
        };
    }
    let protected = crate::connection::encrypt_api_key(token)
        .map_err(|_| "Could not protect the GitHub token for this account.")?;
    crate::storage::write_atomic_private(path, protected.as_bytes())
}

// Only desktop Settings may claim the previous account-wide credential.
// Never migrate a desktop token into a headless home.
pub fn initialize(directory: &Path) -> Result<bool, String> {
    let path = directory.join(GITHUB_CREDENTIAL_FILE);
    let _guard = crate::settings_store::credential_guard()?;
    crate::reject_reparse_component(&path)?;
    if path.is_file() {
        return Ok(true);
    }
    if cfg!(test) || crate::HEADLESS_MODE.load(std::sync::atomic::Ordering::Acquire) {
        return Ok(false);
    }
    let old = legacy::read()?;
    if !valid(&old) {
        return Ok(false);
    }
    save_at(&path, &old)?;
    if read_at(&path)? != old {
        return Err("Could not verify the migrated GitHub token.".into());
    }
    legacy::remove()?;
    Ok(true)
}

fn read() -> Result<String, String> {
    let path = path()?;
    let _guard = crate::settings_store::credential_guard()?;
    read_at(&path)
}

#[derive(Default)]
struct Quota {
    remaining: Option<u64>,
    reset: u64,
    warning: Option<String>,
}
static QUOTA: Mutex<Quota> = Mutex::new(Quota {
    remaining: None,
    reset: 0,
    warning: None,
});

fn now() -> u64 {
    chrono::Utc::now().timestamp() as u64
}

pub fn blocked_until() -> Option<u64> {
    let reset = QUOTA.lock().unwrap().reset;
    (reset > now()).then_some(reset)
}

#[tauri::command]
pub fn github_warning() -> Option<String> {
    QUOTA.lock().unwrap().warning.take()
}

#[tauri::command]
pub async fn reveal_github_pat() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(read)
        .await
        .map_err(|_| "Could not read the GitHub token.")?
}

fn valid(token: &str) -> bool {
    (token.starts_with("github_pat_") || token.starts_with("ghp_"))
        && token.len() <= 255
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

#[tauri::command]
pub async fn save_github_pat(token: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let verified = if !token.is_empty() {
            if !valid(&token) {
                return Err("Enter a GitHub personal access token.".into());
            }
            let response =
                http::github("/user", "application/vnd.github+json", 256 * 1024, &token)?;
            if response.status != 200 {
                let mut candidate = Quota::default();
                observe(&mut candidate, &response, true);
                if let Some(message) = candidate.warning {
                    return Err(message);
                }
                return Err(format!(
                    "GitHub could not verify the token (HTTP {}). The saved token is unchanged.",
                    response.status
                ));
            }
            Some(response)
        } else {
            None
        };
        let path = path()?;
        let _guard = crate::settings_store::credential_guard()?;
        save_at(&path, &token)?;
        let mut quota = QUOTA.lock().unwrap();
        *quota = Quota::default();
        if let Some(response) = verified {
            observe(&mut quota, &response, true);
        }
        Ok(())
    })
    .await
    .map_err(|_| "Could not save the GitHub token.")?
}

fn deadline(
    status: u32,
    remaining: Option<u64>,
    reset: Option<u64>,
    retry: Option<u64>,
    at: u64,
) -> Option<u64> {
    let primary = remaining == Some(0);
    if !primary && status != 429 && !(status == 403 && retry.is_some()) {
        return None;
    }
    let until = if primary {
        reset.unwrap_or(at + 3600)
    } else {
        at
    };
    Some(
        until
            .max(at + retry.unwrap_or(1).clamp(1, 86400))
            .min(at + 86400),
    )
}

fn warning(until: u64, authenticated: bool) -> String {
    let time = chrono::DateTime::from_timestamp(until as i64, 0)
        .unwrap()
        .with_timezone(&chrono::Local);
    let hint = if authenticated {
        ""
    } else {
        " Add a token in Advanced Settings > API Keys for a higher limit."
    };
    format!(
        "GitHub API rate limit reached. Embeds and update checks can retry at {}.{hint}",
        time.format("%H:%M:%S %Z")
    )
}

pub fn get(path: &str, accept: &str, cap: usize) -> Result<PublicHttpResponse, String> {
    // Release checks can run before a Settings installation exists.
    let token = read().unwrap_or_default();
    if token.is_empty() || accept != crate::web_embeds_github::ACCEPT_FULL {
        return request(path, accept, cap, &token);
    }
    get_embed(path, &token, |url, credential| {
        request(url, accept, cap, credential)
    })
}

fn get_embed(
    path: &str,
    token: &str,
    mut fetch: impl FnMut(&str, &str) -> Result<PublicHttpResponse, String>,
) -> Result<PublicHttpResponse, String> {
    let segments: Vec<_> = path.splitn(5, '/').collect();
    let ["", "repos", owner, repo, ..] = segments.as_slice() else {
        return Err("Invalid GitHub repository path.".into());
    };
    let root = format!("/repos/{owner}/{repo}");
    let metadata = fetch(&root, token)?;
    // GitHub can hide inaccessible repositories behind a 404.
    let denied = |status| matches!(status, 401 | 403 | 404);
    if denied(metadata.status) {
        return fetch(path, "");
    }
    if path == root || metadata.status != 200 {
        return Ok(metadata);
    }
    let response = fetch(path, token)?;
    if denied(response.status)
        && serde_json::from_slice::<serde_json::Value>(&metadata.body)
            .is_ok_and(|value| value["visibility"] == "public" && value["private"] != true)
    {
        return fetch(path, "");
    }
    Ok(response)
}

fn request(
    path: &str,
    accept: &str,
    cap: usize,
    token: &str,
) -> Result<PublicHttpResponse, String> {
    if let Some(until) = blocked_until() {
        return Err(warning(until, !token.is_empty()));
    }
    let response = http::github(path, accept, cap, token)?;
    let mut quota = QUOTA.lock().unwrap();
    observe(&mut quota, &response, !token.is_empty());
    if response.status == 401 && !token.is_empty() {
        let message =
            "GitHub rejected the saved token. Replace or clear it in Advanced Settings > API Keys.";
        quota.warning = Some(message.into());
        if accept != crate::web_embeds_github::ACCEPT_FULL {
            return Err(message.into());
        }
    }
    if matches!(response.status, 403 | 429) && quota.reset > now() {
        return Err(warning(quota.reset, !token.is_empty()));
    }
    Ok(response)
}

fn observe(quota: &mut Quota, response: &PublicHttpResponse, authenticated: bool) {
    let number = |name| http::header(&response.headers, name)?.parse::<u64>().ok();
    quota.remaining = number("x-ratelimit-remaining");
    let secondary = response.status == 403
        && String::from_utf8_lossy(&response.body).contains("secondary rate limit");
    let retry =
        number("retry-after").or_else(|| (secondary || response.status == 429).then_some(60));
    let at = now();
    if let Some(until) = deadline(
        response.status,
        quota.remaining,
        number("x-ratelimit-reset"),
        retry,
        at,
    ) {
        if quota.reset <= at {
            quota.warning = Some(warning(until, authenticated));
        }
        quota.reset = quota.reset.max(until);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embed_access_respects_repository_visibility() {
        let issue = "/repos/org/project/issues/1";
        let read_issue = |visibility: &str, status| {
            get_embed(issue, "fixture", |path, token| {
                let (status, body) = if token.is_empty() {
                    (200, "anonymous".to_string())
                } else if path == issue {
                    (status, "authenticated".to_string())
                } else {
                    (
                        200,
                        serde_json::json!({"visibility": visibility}).to_string(),
                    )
                };
                Ok(PublicHttpResponse {
                    status,
                    body: body.into_bytes(),
                    headers: Default::default(),
                    effective_url: path.into(),
                })
            })
            .unwrap()
        };
        assert_eq!(read_issue("private", 200).body, b"authenticated");
        assert_eq!(read_issue("private", 403).status, 403);
        assert_eq!(read_issue("public", 404).body, b"anonymous");
    }
    #[cfg(windows)]
    #[test]
    fn github_pat_is_protected_and_survives_settings_saves() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".test-run")
            .join(format!("github-pat-{}-{}", std::process::id(), now()));
        let path = root.join("Settings").join(GITHUB_CREDENTIAL_FILE);
        let token = "github_pat_fixture";
        crate::settings_store::save(&root, &serde_json::json!({})).unwrap();
        save_at(&path, token).unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains(token));
        crate::settings_store::save(&root, &serde_json::json!({})).unwrap();
        assert_eq!(read_at(&path).unwrap(), token);
        save_at(&path, "").unwrap();
        assert!(!path.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn github_deadlines_respect_final_success_and_secondary_limits() {
        assert_eq!(deadline(200, Some(0), Some(200), None, 100), Some(200));
        assert_eq!(deadline(403, Some(4), Some(200), Some(20), 100), Some(120));
        assert_eq!(deadline(403, Some(4), Some(200), None, 100), None);
    }
}
