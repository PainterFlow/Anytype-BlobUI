use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

// Blob-Pages writes its rows in a separate native host process.
pub fn started_at() -> i64 {
    static START: std::sync::OnceLock<i64> = std::sync::OnceLock::new();
    *START.get_or_init(|| chrono::Utc::now().timestamp_micros())
}

pub fn current_row(row: &serde_json::Value) -> bool {
    row["atMicros"]
        .as_i64()
        .is_some_and(|at| at >= started_at())
}

pub struct SessionLog {
    latest: PathBuf,
    file: File,
}

impl SessionLog {
    fn open(root: &Path) -> io::Result<Self> {
        let directory = root.join("Logs");
        let latest = directory.join("latest.txt");
        crate::reject_reparse_component(&latest).map_err(io::Error::other)?;
        fs::create_dir_all(directory)?;
        let file = File::create(&latest)?;
        Ok(Self { latest, file })
    }

    fn archive(self) -> io::Result<()> {
        drop(self.file);
        let name = chrono::Local::now()
            .format("%Y-%m-%d_%H-%M-%S%.9f.log")
            .to_string();
        let mut archive = File::create_new(self.latest.with_file_name(name))?;
        io::copy(&mut File::open(self.latest)?, &mut archive)?;
        Ok(())
    }
}

pub type Logs = Mutex<Option<SessionLog>>;

pub fn start() -> Logs {
    started_at();
    let log = crate::resolve_install_directory(&crate::app_data_directory())
        .and_then(|install| crate::settings_root_for_install(&install))
        .and_then(|root| SessionLog::open(&root).map_err(|error| error.to_string()))
        .inspect_err(|error| eprintln!("Could not open Settings log: {error}"))
        .ok();
    Mutex::new(log)
}

#[tauri::command]
pub fn append_settings_log(logs: tauri::State<'_, Logs>, line: String) {
    if let Some(log) = logs.lock().unwrap().as_mut() {
        if let Err(error) = writeln!(log.file, "{line}") {
            eprintln!("Could not write Settings log: {error}");
        }
    }
}

pub fn finish(logs: &Logs) {
    if let Some(log) = logs.lock().unwrap().take() {
        if let Err(error) = log.archive() {
            eprintln!("Could not archive Settings log: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_preserves_latest_until_the_next_launch() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(".test-run")
            .join(format!(
                "logs-{}-{}",
                std::process::id(),
                chrono::Utc::now().timestamp_micros()
            ));
        let mut log = SessionLog::open(&root).unwrap();
        writeln!(log.file, "first session").unwrap();
        log.archive().unwrap();
        let latest = root.join("Logs/latest.txt");
        assert_eq!(fs::read_to_string(&latest).unwrap(), "first session\n");
        drop(SessionLog::open(&root).unwrap());
        assert_eq!(fs::metadata(latest).unwrap().len(), 0);
        let archive = fs::read_dir(root.join("Logs"))
            .unwrap()
            .flatten()
            .find(|file| file.path().extension().unwrap() == "log")
            .unwrap();
        assert_eq!(
            fs::read_to_string(archive.path()).unwrap(),
            "first session\n"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
