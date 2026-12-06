#[cfg(windows)]
pub const SETTINGS_EXECUTABLE: &str = "blobui-settings.exe";
#[cfg(not(windows))]
pub const SETTINGS_EXECUTABLE: &str = "blobui-settings";

#[cfg(windows)]
pub const INSTALLER_EXECUTABLE: &str = "blobui-installer.exe";
#[cfg(not(windows))]
pub const INSTALLER_EXECUTABLE: &str = "blobui-installer";

#[cfg(windows)]
pub const MCP_EXECUTABLE: &str = "blob-ui.exe";
#[cfg(not(windows))]
pub const MCP_EXECUTABLE: &str = "blob-ui";

#[cfg(windows)]
pub const SETTINGS_PACKAGE_PATH: &str = "settings-app/dist/blobui-settings.exe";
#[cfg(not(windows))]
pub const SETTINGS_PACKAGE_PATH: &str = "settings-app/dist/blobui-settings";

#[cfg(windows)]
pub const MCP_PACKAGE_PATH: &str = "bin/blob-ui.exe";
#[cfg(not(windows))]
pub const MCP_PACKAGE_PATH: &str = "bin/blob-ui";

#[cfg(windows)]
pub const BLOB_PAGES_HOST_PACKAGE_PATH: &str = "bin/blob-pages-host.exe";
#[cfg(not(windows))]
pub const BLOB_PAGES_HOST_PACKAGE_PATH: &str = "bin/blob-pages-host";

pub fn default_anytype_directory() -> std::path::PathBuf {
    #[cfg(target_os = "macos")]
    {
        return std::env::var_os("HOME")
            .map(std::path::PathBuf::from)
            .map(|home| home.join("Library/Application Support/anytype"))
            .unwrap_or_default();
    }
    #[cfg(windows)]
    {
        return std::env::var_os("APPDATA")
            .map(std::path::PathBuf::from)
            .map(|path| path.join("anytype"))
            .unwrap_or_default();
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        return std::env::var_os("XDG_CONFIG_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(std::path::PathBuf::from).map(|home| home.join(".config")))
            .map(|path| path.join("anytype"))
            .unwrap_or_default();
    }
}

pub fn default_app_directory() -> std::path::PathBuf {
    #[cfg(target_os = "macos")]
    {
        return std::env::var_os("HOME")
            .map(std::path::PathBuf::from)
            .map(|home| home.join("Applications/BlobUI"))
            .unwrap_or_default();
    }
    #[cfg(windows)]
    {
        return std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .map(|path| path.join("Programs").join("BlobUI"))
            .unwrap_or_default();
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        return std::env::var_os("HOME")
            .map(std::path::PathBuf::from)
            .map(|home| home.join(".local/share/BlobUI"))
            .unwrap_or_default();
    }
}

pub fn updater_preferences_path() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    {
        return std::env::var_os("HOME")
            .map(std::path::PathBuf::from)
            .map(|home| home.join("Library/Application Support/BlobUI/updater.json"));
    }
    #[cfg(windows)]
    {
        return std::env::var_os("APPDATA")
            .map(std::path::PathBuf::from)
            .map(|path| path.join("BlobUI/updater.json"));
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        return std::env::var_os("XDG_CONFIG_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(std::path::PathBuf::from).map(|home| home.join(".config")))
            .map(|path| path.join("BlobUI/updater.json"));
    }
}
