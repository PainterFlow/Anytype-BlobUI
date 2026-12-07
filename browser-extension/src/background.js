(() => {
  const api = typeof browser !== "undefined" ? browser : chrome;
  const promiseApi = typeof browser !== "undefined" && api === browser;
  const HOST_NAME = "com.blobui.blobpages";
  const SYNC_ALARM = "blob-pages-bookmark-sync";
  const SYNC_PERIOD_MINUTES = 5;
  let syncPromise = null;
  let syncQueued = false;

  function browserFamily() {
    const userAgent = navigator.userAgent || "";
    if (/Firefox\//i.test(userAgent)) return "firefox";
    if (/Edg\//i.test(userAgent)) return "edge";
    if (/OPR\//i.test(userAgent)) return "opera";
    if (/Brave/i.test(userAgent)) return "brave";
    return "chromium";
  }

  function bookmarkPermissionAvailable() {
    return !!(api.bookmarks && typeof api.bookmarks.getTree === "function");
  }

  function extensionBase() {
    const manifest = api.runtime.getManifest();
    return {
      browser: browserFamily(),
      extensionVersion: manifest.version,
      browserPermission: bookmarkPermissionAvailable(),
    };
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

  function callBookmarks(method, ...args) {
    if (!bookmarkPermissionAvailable() || typeof api.bookmarks[method] !== "function") {
      return Promise.reject(new Error("The browser bookmark permission is unavailable."));
    }
    if (promiseApi) return api.bookmarks[method](...args);
    return new Promise((resolve, reject) => {
      try {
        api.bookmarks[method](...args, result => {
          const error = api.runtime.lastError;
          if (error) reject(new Error(String(error.message || error)));
          else resolve(result);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function webUrl(value) {
    try {
      const url = new URL(String(value || ""));
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
      return url.toString();
    } catch {
      return null;
    }
  }

  function flattenBookmarks(nodes, output = []) {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const url = webUrl(node && node.url);
      if (node && node.id && url) {
        output.push({ id: String(node.id), title: String(node.title || url), url });
      }
      if (node && node.children) flattenBookmarks(node.children, output);
    }
    return output;
  }

  function comparableUrl(value) {
    const url = webUrl(value);
    return url ? url.replace(/\/+$/, "") : String(value || "");
  }

  async function applyBrowserMutation(mutation) {
    try {
      if (mutation.operation === "update" && mutation.browserId) {
        const updated = await callBookmarks("update", String(mutation.browserId), { title: mutation.title, url: mutation.url });
        return { key: mutation.key, ok: true, browserId: String(updated && updated.id || mutation.browserId) };
      }
      if (mutation.operation === "create") {
        const tree = await callBookmarks("getTree");
        const existing = flattenBookmarks(tree).find(bookmark => comparableUrl(bookmark.url) === comparableUrl(mutation.url));
        if (existing) {
          if (existing.title !== mutation.title) await callBookmarks("update", existing.id, { title: mutation.title });
          return { key: mutation.key, ok: true, browserId: existing.id };
        }
        const created = await callBookmarks("create", { title: mutation.title, url: mutation.url });
        return { key: mutation.key, ok: true, browserId: String(created && created.id || "") };
      }
      return { key: mutation.key, ok: false, error: "Unsupported browser bookmark operation." };
    } catch (error) {
      return { key: mutation.key, ok: false, error: String(error && error.message || error) };
    }
  }

  async function synchronizeBookmarks(trigger) {
    if (syncPromise) {
      syncQueued = true;
      return syncPromise;
    }
    syncPromise = (async () => {
      const base = extensionBase();
      let browserBookmarks = [];
      if (base.browserPermission) {
        try {
          browserBookmarks = flattenBookmarks(await callBookmarks("getTree"));
        } catch {
          base.browserPermission = false;
        }
      }
      const response = await sendNativeMessage({
        ...base,
        command: "sync_bookmarks",
        trigger: String(trigger || "automatic"),
        browserBookmarks,
      });
      const mutations = response && response.ok === true && Array.isArray(response.browserChanges) ? response.browserChanges : [];
      if (!mutations.length || !base.browserPermission) return response;
      const results = [];
      for (const mutation of mutations.slice(0, 250)) {
        results.push(await applyBrowserMutation(mutation));
      }
      await sendNativeMessage({ ...extensionBase(), command: "complete_bookmark_sync", results });
      return response;
    })().finally(() => {
      syncPromise = null;
      if (syncQueued) {
        syncQueued = false;
        scheduleSynchronization("queued-bookmark-change");
      }
    });
    return syncPromise;
  }

  function scheduleSynchronization(trigger) {
    void synchronizeBookmarks(trigger).catch(() => {});
  }

  if (api.alarms) {
    api.alarms.create(SYNC_ALARM, { periodInMinutes: SYNC_PERIOD_MINUTES });
    api.alarms.onAlarm.addListener(alarm => {
      if (alarm && alarm.name === SYNC_ALARM) scheduleSynchronization("alarm");
    });
  }
  if (bookmarkPermissionAvailable()) {
    for (const eventName of ["onCreated", "onChanged", "onRemoved", "onMoved", "onImportEnded"]) {
      api.bookmarks[eventName]?.addListener(() => scheduleSynchronization("browser-bookmarks"));
    }
  }
  api.runtime.onStartup?.addListener(() => scheduleSynchronization("startup"));
  scheduleSynchronization("extension-start");

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.blobPages !== true) return false;
    const base = extensionBase();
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
    } else if (message.type === "sync-bookmarks") {
      synchronizeBookmarks("manual").then(sendResponse, error => sendResponse({ ok: false, error: String(error && error.message || error) }));
      return true;
    } else if (message.type === "ping") {
      request = { ...base, command: "ping" };
    }
    if (!request) return false;
    sendNativeMessage(request).then(sendResponse);
    return true;
  });
})();
