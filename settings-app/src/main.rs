#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(windows, target_os = "macos"))]
mod mcp_launcher;

fn main() {
    if std::env::current_exe().ok()
        .and_then(|path| path.file_stem().map(|name| name.to_string_lossy().eq_ignore_ascii_case("blob-pages-host")))
        .unwrap_or(false)
    {
        blobui_settings::blob_pages::run_host_stdio();
        return;
    }

    #[cfg(any(windows, target_os = "macos"))]
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        blobui_mcp::serve_bridge_stdio();
        return;
    }

    #[cfg(any(windows, target_os = "macos"))]
    if let Err(error) = mcp_launcher::ensure_launcher_is_on_path() {
        eprintln!("Could not register the BlobUI MCP launcher: {error}");
    }

    blobui_settings::app_main();
}
