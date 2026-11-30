use super::{AutostartMode, RegistrySnapshot};
use std::{fs, path::PathBuf, process::Command};

const LABEL: &str = "io.blobui.settings";

fn plist_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or("The macOS home folder is unavailable.")?;
    Ok(home
        .join("Library/LaunchAgents")
        .join(format!("{LABEL}.plist")))
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn plist(mode: AutostartMode) -> Result<String, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("Could not locate the BlobUI Settings executable: {error}"))?;
    let executable = xml_escape(&executable.to_string_lossy());
    let background = if mode == AutostartMode::Background {
        "        <string>--background</string>\n"
    } else {
        ""
    };
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{executable}</string>
{background}    </array>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
</dict>
</plist>
"#
    ))
}

fn domain() -> String {
    format!("gui/{}", unsafe { libc::getuid() })
}

fn bootout(path: &PathBuf) {
    let domain = domain();
    let target = format!("{domain}/{LABEL}");
    let plist = path.as_os_str().to_string_lossy().into_owned();
    let _ = Command::new("launchctl")
        .arg("bootout")
        .arg(&target)
        .status();
    let _ = Command::new("launchctl")
        .arg("bootout")
        .arg(&domain)
        .arg(&plist)
        .status();
}

fn bootstrap(path: &PathBuf) -> Result<(), String> {
    let domain = domain();
    let plist = path.as_os_str().to_string_lossy().into_owned();
    let output = Command::new("launchctl")
        .arg("bootstrap")
        .arg(&domain)
        .arg(&plist)
        .output()
        .map_err(|error| format!("macOS could not register the login item: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "macOS could not register the login item: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

pub fn snapshot() -> Result<RegistrySnapshot, String> {
    let path = plist_path()?;
    match fs::read(&path) {
        Ok(bytes) => Ok(RegistrySnapshot(Some((1, bytes)))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(RegistrySnapshot(None)),
        Err(error) => Err(format!("Could not read the macOS login item: {error}")),
    }
}

pub fn restore(value: &RegistrySnapshot) -> Result<(), String> {
    let path = plist_path()?;
    match &value.0 {
        Some((_, bytes)) => {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("Could not prepare macOS login items: {error}"))?;
            }
            fs::write(&path, bytes)
                .map_err(|error| format!("Could not restore the macOS login item: {error}"))?;
            bootout(&path);
            bootstrap(&path)
        }
        None => {
            bootout(&path);
            match fs::remove_file(&path) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(format!("Could not remove the macOS login item: {error}")),
            }
        }
    }
}

pub fn get_mode() -> Result<AutostartMode, String> {
    let path = plist_path()?;
    match fs::read_to_string(&path) {
        Ok(contents) => Ok(if contents.contains("<string>--background</string>") {
            AutostartMode::Background
        } else {
            AutostartMode::Normal
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(AutostartMode::Disabled),
        Err(error) => Err(format!("Could not read the macOS login item: {error}")),
    }
}

pub fn set_mode(mode: AutostartMode) -> Result<AutostartMode, String> {
    let path = plist_path()?;
    bootout(&path);
    if mode == AutostartMode::Disabled {
        return match fs::remove_file(&path) {
            Ok(()) => Ok(mode),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(mode),
            Err(error) => Err(format!("Could not remove the macOS login item: {error}")),
        };
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not prepare macOS login items: {error}"))?;
    }
    fs::write(&path, plist(mode)?)
        .map_err(|error| format!("Could not write the macOS login item: {error}"))?;
    bootstrap(&path)?;
    Ok(mode)
}
