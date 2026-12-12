use crate::web_embeds_http::{self as http, PublicHttpResponse};
use std::sync::Mutex;

#[cfg(windows)]
mod store {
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

    pub fn save(token: &str) -> Result<(), String> {
        let ok = if token.is_empty() {
            (unsafe { CredDeleteW(TARGET, CRED_TYPE_GENERIC, 0) != 0 })
                || std::io::Error::last_os_error().raw_os_error() == Some(1168)
        } else {
            let cred = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: TARGET.cast_mut(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                CredentialBlobSize: token.len() as u32,
                CredentialBlob: token.as_ptr().cast_mut(),
                ..Default::default()
            };
            unsafe { CredWriteW(&cred, 0) != 0 }
        };
        if ok {
            Ok(())
        } else {
            Err("Windows Credential Manager could not update the GitHub token.".into())
        }
    }
}

#[cfg(target_os = "macos")]
mod store {
    use security_framework::passwords::*;
    const SERVICE: &str = "io.blobui.settings.github";
    pub fn read() -> Result<String, String> {
        match get_generic_password(SERVICE, "pat") {
            Ok(bytes) => String::from_utf8(bytes).map_err(|_| "Invalid saved GitHub token.".into()),
            Err(e) if e.code() == -25300 => Ok(String::new()),
            Err(_) => Err("Keychain could not read the GitHub token.".into()),
        }
    }
    pub fn save(token: &str) -> Result<(), String> {
        if token.is_empty() {
            delete_generic_password(SERVICE, "pat")
        } else {
            set_generic_password(SERVICE, "pat", token.as_bytes())
        }
        .map_err(|_| "Keychain could not update the GitHub token.".into())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod store {
    pub fn read() -> Result<String, String> {
        Ok(String::new())
    }
    pub fn save(_: &str) -> Result<(), String> {
        Err("Secure GitHub token storage requires Windows or macOS.".into())
    }
}

pub use store::read;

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
        store::save(&token)?;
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
    let token = read()?;
    if !token.is_empty() && !valid(&token) {
        return Err("Invalid saved GitHub token.".into());
    }
    // PATs can grant private access. Only public repositories belong in the embed cache.
    if !token.is_empty() && accept == crate::web_embeds_github::ACCEPT_FULL {
        let segments: Vec<_> = path.splitn(5, '/').collect();
        let ["", "repos", owner, repo, ..] = segments.as_slice() else {
            return Err("Invalid GitHub repository path.".into());
        };
        let root = format!("/repos/{owner}/{repo}");
        let metadata = request(&root, accept, cap, &token)?;
        if metadata.status != 200 {
            return Ok(metadata);
        }
        let public = serde_json::from_slice::<serde_json::Value>(&metadata.body)
            .is_ok_and(|value| value["visibility"] == "public");
        if !public {
            return Err("Only public GitHub repositories can be embedded.".into());
        }
        if path == root {
            return Ok(metadata);
        }
    }
    request(path, accept, cap, &token)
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
        return Err(message.into());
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
    fn github_deadlines_respect_final_success_and_secondary_limits() {
        assert_eq!(deadline(200, Some(0), Some(200), None, 100), Some(200));
        assert_eq!(deadline(403, Some(4), Some(200), Some(20), 100), Some(120));
        assert_eq!(deadline(403, Some(4), Some(200), None, 100), None);
    }
}
