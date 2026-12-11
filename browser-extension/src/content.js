(() => {
  if (window.__blobPagesContentScript) return;
  window.__blobPagesContentScript = true;

  const api = typeof browser !== "undefined" ? browser : chrome;
  const promiseApi = typeof browser !== "undefined" && api === browser;
  const CACHE_KEY = "blobPagesSettingsCacheV3";
  const CACHE_FORMAT_VERSION = 3;
  const BROWSER_PREFERENCES_KEY = "blobPages.browserPreferences.v1";
  const THEME_STYLE_ID = "blob-pages-theme-css";
  const WATERMARK_HIDDEN_CLASS = "blob-pages-anytype-watermark-hidden";
  const WATERMARK_CANDIDATE_SELECTOR = 'main footer.footer a[data-event="PublishSiteClick"]';
  const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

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
  const textTimers = { fontFamily: 0, accentColor: 0 };
  const textSaveDirty = { fontFamily: false, accentColor: false };
  let localPreferences = {};
  let localPreferenceRevision = -1;
  const preferenceDrafts = {};
  let syncInFlight = false;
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
      normalized.preferences = { themeMode: null, fontFamily: null, accentColor: null };
    }
    if (!normalized.syncedValues || typeof normalized.syncedValues !== "object") {
      normalized.syncedValues = null;
    }
    if (!["light", "dark", "both"].includes(normalized.themeScope)) normalized.themeScope = "both";
    if (typeof normalized.includeSelections !== "boolean") normalized.includeSelections = true;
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
      if (areaName !== "local" || !changes) return;
      if (acceptBrowserPreferences(changes[BROWSER_PREFERENCES_KEY]?.newValue) && committedSettings) {
        applySettings(committedSettings);
      }
      const response = changes[CACHE_KEY]?.newValue?.response;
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
    const icon = document.createElementNS(SVG_NAMESPACE, "svg");
    icon.setAttribute("viewBox", "0 0 20 20");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "2.9");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    for (const x of ["6.1", "13.9"]) {
      const eye = document.createElementNS(SVG_NAMESPACE, "circle");
      eye.setAttribute("cx", x);
      eye.setAttribute("cy", "6.1");
      eye.setAttribute("r", "2.25");
      eye.setAttribute("fill", "currentColor");
      eye.setAttribute("stroke", "none");
      icon.appendChild(eye);
    }
    const smile = document.createElementNS(SVG_NAMESPACE, "path");
    smile.setAttribute("d", "M5 10.1c.65 3.45 2.25 5.15 5 5.15s4.35-1.7 5-5.15");
    icon.appendChild(smile);
    button.appendChild(icon);
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      toggleMenu();
    });
    container.insertBefore(button, container.firstChild);
  }

  function preferences(settings = currentSettings) {
    const source = settings?.preferences && typeof settings.preferences === "object"
      ? settings.preferences
      : {};
    return {
      themeMode: typeof source.themeMode === "string" ? source.themeMode : null,
      fontFamily: typeof source.fontFamily === "string" ? source.fontFamily : null,
      accentColor: typeof source.accentColor === "string" ? source.accentColor : null,
      hideAnytypeWatermark: source.hideAnytypeWatermark !== false,
    };
  }

  function syncedValues(settings = currentSettings) {
    const source = settings?.syncedValues && typeof settings.syncedValues === "object"
      ? settings.syncedValues
      : {};
    return {
      themeMode: ["light", "dark"].includes(source.themeMode) ? source.themeMode : null,
      fontFamily: typeof source.fontFamily === "string" && source.fontFamily.trim() ? source.fontFamily : null,
      accentColor: typeof source.accentColor === "string" && source.accentColor.trim() ? source.accentColor : null,
      codeFontFamily: typeof source.codeFontFamily === "string" && source.codeFontFamily.trim() ? source.codeFontFamily : null,
    };
  }

  function acceptBrowserPreferences(record) {
    if (!Number.isSafeInteger(record?.revision) || record.revision <= localPreferenceRevision
      || !record.preferences || typeof record.preferences !== "object") return false;
    localPreferenceRevision = record.revision;
    localPreferences = record.preferences;
    return true;
  }

  function localAccent(value) {
    const accent = String(value).trim();
    const name = accent.toLowerCase();
    if (name === "blob pink") return "#DE50DE";
    if (name === "default") return "var(--color-system-accent-100)";
    if (name === "amber") return "var(--color-amber, var(--color-orange))";
    if (name === "sky") return "var(--color-sky, var(--color-ice))";
    if (name === "green") return "var(--color-green, var(--color-lime))";
    if (["grey", "yellow", "red", "pink", "purple", "blue", "teal"].includes(name)) return "var(--color-" + name + ")";
    return safeAccentValue(accent);
  }

  function overlayBrowserPreferences(settings) {
    const explicit = { ...localPreferences };
    for (const [key, draft] of Object.entries(preferenceDrafts)) explicit[key] = draft.value;
    const synced = syncedValues(settings);
    const effective = { ...settings.effective };
    // A cleared override falls back to actual synced values, never the older host override.
    if (Object.hasOwn(explicit, "themeMode")) effective.themeMode = explicit.themeMode ?? synced.themeMode ?? "dark";
    if (Object.hasOwn(explicit, "fontFamily")) effective.fontFamily = explicit.fontFamily ?? synced.fontFamily;
    if (Object.hasOwn(explicit, "accentColor")) {
      effective.accentColor = explicit.accentColor == null ? synced.accentColor
        : (preferenceDrafts.accentColor ? safeAccentValue(explicit.accentColor) : localAccent(explicit.accentColor));
    }
    if (Object.hasOwn(explicit, "hideAnytypeWatermark")) effective.hideAnytypeWatermark = explicit.hideAnytypeWatermark;
    return { ...settings, effective, preferences: { ...settings.preferences, ...explicit } };
  }

  function hidesAnytypeWatermark(settings = currentSettings) {
    const effective = settings?.effective && typeof settings.effective === "object" ? settings.effective : {};
    return typeof effective.hideAnytypeWatermark === "boolean"
      ? effective.hideAnytypeWatermark
      : preferences(settings).hideAnytypeWatermark;
  }

  function setMenuStatus(message, error = false) {
    if (error && message) console.error(`Blob-Pages: ${message}`);
  }

  function syncMenuValues() {
    if (!menu || !currentSettings) return;
    const dark = currentSettings.effective && currentSettings.effective.themeMode !== "light";
    const effective = currentSettings.effective && typeof currentSettings.effective === "object" ? currentSettings.effective : {};
    const switchInput = menu.querySelector(".blob-pages-theme-input");
    const watermarkInput = menu.querySelector(".blob-pages-watermark-input");
    const fontInput = menu.querySelector(".blob-pages-font-input");
    const accentInput = menu.querySelector(".blob-pages-accent-input");
    const syncButton = menu.querySelector(".blob-pages-sync-button");
    if (switchInput) {
      switchInput.checked = dark;
      switchInput.disabled = false;
      switchInput.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    }
    if (watermarkInput) {
      watermarkInput.checked = hidesAnytypeWatermark();
      watermarkInput.disabled = false;
    }
    if (fontInput) {
      fontInput.disabled = false;
      fontInput.placeholder = "Anytype default";
      if (document.activeElement !== fontInput) {
        fontInput.value = typeof effective.fontFamily === "string" ? effective.fontFamily : "";
      }
    }
    if (accentInput) {
      accentInput.disabled = false;
      accentInput.placeholder = "Anytype default";
      if (document.activeElement !== accentInput) {
        accentInput.value = typeof effective.accentColor === "string" ? effective.accentColor : "";
      }
    }
    if (syncButton) {
      syncButton.disabled = syncInFlight;
      syncButton.textContent = syncInFlight ? "Syncing…" : "Sync";
    }
  }

  function positionMenu() {
    if (!button || !menu) return;
    const rect = button.getBoundingClientRect();
    const width = menu.offsetWidth || 240;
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

  function previewPreference(key, value) {
    if (!committedSettings) return;
    preferenceDrafts[key] = { value };
    applySettings(committedSettings);
  }

  async function queuePreferenceSave(key) {
    const draft = preferenceDrafts[key];
    if (!draft) return;
    const response = normalizeResponse(await sendMessage({
      type: "save-preferences",
      preferences: { [key]: draft.value },
    }));
    if (preferenceDrafts[key] === draft) delete preferenceDrafts[key];
    if (response?.ok === true) {
      const { browserPreferences, localOnly, desktopError, ...hostResponse } = response;
      acceptBrowserPreferences(browserPreferences);
      if (!localOnly) {
        applySettings(hostResponse, { committed: true });
        void cacheResponse(hostResponse);
      } else if (committedSettings) {
        applySettings(committedSettings);
        if (desktopError) setMenuStatus(desktopError, true);
      }
    } else {
      if (committedSettings) applySettings(committedSettings);
      setMenuStatus(response?.error || "Could not save Blob-Pages settings.", true);
    }
  }

  function saveTextPreferenceNow(key, input) {
    window.clearTimeout(textTimers[key]);
    textTimers[key] = 0;
    if (!textSaveDirty[key] || !currentSettings) return;
    textSaveDirty[key] = false;
    input.value = input.value.trim();
    void queuePreferenceSave(key);
  }

  function wireTextPreferenceInput(input, key) {
    input.addEventListener("input", () => {
      if (!currentSettings) return;
      previewPreference(key, input.value.trim() || null);
      textSaveDirty[key] = true;
      window.clearTimeout(textTimers[key]);
      textTimers[key] = window.setTimeout(() => saveTextPreferenceNow(key, input), 650);
    });
    input.addEventListener("blur", () => saveTextPreferenceNow(key, input));
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        saveTextPreferenceNow(key, input);
      }
    });
  }

  async function syncSettingsNow() {
    if (!currentSettings || syncInFlight) return;
    syncInFlight = true;
    syncMenuValues();
    setMenuStatus("Syncing…");
    const response = normalizeResponse(await sendMessage({
      type: "sync-settings",
      prefersDark: window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches,
    }));
    syncInFlight = false;
    if (response && response.ok === true) {
      applySettings(response, { committed: true });
      void cacheResponse(response);
      syncMenuValues();
      setMenuStatus("Synced from BlobUI", false, true);
    } else {
      syncMenuValues();
      setMenuStatus(response && response.error ? String(response.error) : "Could not sync BlobUI settings.", true);
    }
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
    const createElement = (tag, className, text) => {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      return element;
    };
    const content = createElement("div", "content");
    content.appendChild(createElement("div", "sectionName blob-pages-menu-title", "Blob-Pages"));
    const addSwitchSetting = (settingClass, label, inputClass, ariaLabel) => {
      const item = createElement("div", `item blob-pages-setting ${settingClass}`);
      item.appendChild(createElement("span", "name", label));
      const switchLabel = createElement("label", "blob-pages-switch");
      const input = createElement("input", inputClass);
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      if (ariaLabel) input.setAttribute("aria-label", ariaLabel);
      switchLabel.append(input, createElement("span", "blob-pages-switch-track"));
      switchLabel.lastElementChild.setAttribute("aria-hidden", "true");
      item.appendChild(switchLabel);
      content.appendChild(item);
    };
    const addTextSetting = (settingClass, label, inputClass, maxLength, ariaLabel) => {
      const item = createElement("div", `item blob-pages-setting ${settingClass}`);
      item.appendChild(createElement("span", "name", label));
      const input = createElement("input", inputClass);
      input.type = "text";
      input.maxLength = maxLength;
      input.spellcheck = false;
      input.autocomplete = "off";
      input.setAttribute("aria-label", ariaLabel);
      item.appendChild(input);
      content.appendChild(item);
    };
    addSwitchSetting("blob-pages-theme-setting", "Dark mode", "blob-pages-theme-input");
    addSwitchSetting("blob-pages-watermark-setting", "Hide Anytype watermark", "blob-pages-watermark-input", "Hide Anytype watermark");
    addTextSetting("blob-pages-font-setting", "Font", "blob-pages-font-input", 120, "Font");
    addTextSetting("blob-pages-accent-setting", "Accent color", "blob-pages-accent-input", 128, "Accent color");
    const syncItem = createElement("div", "item blob-pages-setting blob-pages-sync-setting");
    syncItem.appendChild(createElement("span", "name", "Sync settings"));
    const syncButton = createElement("button", "blob-pages-sync-button", "Sync");
    syncButton.type = "button";
    syncItem.appendChild(syncButton);
    content.appendChild(syncItem);
    const menuElement = createElement("div", "menu vertical blob-pages-menu");
    menuElement.setAttribute("role", "dialog");
    menuElement.setAttribute("aria-label", "Blob-Pages settings");
    menuElement.appendChild(content);
    menuWrap.append(menuElement, createElement("div", "dimmer"));
    menuWrap.lastElementChild.setAttribute("aria-hidden", "true");
    menus.appendChild(menuWrap);
    menu = menuWrap.querySelector(".blob-pages-menu");

    menuWrap.querySelector(".dimmer").addEventListener("click", () => closeMenu());
    const switchInput = menu.querySelector(".blob-pages-theme-input");
    switchInput.addEventListener("change", () => {
      if (!currentSettings) return;
      previewPreference("themeMode", switchInput.checked ? "dark" : "light");
      void queuePreferenceSave("themeMode");
    });
    const watermarkInput = menu.querySelector(".blob-pages-watermark-input");
    watermarkInput.addEventListener("change", () => {
      if (!currentSettings) return;
      previewPreference("hideAnytypeWatermark", watermarkInput.checked);
      void queuePreferenceSave("hideAnytypeWatermark");
    });

    wireTextPreferenceInput(menu.querySelector(".blob-pages-font-input"), "fontFamily");
    wireTextPreferenceInput(menu.querySelector(".blob-pages-accent-input"), "accentColor");
    menu.querySelector(".blob-pages-sync-button").addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      void syncSettingsNow();
    });
  }

  function anytypeHomeUrl(anchor) {
    const raw = anchor.getAttribute("href");
    if (!raw) return false;
    try {
      const url = new URL(raw, document.baseURI);
      return url.protocol === "https:"
        && url.hostname.toLowerCase() === "anytype.io"
        && url.pathname === "/"
        && !url.search
        && !url.hash
        && !url.username
        && !url.password;
    } catch {
      return false;
    }
  }

  function watermarkChild(anchor, className) {
    return Array.from(anchor.children).find(child => child.tagName === "DIV" && child.classList.contains(className));
  }

  function isAnytypeWatermarkAnchor(candidate) {
    if (!candidate || candidate.tagName !== "A") return false;
    const footer = candidate.parentElement;
    if (!footer || footer.tagName !== "FOOTER" || !footer.classList.contains("footer") || !footer.closest("main")) return false;
    if (candidate.getAttribute("data-event") !== "PublishSiteClick") return false;
    if (!anytypeHomeUrl(candidate)) return false;
    const icon = watermarkChild(candidate, "icon");
    const text = watermarkChild(candidate, "text");
    return !!icon && !!text && text.textContent.replace(/\s+/g, " ").trim() === "Crafted with Anytype";
  }

  function syncAnytypeWatermark() {
    const hide = active && hidesAnytypeWatermark();
    const candidates = new Set([
      ...document.querySelectorAll(WATERMARK_CANDIDATE_SELECTOR),
      ...document.querySelectorAll(`.${WATERMARK_HIDDEN_CLASS}`),
    ]);
    for (const candidate of candidates) {
      candidate.classList.toggle(WATERMARK_HIDDEN_CLASS, hide && isAnytypeWatermarkAnchor(candidate));
    }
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
      syncAnytypeWatermark();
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

  function safeAccentValue(value) {
    const accent = String(value || "").trim();
    if (!accent || accent.length > 128 || /[;{}<>]/.test(accent)) return null;
    return accent;
  }

  function accentSettingsCss(settings) {
    const effective = settings.effective && typeof settings.effective === "object" ? settings.effective : {};
    const accent = safeAccentValue(effective.accentColor);
    if (!accent) return "";
    return `\n:root, html, html.themeDark {\n  --color-blob-accent: ${accent};\n  --color-control-accent: var(--color-blob-accent);\n}\n`;
  }

  function selectedBaseThemeCss(settings) {
    const effective = settings.effective && typeof settings.effective === "object" ? settings.effective : {};
    const mode = effective.themeMode === "light" ? "light" : "dark";
    const scope = ["light", "dark"].includes(settings.themeScope) ? settings.themeScope : "both";
    const syncedCss = typeof settings.themeCss === "string" ? settings.themeCss : "";
    const fallbackCss = typeof settings.fallbackThemeCss === "string" ? settings.fallbackThemeCss : "";
    const useSynced = scope === "both" || scope === mode;
    return useSynced || !fallbackCss ? syncedCss : fallbackCss;
  }

  function renderedThemeCss(settings) {
    return `${selectedBaseThemeCss(settings)}${accentSettingsCss(settings)}`;
  }

  function removePresentation() {
    active = false;
    currentSettings = null;
    document.documentElement.classList.remove(
      "blob-pages-theme",
      "blob-pages-dark",
      "blob-pages-light",
      "blob-pages-synced",
      "blob-pages-accent",
      "blob-pages-hide-anytype-watermark",
      "themeDark",
    );
    syncAnytypeWatermark();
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
    if (options.committed === true) committedSettings = cloneSettings(response);
    if (response.enabled !== true) {
      removePresentation();
      return;
    }
    active = true;
    response = overlayBrowserPreferences(response);
    currentSettings = response;

    const effective = response.effective && typeof response.effective === "object" ? response.effective : {};
    const dark = effective.themeMode !== "light";
    document.documentElement.classList.add("blob-pages-theme");
    document.documentElement.classList.toggle("blob-pages-dark", dark);
    document.documentElement.classList.toggle("blob-pages-light", !dark);
    document.documentElement.classList.toggle("blob-pages-synced", response.hasSynced === true);
    document.documentElement.classList.toggle("blob-pages-accent", !!safeAccentValue(effective.accentColor));
    document.documentElement.classList.toggle("blob-pages-hide-anytype-watermark", hidesAnytypeWatermark(response));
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
    style.textContent = prioritizeCustomProperties(renderedThemeCss(response));
    moveThemeStyleToEnd();
    watchHead();
    syncAnytypeWatermark();
    watchPage();
    queuePageSync();
    syncMenuValues();
  }

  async function initialize() {
    if (initialized) return;
    initialized = true;
    registerStorageListener();
    const [cached, browserSaved] = await Promise.all([storageGet(CACHE_KEY), storageGet(BROWSER_PREFERENCES_KEY)]);
    acceptBrowserPreferences(browserSaved?.[BROWSER_PREFERENCES_KEY]);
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
