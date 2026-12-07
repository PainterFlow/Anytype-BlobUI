(() => {
  if (window.__blobPagesContentScript) return;
  window.__blobPagesContentScript = true;

  const api = typeof browser !== "undefined" ? browser : chrome;
  const promiseApi = typeof browser !== "undefined" && api === browser;
  const CACHE_KEY = "blobPagesSettingsCacheV2";
  const CACHE_FORMAT_VERSION = 2;
  const THEME_STYLE_ID = "blob-pages-theme-css";
  const BLOB_ICON = `
    <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="6.2" cy="6.3" r="2.15" fill="currentColor" stroke="none" opacity="0.82"></circle>
      <circle cx="13.8" cy="6.3" r="2.15" fill="currentColor" stroke="none" opacity="0.82"></circle>
      <path d="M4.8 10.2c.7 3.7 2.8 5.5 5.2 5.5s4.5-1.8 5.2-5.5"></path>
    </svg>`;

  let initialized = false;
  let active = false;
  let currentSettings = null;
  let committedSettings = null;
  let themeStyle = null;
  let pageObserver = null;
  let headObserver = null;
  let syncQueued = false;
  let featuredCleanupActive = false;
  let button = null;
  let menuWrap = null;
  let menu = null;
  let menuCloseTimer = 0;
  let fontTimer = 0;
  let fontSaveDirty = false;
  let statusTimer = 0;
  let saveNeeded = false;
  let saveInFlight = false;
  let pageRejected = false;

  function anytypePublicationUrl() {
    try {
      const url = new URL(window.location.href);
      const contentType = String(document.contentType || "").toLowerCase();
      return url.protocol === "https:"
        && url.hostname.toLowerCase() === "any.coop"
        && url.pathname.length > 1
        && (!contentType || contentType === "text/html");
    } catch {
      return false;
    }
  }

  function documentShowsError() {
    const contentType = String(document.contentType || "").toLowerCase();
    if (contentType && contentType !== "text/html") return true;
    if (!document.querySelector("main")) return true;
    const text = (document.body?.textContent || "").trim().toLowerCase();
    return /^404 page not found/.test(text);
  }

  function sendMessage(message) {
    const payload = { blobPages: true, ...message };
    if (promiseApi) {
      return api.runtime.sendMessage(payload).then(
        response => response || { ok: false, error: "The extension returned no response." },
        error => ({ ok: false, error: String(error && error.message || error) }),
      );
    }
    return new Promise(resolve => {
      try {
        api.runtime.sendMessage(payload, response => {
          const error = api.runtime.lastError;
          resolve(error
            ? { ok: false, error: String(error.message || error) }
            : response || { ok: false, error: "The extension returned no response." });
        });
      } catch (error) {
        resolve({ ok: false, error: String(error && error.message || error) });
      }
    });
  }

  function storageGet(key) {
    if (promiseApi) return api.storage.local.get(key).catch(() => ({}));
    return new Promise(resolve => {
      try {
        api.storage.local.get(key, value => resolve(value || {}));
      } catch {
        resolve({});
      }
    });
  }

  function storageSet(value) {
    if (promiseApi) return api.storage.local.set(value).catch(() => {});
    return new Promise(resolve => {
      try {
        api.storage.local.set(value, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  function cloneSettings(settings) {
    return settings && typeof settings === "object"
      ? JSON.parse(JSON.stringify(settings))
      : null;
  }

  function normalizeResponse(response) {
    if (!response || typeof response !== "object") return response;
    const normalized = { ...response };
    if (!normalized.preferences && normalized.overrides && typeof normalized.overrides === "object") {
      normalized.preferences = normalized.overrides;
    }
    if (!normalized.preferences || typeof normalized.preferences !== "object") {
      normalized.preferences = { themeMode: null, fontFamily: null };
    }
    if (typeof normalized.syncSettings !== "boolean") normalized.syncSettings = true;
    return normalized;
  }

  function cacheResponse(response) {
    return storageSet({
      [CACHE_KEY]: {
        formatVersion: CACHE_FORMAT_VERSION,
        savedAt: Date.now(),
        response: cloneSettings(response),
      },
    });
  }

  function registerStorageListener() {
    const onChanged = api.storage && api.storage.onChanged;
    if (!onChanged || typeof onChanged.addListener !== "function") return;
    onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes || !changes[CACHE_KEY]) return;
      const response = changes[CACHE_KEY].newValue?.response;
      if (response && response.ok === true) applySettings(response, { committed: true });
    });
  }

  function fontList(family, fallback) {
    const cleaned = String(family || "").trim();
    if (!cleaned) return fallback;
    return `${JSON.stringify(cleaned)}, ${fallback}`;
  }

  function prioritizeCustomProperties(css) {
    return String(css || "").replace(
      /(--[A-Za-z0-9_-]+\s*:\s*)([^;{}]+?)(\s*(?:;|}))/g,
      (match, name, value, ending) => {
        if (/!important\s*$/i.test(value)) return match;
        return `${name}${value.trimEnd()} !important${ending}`;
      },
    );
  }

  function styleElement() {
    if (themeStyle) return themeStyle;
    themeStyle = document.getElementById(THEME_STYLE_ID);
    if (!themeStyle) {
      themeStyle = document.createElement("style");
      themeStyle.id = THEME_STYLE_ID;
    }
    return themeStyle;
  }

  function moveThemeStyleToEnd() {
    if (!themeStyle || !document.head) return;
    if (!themeStyle.isConnected) document.head.appendChild(themeStyle);
    if (document.head.lastElementChild !== themeStyle) document.head.appendChild(themeStyle);
  }

  function watchHead() {
    if (headObserver || !document.documentElement) return;
    headObserver = new MutationObserver(moveThemeStyleToEnd);
    headObserver.observe(document.documentElement, { childList: true, subtree: true });
    moveThemeStyleToEnd();
  }

  function ensureButton() {
    if (!active || !currentSettings) return;
    const container = document.querySelector(".header .side.right");
    if (!container) return;
    if (button && button.isConnected) return;
    button = document.createElement("button");
    button.type = "button";
    button.className = "icon blob-pages-button withBackground";
    button.setAttribute("aria-label", "Blob-Pages settings");
    button.title = "Blob-Pages settings";
    button.innerHTML = BLOB_ICON;
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      toggleMenu();
    });
    container.insertBefore(button, container.firstChild);
  }

  function preferences() {
    const source = currentSettings?.preferences && typeof currentSettings.preferences === "object"
      ? currentSettings.preferences
      : {};
    return {
      themeMode: typeof source.themeMode === "string" ? source.themeMode : null,
      fontFamily: typeof source.fontFamily === "string" ? source.fontFamily : null,
    };
  }

  function syncingEnabled() {
    return currentSettings?.syncSettings !== false;
  }

  function setMenuStatus(message, error = false, transient = false) {
    if (!menu) return;
    window.clearTimeout(statusTimer);
    statusTimer = 0;
    const status = menu.querySelector(".blob-pages-menu-note");
    if (!status) return;
    status.textContent = message || "";
    status.hidden = !message;
    status.classList.toggle("error", !!error);
    if (transient && message) {
      statusTimer = window.setTimeout(() => {
        statusTimer = 0;
        syncMenuValues();
      }, 1600);
    }
  }

  function syncMenuValues() {
    if (!menu || !currentSettings) return;
    const synced = syncingEnabled();
    const dark = currentSettings.effective && currentSettings.effective.themeMode !== "light";
    const switchInput = menu.querySelector(".blob-pages-theme-input");
    const themeRow = menu.querySelector(".blob-pages-theme-setting");
    const input = menu.querySelector(".blob-pages-font-input");
    if (switchInput) {
      switchInput.checked = dark;
      switchInput.disabled = false;
      switchInput.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    }
    themeRow?.classList.remove("blob-pages-disabled");
    if (input) {
      input.disabled = false;
      input.placeholder = synced ? "Synced from BlobUI" : "Anytype default";
      if (document.activeElement !== input) {
        input.value = preferences().fontFamily || "";
      }
    }
    const status = menu.querySelector(".blob-pages-menu-note");
    if (status && !statusTimer) {
      status.textContent = synced ? "Synced from BlobUI" : "";
      status.hidden = !synced;
      status.classList.remove("error");
    }
  }

  function positionMenu() {
    if (!button || !menu) return;
    const rect = button.getBoundingClientRect();
    const width = menu.offsetWidth || 224;
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.left = `${rect.right - width}px`;
  }

  function closeMenu(restoreFocus = false) {
    if (!menuWrap || menuWrap.style.display === "none") return;
    window.clearTimeout(menuCloseTimer);
    button?.classList.remove("hover");
    menuWrap.classList.remove("show");
    menuCloseTimer = window.setTimeout(() => {
      if (menuWrap) menuWrap.style.display = "none";
    }, 200);
    if (restoreFocus) button?.focus();
  }

  function openMenu() {
    createMenu();
    if (!menuWrap || !menu || !button) return;
    window.clearTimeout(menuCloseTimer);
    syncMenuValues();
    menuWrap.style.display = "block";
    positionMenu();
    requestAnimationFrame(() => {
      button?.classList.add("hover");
      menuWrap?.classList.add("show");
    });
  }

  function toggleMenu() {
    if (menuWrap && menuWrap.style.display !== "none") closeMenu();
    else openMenu();
  }

  function previewPreferences(patch) {
    if (!currentSettings) return;
    const preview = cloneSettings(currentSettings);
    preview.preferences = { ...preferences(), ...patch };
    preview.effective = {
      ...(preview.effective && typeof preview.effective === "object" ? preview.effective : {}),
      themeMode: preview.preferences.themeMode
        || (syncingEnabled() && typeof preview.effective?.themeMode === "string" ? preview.effective.themeMode : "dark"),
      fontFamily: preview.preferences.fontFamily
        || (syncingEnabled() && typeof preview.effective?.fontFamily === "string" ? preview.effective.fontFamily : null),
      codeFontFamily: syncingEnabled() && typeof preview.effective?.codeFontFamily === "string"
        ? preview.effective.codeFontFamily
        : null,
    };
    applySettings(preview);
  }

  function queuePreferenceSave() {
    if (!currentSettings) return;
    saveNeeded = true;
    if (saveInFlight) return;
    saveInFlight = true;
    (async () => {
      while (saveNeeded) {
        saveNeeded = false;
        setMenuStatus("Saving…");
        const response = normalizeResponse(await sendMessage({
          type: "save-preferences",
          preferences: preferences(),
        }));
        if (response && response.ok === true) {
          applySettings(response, { committed: true });
          void cacheResponse(response);
          setMenuStatus("Saved", false, true);
        } else {
          if (committedSettings) applySettings(committedSettings);
          setMenuStatus(response && response.error ? String(response.error) : "Could not save Blob-Pages settings.", true);
          break;
        }
      }
      saveInFlight = false;
    })();
  }

  function saveFontNow(input) {
    window.clearTimeout(fontTimer);
    if (!fontSaveDirty || !currentSettings) return;
    fontSaveDirty = false;
    input.value = input.value.trim();
    queuePreferenceSave();
  }

  function createMenu() {
    if (menuWrap && menuWrap.isConnected) return;
    if (!document.body) return;
    let menus = document.querySelector(".menus");
    if (!menus) {
      menus = document.createElement("div");
      menus.className = "menus";
      document.body.insertBefore(menus, document.body.firstChild);
    }
    menuWrap = document.createElement("div");
    menuWrap.id = "menu-blob-pages";
    menuWrap.className = "menuWrap blob-pages-menu-wrap";
    menuWrap.style.display = "none";
    menuWrap.innerHTML = `
      <div class="menu vertical blob-pages-menu" role="dialog" aria-label="Blob-Pages settings">
        <div class="content">
          <div class="sectionName blob-pages-menu-title">Blob-Pages</div>
          <div class="item blob-pages-setting blob-pages-theme-setting">
            <span class="name">Dark mode</span>
            <label class="blob-pages-switch">
              <input class="blob-pages-theme-input" type="checkbox" role="switch">
              <span class="blob-pages-switch-track" aria-hidden="true"></span>
            </label>
          </div>
          <div class="item blob-pages-setting blob-pages-font-setting">
            <label class="blob-pages-font-field">
              <span class="name">Text font</span>
              <input class="blob-pages-font-input" type="text" maxlength="120" spellcheck="false" autocomplete="off">
            </label>
          </div>
          <div class="sectionName blob-pages-menu-note" role="status" aria-live="polite" hidden></div>
        </div>
      </div>
      <div class="dimmer" aria-hidden="true"></div>`;
    menus.appendChild(menuWrap);
    menu = menuWrap.querySelector(".blob-pages-menu");

    menuWrap.querySelector(".dimmer").addEventListener("click", () => closeMenu());
    const switchInput = menu.querySelector(".blob-pages-theme-input");
    const themeRow = menu.querySelector(".blob-pages-theme-setting");
    switchInput.addEventListener("change", () => {
      if (!currentSettings) return;
      previewPreferences({ themeMode: switchInput.checked ? "dark" : "light" });
      queuePreferenceSave();
    });
    themeRow.addEventListener("click", event => {
      if (event.target.closest(".blob-pages-switch")) return;
      switchInput.click();
    });

    const input = menu.querySelector(".blob-pages-font-input");
    input.addEventListener("input", () => {
      if (!currentSettings) return;
      previewPreferences({ fontFamily: input.value.trim() || null });
      fontSaveDirty = true;
      window.clearTimeout(fontTimer);
      fontTimer = window.setTimeout(() => saveFontNow(input), 650);
    });
    input.addEventListener("blur", () => saveFontNow(input));
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        saveFontNow(input);
      }
    });
  }

  function cleanupFeaturedRelations() {
    if (featuredCleanupActive) return;
    featuredCleanupActive = true;
    try {
      for (const wrap of document.querySelectorAll(".blockFeatured .wrap")) {
        const cells = Array.from(wrap.children).filter(child => child.classList && child.classList.contains("cell"));
        if (!cells.length) continue;
        for (const cell of cells) {
          cell.classList.toggle("blob-pages-empty-property", cell.classList.contains("isEmpty"));
          cell.classList.remove("blob-pages-hide-bullet");
        }
        const visible = cells.filter(cell => !cell.classList.contains("blob-pages-empty-property"));
        const block = wrap.closest(".blockFeatured");
        if (block) block.classList.toggle("blob-pages-all-empty", visible.length === 0);
        if (visible.length) visible[visible.length - 1].classList.add("blob-pages-hide-bullet");
      }
    } finally {
      featuredCleanupActive = false;
    }
  }

  function queuePageSync() {
    if (syncQueued) return;
    syncQueued = true;
    const run = () => {
      syncQueued = false;
      ensureButton();
      cleanupFeaturedRelations();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  function watchPage() {
    if (pageObserver || !document.documentElement) return;
    pageObserver = new MutationObserver(queuePageSync);
    pageObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && menuWrap && menuWrap.style.display !== "none") {
        event.stopPropagation();
        closeMenu(true);
      }
    }, true);
    queuePageSync();
  }

  function removePresentation() {
    active = false;
    currentSettings = null;
    document.documentElement.classList.remove(
      "blob-pages-theme",
      "blob-pages-dark",
      "blob-pages-light",
      "blob-pages-synced",
      "themeDark",
    );
    document.documentElement.style.removeProperty("color-scheme");
    document.documentElement.style.removeProperty("--blob-pages-font-family");
    document.documentElement.style.removeProperty("--blob-pages-code-font");
    themeStyle?.remove();
    button?.remove();
    menuWrap?.remove();
    button = null;
    menuWrap = null;
    menu = null;
  }

  function applySettings(response, options = {}) {
    if (pageRejected) return;
    response = normalizeResponse(response);
    if (!response || response.ok !== true) return;
    if (response.enabled !== true) {
      removePresentation();
      return;
    }
    active = true;
    currentSettings = response;
    if (options.committed === true) committedSettings = cloneSettings(response);

    const effective = response.effective && typeof response.effective === "object" ? response.effective : {};
    const dark = effective.themeMode !== "light";
    document.documentElement.classList.add("blob-pages-theme");
    document.documentElement.classList.toggle("blob-pages-dark", dark);
    document.documentElement.classList.toggle("blob-pages-light", !dark);
    document.documentElement.classList.toggle("blob-pages-synced", syncingEnabled());
    document.documentElement.classList.toggle("themeDark", dark);
    document.documentElement.style.setProperty("color-scheme", dark ? "dark" : "light");
    if (typeof effective.fontFamily === "string" && effective.fontFamily.trim()) {
      document.documentElement.style.setProperty("--blob-pages-font-family", fontList(effective.fontFamily, "Inter"));
    } else {
      document.documentElement.style.removeProperty("--blob-pages-font-family");
    }
    if (typeof effective.codeFontFamily === "string" && effective.codeFontFamily.trim()) {
      document.documentElement.style.setProperty("--blob-pages-code-font", fontList(effective.codeFontFamily, "Plex"));
    } else {
      document.documentElement.style.removeProperty("--blob-pages-code-font");
    }

    const style = styleElement();
    style.textContent = prioritizeCustomProperties(typeof response.themeCss === "string" ? response.themeCss : "");
    moveThemeStyleToEnd();
    watchHead();
    watchPage();
    queuePageSync();
    syncMenuValues();
  }

  async function initialize() {
    if (initialized) return;
    initialized = true;
    registerStorageListener();
    const cached = await storageGet(CACHE_KEY);
    const cache = cached && cached[CACHE_KEY];
    if (cache?.formatVersion === CACHE_FORMAT_VERSION && cache.response?.ok === true) {
      applySettings(cache.response, { committed: true });
    }
    const response = normalizeResponse(await sendMessage({
      type: "get-settings",
      prefersDark: window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches,
    }));
    if (response && response.ok === true) {
      applySettings(response, { committed: true });
      void cacheResponse(response);
    }
  }

  function detectAndInitialize() {
    if (!anytypePublicationUrl()) return;
    initialize();
  }

  detectAndInitialize();
  document.addEventListener("DOMContentLoaded", () => {
    if (!anytypePublicationUrl() || documentShowsError()) {
      pageRejected = true;
      removePresentation();
      return;
    }
    detectAndInitialize();
    queuePageSync();
  }, { once: true });
})();
