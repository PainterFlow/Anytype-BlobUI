(() => {
  const api = typeof browser !== "undefined" ? browser : chrome;
  const promiseApi = typeof browser !== "undefined" && api === browser;
  const HOST_NAME = "com.blobui.blobpages";

  function browserFamily() {
    const userAgent = navigator.userAgent || "";
    if (/Firefox\//i.test(userAgent)) return "firefox";
    if (/Edg\//i.test(userAgent)) return "edge";
    if (/OPR\//i.test(userAgent)) return "opera";
    if (/Brave/i.test(userAgent)) return "brave";
    return "chromium";
  }

  function sendNativeMessage(message) {
    if (promiseApi) {
      return api.runtime.sendNativeMessage(HOST_NAME, message).then(
        response => response || { ok: false, error: "The Blob-Pages host returned no response." },
        error => ({ ok: false, error: String(error && error.message || error) }),
      );
    }
    return new Promise(resolve => {
      try {
        api.runtime.sendNativeMessage(HOST_NAME, message, response => {
          const error = api.runtime.lastError;
          resolve(error
            ? { ok: false, error: String(error.message || error) }
            : response || { ok: false, error: "The Blob-Pages host returned no response." });
        });
      } catch (error) {
        resolve({ ok: false, error: String(error && error.message || error) });
      }
    });
  }

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.blobPages !== true) return false;
    const manifest = api.runtime.getManifest();
    const base = {
      browser: browserFamily(),
      extensionVersion: manifest.version,
    };
    let request = null;
    if (message.type === "get-settings") {
      request = {
        ...base,
        command: "get_settings",
        prefersDark: message.prefersDark === true,
      };
    } else if (message.type === "save-preferences") {
      request = {
        ...base,
        command: "save_preferences",
        preferences: message.preferences && typeof message.preferences === "object" ? message.preferences : {},
      };
    } else if (message.type === "save-overrides") {
      request = {
        ...base,
        command: "save_preferences",
        preferences: message.overrides && typeof message.overrides === "object" ? message.overrides : {},
      };
    } else if (message.type === "sync-settings") {
      request = {
        ...base,
        command: "sync_settings",
        prefersDark: message.prefersDark === true,
      };
    } else if (message.type === "ping") {
      request = { ...base, command: "ping" };
    }
    if (!request) return false;
    sendNativeMessage(request).then(sendResponse);
    return true;
  });
})();
