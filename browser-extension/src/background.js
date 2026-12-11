(() => {
  const api = typeof browser !== "undefined" ? browser : chrome;
  const promiseApi = typeof browser !== "undefined" && api === browser;
  const HOST_NAME = "com.blobui.blobpages";
  const SYNC_ALARM = "blob-pages-bookmark-sync";
  const SYNC_PERIOD_MINUTES = 5;
  let syncPromise = null;
  let syncQueued = false;
  let profilePromise;
  const PROFILE_KEY = "blobPages.bookmarkProfileId.v1";
  const BROWSER_PREFERENCES_KEY = "blobPages.browserPreferences.v1";
  const WARNING_SESSION_KEY = "blobPages.permissionWarnings.v1";
  let preferenceQueue = Promise.resolve();
  let warningQueue = Promise.resolve();
  let versionReport = null;
  let warnedInMemory = {};

  function newId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function localStorageCall(method, arg) {
    if (promiseApi) return api.storage.local[method](arg);
    return new Promise((resolve, reject) => {
      api.storage.local[method](arg, result => {
        const error = api.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve(result);
      });
    });
  }

  function bookmarkProfile() {
    if (!profilePromise) {
      profilePromise = (async () => {
        const stored = (await localStorageCall("get", PROFILE_KEY))?.[PROFILE_KEY];
        if (typeof stored === "string" && /^[a-f0-9]{32}$/.test(stored)) return stored;
        const created = newId();
        await localStorageCall("set", { [PROFILE_KEY]: created });
        return created;
      })().catch(error => {
        profilePromise = null;
        throw error;
      });
    }
    return profilePromise;
  }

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

  const usesFirefoxConsent = !!api.runtime.getManifest().browser_specific_settings?.gecko?.data_collection_permissions;

  async function firefoxGrants() {
    try {
      const grants = (await api.permissions.getAll()).data_collection;
      return Array.isArray(grants) ? grants : null;
    } catch {
      return null;
    }
  }

  async function consentAllows(category) {
    return !usesFirefoxConsent || (await firefoxGrants())?.includes(category) === true;
  }

  function checkPermissionWarnings(checkBookmarks = true, resetSettings = false) {
    if (!usesFirefoxConsent) return;
    warningQueue = warningQueue.then(async () => {
      const grants = await firefoxGrants();
      if (!grants) return;
      // Gecko may unload its background page while the extension is still running.
      const session = api.storage.session;
      const checked = session ? (await session.get(WARNING_SESSION_KEY))?.[WARNING_SESSION_KEY] || {} : warnedInMemory;
      if (resetSettings) {
        const next = { ...checked, settings: false };
        if (session) await session.set({ [WARNING_SESSION_KEY]: next });
        else warnedInMemory = next;
        return;
      }
      const settingsSharingMissing = !checked.settings && !grants.includes("technicalAndInteraction");
      const bookmarkSharingMissing = checkBookmarks && !checked.bookmarks && !grants.includes("bookmarksInfo");
      if (!settingsSharingMissing && !bookmarkSharingMissing) return;
      // A local operational notice only; do not attach client metadata, settings, or bookmarks.
      const reply = await sendNativeMessage({ command: "permission_warnings", settingsSharingMissing, bookmarkSharingMissing });
      if (reply?.ok !== true) return;
      const next = {
        settings: checked.settings || (settingsSharingMissing && reply.enabled === true),
        bookmarks: checked.bookmarks || bookmarkSharingMissing,
      };
      if (session) await session.set({ [WARNING_SESSION_KEY]: next });
      else warnedInMemory = next;
    }).catch(() => {});
    return warningQueue;
  }

  function serializePreferences(action) {
    const task = preferenceQueue.then(action);
    preferenceQueue = task.catch(() => {});
    return task;
  }

  async function browserPreferences() {
    const saved = (await localStorageCall("get", BROWSER_PREFERENCES_KEY))?.[BROWSER_PREFERENCES_KEY];
    return Number.isSafeInteger(saved?.revision) && saved.preferences && typeof saved.preferences === "object"
      ? saved : { revision: 0, preferences: {} };
  }

  function canSaveAccent(value) {
    return /^(default|blob pink|grey|yellow|amber|red|pink|purple|blue|sky|teal|green)$/i.test(value)
      || (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value) && !/^#(?:fff|ffffff)$/i.test(value))
      || /^rgba?\([\d.,%\s/+\-]+\)$/i.test(value)
      || /^var\(--color-(?:system-accent-100|grey|yellow|amber, var\(--color-orange\)|red|pink|purple|blue|sky, var\(--color-ice\)|teal|green, var\(--color-lime\))\)$/.test(value);
  }

  function preferencePatch(source) {
    const patch = {};
    if (!source || typeof source !== "object") return patch;
    if (source.themeMode === "light" || source.themeMode === "dark") patch.themeMode = source.themeMode;
    if (typeof source.hideAnytypeWatermark === "boolean") patch.hideAnytypeWatermark = source.hideAnytypeWatermark;
    for (const [key, limit] of [["fontFamily", 120], ["accentColor", 128]]) {
      if (source[key] === null) patch[key] = null;
      else if (typeof source[key] === "string" && source[key].length <= limit && !/[;{}<>\x00-\x1f]/.test(source[key])) {
        const text = source[key].trim();
        if (key !== "accentColor" || !text || canSaveAccent(text)) patch[key] = text || null;
      }
    }
    return patch;
  }

  function saveBrowserPreferences(source) {
    return serializePreferences(async () => {
      const patch = preferencePatch(source);
      if (!Object.keys(patch).length) return { ok: false, error: "No valid theme preference to save." };
      const previous = await browserPreferences();
      const saved = { revision: previous.revision + 1, preferences: { ...previous.preferences, ...patch } };
      await localStorageCall("set", { [BROWSER_PREFERENCES_KEY]: saved });
      if (!await consentAllows("technicalAndInteraction")) return { ok: true, localOnly: true, browserPreferences: saved };
      const result = await sendNativeMessage({ ...extensionBase(), command: "save_preferences", preferences: patch });
      return result?.ok === true ? { ...result, browserPreferences: saved }
        : { ok: true, localOnly: true, browserPreferences: saved, desktopError: result?.error };
    });
  }

  async function copyExplicitBrowserPreferences() {
    const { preferences } = await browserPreferences();
    if (Object.keys(preferences).length && await consentAllows("technicalAndInteraction")) {
      return sendNativeMessage({ ...extensionBase(), command: "save_preferences", preferences });
    }
    return null;
  }

  function extensionBase(includeTechnical = true) {
    if (!includeTechnical) return {};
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

  function flattenBookmarks(nodes, output = [], presentIds = null) {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (presentIds && node && node.id) presentIds.push(String(node.id));
      const url = webUrl(node && node.url);
      if (node && node.id && url) {
        output.push({ id: String(node.id), title: String(node.title || url), url });
      }
      if (node && node.children) flattenBookmarks(node.children, output, presentIds);
    }
    return output;
  }

  // Mirror of the host's match_url: ignore only well-known tracking parameters
  // so meaningful query strings like ?id=100 keep distinguishing pages.
  const TRACKING_PARAMETERS = new Set([
    "fbclid", "gclid", "dclid", "gclsrc", "gbraid", "wbraid", "msclkid", "twclid", "ttclid",
    "li_fat_id", "mc_cid", "mc_eid", "igshid", "yclid", "vero_id", "wickedid",
    "_ga", "_gl", "_ke", "spm", "scm",
  ]);

  function isTrackingParameter(name) {
    const lower = String(name || "").toLowerCase();
    return lower.startsWith("utm_") || TRACKING_PARAMETERS.has(lower);
  }

  function comparableUrl(value) {
    const web = webUrl(value);
    if (!web) return null;
    const url = new URL(web);
    const query = url.search.startsWith("?") ? url.search.slice(1) : url.search;
    const kept = query.split("&").filter(pair => pair && !isTrackingParameter(pair.split("=")[0])).join("&");
    url.search = kept;
    url.hash = "";
    const trimmedPath = url.pathname.replace(/\/+$/, "") || "/";
    if (trimmedPath !== url.pathname) url.pathname = trimmedPath;
    const key = url.port ? url.href : url.href.slice(url.href.indexOf("://") + 3);
    return key.replace(/\/+$/, "");
  }

  async function applyBrowserMutation(mutation, linkedIds) {
    try {
      if (mutation.operation === "delete" && mutation.browserId) {
        const id = String(mutation.browserId);
        const tree = await callBookmarks("getTree");
        const presentIds = [];
        const target = flattenBookmarks(tree, [], presentIds).find(bookmark => bookmark.id === id);
        if (!Array.isArray(tree) || tree.length === 0) throw new Error("Could not verify the browser bookmark tree.");
        if (!presentIds.includes(id)) return { key: mutation.key, ok: true, browserId: id };
        // Never remove folders, non-web entries, or a bookmark changed after the sync snapshot.
        if (!target || target.url !== webUrl(mutation.url) || target.title !== mutation.title) {
          throw new Error("Skipped browser deletion because the paired bookmark changed.");
        }
        await callBookmarks("remove", id);
        return { key: mutation.key, ok: true, browserId: id };
      }
      if (mutation.operation === "update" && mutation.browserId) {
        const updated = await callBookmarks("update", String(mutation.browserId), { title: mutation.title, url: mutation.url });
        return { key: mutation.key, ok: true, browserId: String(updated && updated.id || mutation.browserId) };
      }
      if (mutation.operation === "create") {
        const tree = await callBookmarks("getTree");
        const key = comparableUrl(mutation.url);
        if (!Array.isArray(tree) || tree.length === 0 || !key) throw new Error("Could not verify the browser bookmark tree or URL.");
        const matches = flattenBookmarks(tree).filter(bookmark => comparableUrl(bookmark.url) === key);
        const exact = matches.filter(bookmark => bookmark.url === webUrl(mutation.url));
        const candidates = exact.length ? exact : matches;
        if (candidates.length) {
          const [existing] = candidates;
          if (candidates.length !== 1 || linkedIds.has(existing.id)) {
            throw new Error("Skipped bookmark creation because the URL already exists without a unique unlinked match.");
          }
          if (existing.title !== mutation.title || existing.url !== mutation.url) {
            await callBookmarks("update", existing.id, { title: mutation.title, url: mutation.url });
          }
          return { key: mutation.key, ok: true, browserId: existing.id };
        }
        const created = await callBookmarks("create", { title: mutation.title, url: mutation.url });
        if (!created?.id) throw new Error("The browser did not return the new bookmark ID.");
        return { key: mutation.key, ok: true, browserId: String(created.id) };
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
      if (!await consentAllows("bookmarksInfo")) return { ok: false, error: "Allow bookmark sharing in Blob-Pages extension settings first." };
      if (usesFirefoxConsent) {
        const probe = await sendNativeMessage({ command: "bookmark_sync_status" });
        if (probe?.ok === false && probe.error === "Unsupported Blob-Pages host command.") {
          return { ok: false, error: "Update the BlobUI desktop native host to use Firefox bookmark sync." };
        }
        if (probe?.ok !== true || probe.bookmarkSyncEnabled !== true) return probe;
      }
      const base = { browserPermission: bookmarkPermissionAvailable(), bookmarkProfileId: await bookmarkProfile(), bookmarkSyncId: newId() };
      if (!await consentAllows("bookmarksInfo")) return { ok: false, error: "Bookmark sharing is disabled." };
      let browserBookmarks = [];
      let browserPresentIds;
      if (base.browserPermission) {
        try {
          const tree = await callBookmarks("getTree");
          if (!Array.isArray(tree) || tree.length === 0) throw new Error("Could not read the browser bookmark tree.");
          const ids = [];
          browserBookmarks = flattenBookmarks(tree, [], ids);
          browserPresentIds = ids;
        } catch {
          base.browserPermission = false;
        }
      }
      const metadata = extensionBase(await consentAllows("technicalAndInteraction"));
      if (!await consentAllows("bookmarksInfo")) return { ok: false, error: "Bookmark sharing is disabled." };
      const response = await sendNativeMessage({
        ...metadata,
        ...base,
        command: "sync_bookmarks",
        browserBookmarks,
        browserPresentIds,
      });
      const mutations = response && response.ok === true && Array.isArray(response.browserChanges) ? response.browserChanges : [];
      if (!mutations.length || !base.browserPermission) return response;
      const results = [];
      const linkedIds = new Set(response.linkedBrowserIds || []);
      for (const mutation of mutations.slice(0, 250)) {
        if (!await consentAllows("bookmarksInfo")) return { ok: false, error: "Bookmark sharing is disabled." };
        const result = await applyBrowserMutation(mutation, linkedIds);
        results.push(result);
        if (result.ok && result.browserId) linkedIds.add(result.browserId);
      }
      const completionMetadata = extensionBase(await consentAllows("technicalAndInteraction"));
      if (await consentAllows("bookmarksInfo")) {
        await sendNativeMessage({ ...completionMetadata, ...base,
          command: "complete_bookmark_sync", spaceId: response.spaceId, results });
      }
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

  function reportBrowserVersion({ clearIfDenied = false } = {}) {
    if (versionReport) return clearIfDenied ? versionReport.then(() => reportBrowserVersion({ clearIfDenied })) : versionReport;
    versionReport = (async () => {
      const allowed = await consentAllows("technicalAndInteraction");
      if (allowed || clearIfDenied) await sendNativeMessage({ ...extensionBase(allowed), command: "ping" });
    })().catch(() => {}).finally(() => { versionReport = null; });
    return versionReport;
  }

  function scheduleSynchronization(trigger) {
    void synchronizeBookmarks(trigger).catch(() => {});
  }

  if (api.alarms) {
    api.alarms.create(SYNC_ALARM, { periodInMinutes: SYNC_PERIOD_MINUTES });
    api.alarms.onAlarm.addListener(alarm => {
      if (alarm && alarm.name === SYNC_ALARM) {
        scheduleSynchronization("alarm");
        void reportBrowserVersion();
      }
    });
  }
  if (bookmarkPermissionAvailable()) {
    for (const eventName of ["onCreated", "onChanged", "onRemoved", "onMoved", "onImportEnded"]) {
      api.bookmarks[eventName]?.addListener(() => scheduleSynchronization("browser-bookmarks"));
    }
  }
  api.runtime.onStartup?.addListener(() => {
    scheduleSynchronization("startup");
    void reportBrowserVersion({ clearIfDenied: true });
    void checkPermissionWarnings();
  });
  scheduleSynchronization("extension-start");
  void reportBrowserVersion({ clearIfDenied: true });
  if (usesFirefoxConsent) {
    void checkPermissionWarnings();
    api.runtime.onInstalled?.addListener(({ reason }) => {
      if (reason !== "install") return;
      void (async () => {
        const grants = await firefoxGrants();
        if (grants && !grants.includes("technicalAndInteraction")) await api.runtime.openOptionsPage();
      })().catch(() => {});
    });
    api.permissions?.onRemoved?.addListener(permissions => {
      if (permissions.data_collection?.includes("technicalAndInteraction")) {
        void reportBrowserVersion({ clearIfDenied: true });
        void checkPermissionWarnings(false);
      }
    });
    api.permissions?.onAdded?.addListener(permissions => {
      if (permissions.data_collection?.includes("bookmarksInfo")) scheduleSynchronization("bookmark-consent-granted");
      if (permissions.data_collection?.includes("technicalAndInteraction")) {
        void reportBrowserVersion();
        void checkPermissionWarnings(false, true);
        void serializePreferences(copyExplicitBrowserPreferences).catch(() => {});
      }
    });
  }

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.blobPages !== true || sender?.tab?.incognito) return false;
    if (!["get-settings", "save-preferences", "save-overrides", "sync-settings", "sync-bookmarks", "ping"].includes(message.type)) return false;
    void handleMessage(message).then(sendResponse, error => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  });

  async function handleMessage(message) {
    if (message.type === "sync-bookmarks") return synchronizeBookmarks("manual");
    if (message.type === "save-preferences" || message.type === "save-overrides") {
      return saveBrowserPreferences(message.preferences || message.overrides);
    }
    if (message.type === "sync-settings") {
      return serializePreferences(async () => {
        if (!await consentAllows("technicalAndInteraction")) {
          return { ok: false, error: "Allow settings sharing in Blob-Pages extension settings first." };
        }
        const response = await sendNativeMessage({
          ...extensionBase(), command: "sync_settings", prefersDark: message.prefersDark === true,
        });
        if (response?.ok !== true) return response;
        const restored = await copyExplicitBrowserPreferences();
        return restored?.ok === true ? restored : response;
      });
    }
    const allowTechnical = await consentAllows("technicalAndInteraction");
    const base = extensionBase(allowTechnical);
    let request = null;
    if (message.type === "get-settings") {
      request = {
        ...base,
        command: "get_settings",
        ...(allowTechnical ? { prefersDark: message.prefersDark === true } : {}),
      };
    } else if (message.type === "ping") {
      request = { ...base, command: "ping" };
    }
    const result = await sendNativeMessage(request);
    if (!allowTechnical && result?.enabled === true) void checkPermissionWarnings(false);
    return result;
  }
})();
