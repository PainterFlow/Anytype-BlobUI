const METADATA_COMMANDS = new Set([
  "discover_kanban_views",
  "discover_calendar_colors",
  "discover_codex_spaces",
  "discover_anyblob_types",
  "anyblob_integration_status",
  "blob_pages_integration_status",
  "discover_blob_pages_bookmark_spaces",
]);

// Wraps the Tauri bridge without depending on Settings DOM or page state.
// Callbacks let the application keep its existing logging and connection UI.
export function createNativeService({ tauri, onMetadataError = null, onBookmarkLog = null } = {}) {
  const pendingMetadata = new Set();
  const reportedStructured = new Set();
  const reportedBookmarkLogs = new Set();
  let disposed = false;

  function invoke(name, args) {
    if (disposed) return Promise.reject(new Error("The Settings native service is closed."));
    const api = tauri && tauri.core;
    if (!api || typeof api.invoke !== "function") {
      return Promise.reject(new Error("The settings app bridge is unavailable. Launch BlobUI Settings using blobui-settings.exe."));
    }
    const params = args || {};
    const metadata = METADATA_COMMANDS.has(name);

    let nativeResult;
    try { nativeResult = api.invoke(name, params); }
    catch (error) { nativeResult = Promise.reject(error); }
    let request = Promise.resolve(nativeResult).then(result => {
      if (disposed) throw new Error("The Settings native service is closed.");
      if ((name === "blob_pages_bookmark_log" || name === "web_embeds_log") && Array.isArray(result) && typeof onBookmarkLog === "function") {
        for (const entry of result) {
          if (!entry?.id || typeof entry.message !== "string" || reportedBookmarkLogs.has(entry.id)) continue;
          reportedBookmarkLogs.add(entry.id);
          onBookmarkLog(entry);
        }
      }
      if (metadata && Array.isArray(result?.errors) && typeof onMetadataError === "function") {
        result.errors.forEach(error => {
          const message = String(error.error || error);
          const level = error?.level === "warning" ? "warning" : "error";
          const key = `${level}:${message}`;
          if (reportedStructured.has(key)) return;
          reportedStructured.add(key);
          onMetadataError(message, error, level);
        });
      }
      return result;
    });
    if (metadata) {
      request = request.catch(error => {
        if (error !== null && (typeof error === "object" || typeof error === "function")) throw error;
        throw new Error(String(error));
      });
      pendingMetadata.add(request);
      request.then(
        () => { pendingMetadata.delete(request); },
        error => {
          pendingMetadata.delete(request);
          if (!disposed && typeof onMetadataError === "function") onMetadataError(String(error.message || error), error);
        },
      );
    }
    return request;
  }

  function listen(name, handler) {
    if (disposed) return Promise.resolve(() => {});
    const api = tauri && tauri.event;
    if (!api || typeof api.listen !== "function") return Promise.resolve(() => {});
    return api.listen(name, event => {
      if (!disposed) return handler(event);
    });
  }

  return Object.freeze({
    invoke,
    listen,
    dispose() {
      disposed = true;
      pendingMetadata.clear();
    },
    get metadataPending() { return pendingMetadata; },
  });
}
