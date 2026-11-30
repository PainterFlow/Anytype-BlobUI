//! Private bridge credential. This module never reads an Anytype API key.
use std::path::PathBuf;
#[cfg(any(test, not(windows)))]
pub(crate) const WINDOWS_HOST_REQUIRED: &str =
    "The BlobUI Settings bridge is available in the desktop app. On Linux, use the `blob-ui mcp` entrypoint provided by BlobUI Headless.";

pub fn path() -> Result<PathBuf, String> {
    if let Some(instance) = std::env::var_os("ANYBLOB_BRIDGE_INSTANCE") {
        if instance != "default" {
            return std::env::var_os("ANYBLOB_CREDENTIAL_FILE")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .ok_or("An isolated bridge requires an explicit credential file.".into());
        }
    }
    if cfg!(test) {
        return Err("Tests require an isolated credential file.".into());
    }
    #[cfg(target_os = "macos")]
    {
        return std::env::var_os("HOME")
            .map(|p| {
                PathBuf::from(p).join("Library/Application Support/BlobUI/Anyblob/bridge.keychain")
            })
            .ok_or("The macOS home folder is unavailable.".into());
    }
    #[cfg(not(target_os = "macos"))]
    {
        std::env::var_os("LOCALAPPDATA")
            .map(|p| PathBuf::from(p).join("BlobUI/Anyblob/bridge.dpapi"))
            .ok_or("Windows local application data is unavailable.".into())
    }
}
pub fn reject_links(path: &std::path::Path) -> Result<(), String> {
    for part in path.ancestors() {
        match std::fs::symlink_metadata(part) {
            Ok(m) => {
                #[cfg(windows)]
                let link = {
                    use std::os::windows::fs::MetadataExt;
                    m.file_attributes() & 0x400 != 0
                };
                #[cfg(not(windows))]
                let link = m.file_type().is_symlink();
                if link {
                    return Err("Anyblob cannot use a linked destination.".into());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("Anyblob could not inspect its destination.".into()),
        }
    }
    Ok(())
}
#[cfg(windows)]
fn crypt(bytes: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    let mut input_bytes = bytes.to_vec();
    let input = CRYPT_INTEGER_BLOB {
        cbData: input_bytes.len() as u32,
        pbData: input_bytes.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        let ok = if protect {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        input_bytes
            .iter_mut()
            .for_each(|v| std::ptr::write_volatile(v, 0));
        if ok == 0 {
            return Err("Windows could not access the private Anyblob credential.".into());
        }
        let data = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let result = data.to_vec();
        data.iter_mut().for_each(|v| std::ptr::write_volatile(v, 0));
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}
#[cfg(target_os = "macos")]
fn crypt(bytes: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    const SERVICE: &str = "io.blobui.anyblob.bridge";
    if protect {
        let token = std::str::from_utf8(bytes)
            .map_err(|_| "Invalid Anyblob credential.".to_string())?;
        if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("Invalid Anyblob credential.".into());
        }
        let mut account_bytes = [0u8; 16];
        getrandom::fill(&mut account_bytes)
            .map_err(|_| "macOS could not prepare Keychain Anyblob storage.".to_string())?;
        let account = account_bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        security_framework::passwords::set_generic_password(SERVICE, &account, bytes)
            .map_err(|_| "macOS Keychain could not save the private Anyblob credential.".to_string())?;
        Ok(format!("keychain:v1:{account}").into_bytes())
    } else {
        let reference = std::str::from_utf8(bytes)
            .map_err(|_| "Invalid Anyblob credential.".to_string())?;
        let account = reference
            .strip_prefix("keychain:v1:")
            .filter(|account| {
                account.len() == 32 && account.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
            .ok_or("Invalid Anyblob credential.".to_string())?;
        security_framework::passwords::get_generic_password(SERVICE, account)
            .map_err(|_| "macOS Keychain could not read the private Anyblob credential.".to_string())
    }
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn crypt(_: &[u8], _: bool) -> Result<Vec<u8>, String> {
    Err("Anyblob credential storage is unavailable on this platform.".into())
}
pub fn encrypt(token: &str) -> Result<Vec<u8>, String> {
    crypt(token.as_bytes(), true)
}
pub fn read() -> Result<String, String> {
    #[cfg(any(windows, target_os = "macos"))]
    {
        read_at(&path()?)
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    Err(WINDOWS_HOST_REQUIRED.into())
}
pub fn read_at(path: &std::path::Path) -> Result<String, String> {
    reject_links(path)?;
    let data = std::fs::read(path)
        .map_err(|_| "Enable Anyblob in BlobUI to create its private credential.")?;
    let token =
        String::from_utf8(crypt(&data, false)?).map_err(|_| "Invalid Anyblob credential.")?;
    if token.len() != 64 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid Anyblob credential.".into());
    }
    Ok(token)
}

#[cfg(test)]
mod tests {
    #[test]
    fn non_windows_error_points_to_the_headless_entrypoint() {
        let error = super::WINDOWS_HOST_REQUIRED;
        assert!(error.contains("BlobUI Headless"));
        assert!(error.contains("blob-ui mcp"));
    }

    #[cfg(all(not(windows), not(target_os = "macos")))]
    #[test]
    fn non_desktop_reads_return_the_host_guidance() {
        assert_eq!(super::read().unwrap_err(), super::WINDOWS_HOST_REQUIRED);
    }
}
