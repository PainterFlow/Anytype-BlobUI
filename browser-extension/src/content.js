(() => {
  if (window.__blobPagesContentScript) return;
  window.__blobPagesContentScript = true;

  const api = typeof browser !== "undefined" ? browser : chrome;
  const promiseApi = typeof browser !== "undefined" && api === browser;
  const CACHE_KEY = "blobPagesSettingsCache";
  const THEME_STYLE_ID = "blob-pages-theme-css";
  const VARIABLE_PREFIXES = ["--color-", "--font-", "--blobui-"];
  const BLOB_ICON = `
    <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="6.2" cy="6.3" r="2.15" fill="currentColor" stroke="none" opacity="0.82"></circle>
      <circle cx="13.8" cy="6.3" r="2.15" fill="currentColor" stroke="none" opacity="0.82"></circle>
      <path d="M4.8 10.2c.7 3.7 2.8 5.5 5.2 5.5s4.5-1.8 5.2-5.5"></path>
    </svg>`;

  let initialized = false;
  let active = false;
  let currentSettings = null;
  let currentVariables = null;
  let appliedVariableNames = new Set();
  let themeStyle = null;
  let pageObserver = null;
  let headObserver = null;
  let syncQueued = false;
  let featuredCleanupActive = false;
  let button = null;
  let modal = null;
  let fontTimer = 0;
  let latestSettingsRequest = 0;

  function publicationDetected() {
    return !!document.querySelector('meta[property="PublishFilesPath"]');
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

  function fontList(family, fallback) {
    const cleaned = String(family || "").trim();
    if (!cleaned) return fallback;
    return `${JSON.stringify(cleaned)}, ${fallback}`;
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

  function clearInlineVariables() {
    for (const name of appliedVariableNames) {
      document.documentElement.style.removeProperty(name);
    }
    appliedVariableNames = new Set();
  }

  function applyInlineVariables(variables) {
    clearInlineVariables();
    for (const [name, value] of Object.entries(variables || {})) {
      if (!VARIABLE_PREFIXES.some(prefix => name.startsWith(prefix))) continue;
      if (typeof value !== "string" || !value.trim()) continue;
      document.documentElement.style.setProperty(name, value.trim());
      appliedVariableNames.add(name);
    }
  }

  function fallbackVariableParse(css) {
    const variables = {};
    const pattern = /(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+)/g;
    let match;
    while ((match = pattern.exec(css))) {
      variables[match[1]] = match[2].trim();
    }
    return variables;
  }

  async function computeVariables(css, dark) {
    const names = Array.from(new Set(Array.from(css.matchAll(/--[A-Za-z0-9_-]+(?=\s*:)/g)).map(match => match[0])));
    if (!names.length) return {};
    if (!document.documentElement) return fallbackVariableParse(css);
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden;pointer-events:none";
    try {
      document.documentElement.appendChild(frame);
      const frameDocument = frame.contentDocument;
      if (!frameDocument || !frame.contentWindow) return fallbackVariableParse(css);
      frameDocument.documentElement.className = dark ? "themeDark" : "";
      const style = frameDocument.createElement("style");
      style.textContent = css;
      frameDocument.head.appendChild(style);
      await new Promise(resolve => setTimeout(resolve, 0));
      const computed = frame.contentWindow.getComputedStyle(frameDocument.documentElement);
      const variables = {};
      for (const name of names) {
        const value = computed.getPropertyValue(name);
        if (value) variables[name] = value.trim();
      }
      return Object.keys(variables).length ? variables : fallbackVariableParse(css);
    } catch {
      return fallbackVariableParse(css);
    } finally {
      frame.remove();
    }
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
      toggleModal();
    });
    container.insertBefore(button, container.firstChild);
  }

  function syncModalValues() {
    if (!modal || !currentSettings) return;
    const dark = currentSettings.effective && currentSettings.effective.themeMode !== "light";
    const toggle = modal.querySelector(".blob-pages-theme-switch");
    const input = modal.querySelector("input");
    if (toggle) {
      toggle.setAttribute("aria-checked", dark ? "true" : "false");
      toggle.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
      toggle.title = dark ? "Switch to light mode" : "Switch to dark mode";
    }
    if (input && document.activeElement !== input) {
      input.value = currentSettings.overrides && typeof currentSettings.overrides.fontFamily === "string"
        ? currentSettings.overrides.fontFamily
        : "";
    }
  }

  function modalStatus(message, error = false) {
    if (!modal) return;
    const status = modal.querySelector(".blob-pages-modal-status");
    if (!status) return;
    status.textContent = message || "";
    status.classList.toggle("error", !!error);
  }

  function closeModal() {
    if (!modal) return;
    modal.hidden = true;
    button?.classList.remove("active");
  }

  function toggleModal() {
    if (!modal) createModal();
    if (!modal) return;
    const opening = modal.hidden;
    modal.hidden = !opening;
    button?.classList.toggle("active", opening);
    if (opening) {
      syncModalValues();
      modalStatus("");
      modal.querySelector("input")?.focus();
    }
  }

  function saveOverrides(patch, statusMessage) {
    const overrides = {
      themeMode: currentSettings?.overrides && typeof currentSettings.overrides.themeMode === "string"
        ? currentSettings.overrides.themeMode
        : null,
      fontFamily: currentSettings?.overrides && typeof currentSettings.overrides.fontFamily === "string"
        ? currentSettings.overrides.fontFamily
        : null,
      ...patch,
    };
    modalStatus(statusMessage || "Saving…");
    return sendMessage({ type: "save-overrides", overrides }).then(response => {
      if (!response || response.ok !== true) {
        modalStatus(response && response.error ? String(response.error) : "Could not save Blob-Pages settings.", true);
        return response;
      }
      modalStatus("Saved");
      applySettings(response, null);
      return response;
    });
  }

  function createModal() {
    if (!document.body) return;
    modal = document.createElement("div");
    modal.className = "blob-pages-popover";
    modal.hidden = true;
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-label", "Blob-Pages settings");
    modal.innerHTML = `
      <h2 class="blob-pages-popover-title">Blob-Pages</h2>
      <div class="blob-pages-modal-row">
        <label id="blob-pages-theme-label">Dark mode</label>
        <button type="button" class="blob-pages-theme-switch" role="switch" aria-checked="true" aria-labelledby="blob-pages-theme-label"></button>
      </div>
      <label class="blob-pages-font-field">
        <span class="blob-pages-font-label">Text font</span>
        <input type="text" maxlength="120" spellcheck="false" autocomplete="off" placeholder="Use the app font">
      </label>
      <p class="blob-pages-modal-status" role="status" aria-live="polite"></p>`;
    modal.addEventListener("click", event => event.stopPropagation());
    modal.querySelector(".blob-pages-theme-switch").addEventListener("click", () => {
      if (!currentSettings) return;
      const dark = currentSettings.effective && currentSettings.effective.themeMode !== "light";
      void saveOverrides({ themeMode: dark ? "light" : "dark" });
    });
    const input = modal.querySelector("input");
    const saveFont = () => {
      if (!currentSettings) return;
      const value = input.value.trim();
      const existing = typeof currentSettings.overrides?.fontFamily === "string" ? currentSettings.overrides.fontFamily : "";
      if (value === existing) return;
      void saveOverrides({ fontFamily: value || null });
    };
    input.addEventListener("input", () => {
      window.clearTimeout(fontTimer);
      fontTimer = window.setTimeout(saveFont, 550);
    });
    input.addEventListener("blur", () => {
      window.clearTimeout(fontTimer);
      saveFont();
    });
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        window.clearTimeout(fontTimer);
        saveFont();
      }
    });
    document.body.appendChild(modal);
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
    document.addEventListener("click", event => {
      if (!modal || modal.hidden) return;
      if (modal.contains(event.target) || button?.contains(event.target)) return;
      closeModal();
    }, true);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && modal && !modal.hidden) {
        event.stopPropagation();
        closeModal();
        button?.focus();
      }
    }, true);
    queuePageSync();
  }

  function removePresentation() {
    active = false;
    currentSettings = null;
    document.documentElement.classList.remove("blob-pages-theme", "blob-pages-dark", "blob-pages-light", "themeDark");
    document.documentElement.style.removeProperty("color-scheme");
    document.documentElement.style.removeProperty("--blob-pages-font-family");
    document.documentElement.style.removeProperty("--blob-pages-code-font");
    clearInlineVariables();
    themeStyle?.remove();
    button?.remove();
    modal?.remove();
    button = null;
    modal = null;
  }

  function applySettings(response, cachedVariables) {
    if (!response || response.ok !== true || response.enabled !== true) {
      if (response && response.ok === true) removePresentation();
      return;
    }
    active = true;
    currentSettings = response;
    const effective = response.effective && typeof response.effective === "object" ? response.effective : {};
    const dark = effective.themeMode !== "light";
    document.documentElement.classList.add("blob-pages-theme");
    document.documentElement.classList.toggle("blob-pages-dark", dark);
    document.documentElement.classList.toggle("blob-pages-light", !dark);
    document.documentElement.classList.toggle("themeDark", dark);
    document.documentElement.style.setProperty("color-scheme", dark ? "dark" : "light");
    document.documentElement.style.setProperty("--blob-pages-font-family", fontList(effective.fontFamily, "Inter"));
    document.documentElement.style.setProperty("--blob-pages-code-font", fontList(effective.codeFontFamily, "Plex"));

    const css = typeof response.themeCss === "string" ? response.themeCss : "";
    const style = styleElement();
    style.textContent = css;
    moveThemeStyleToEnd();
    watchHead();
    watchPage();
    queuePageSync();

    if (cachedVariables && typeof cachedVariables === "object") {
      currentVariables = cachedVariables;
      applyInlineVariables(cachedVariables);
    } else {
      const request = ++latestSettingsRequest;
      computeVariables(css, dark).then(variables => {
        if (!active || request !== latestSettingsRequest || currentSettings !== response) return;
        currentVariables = variables;
        applyInlineVariables(variables);
        void storageSet({
          [CACHE_KEY]: {
            savedAt: Date.now(),
            response,
            variables,
          },
        });
      });
    }
  }

  async function initialize() {
    if (initialized) return;
    initialized = true;
    const cached = await storageGet(CACHE_KEY);
    const cache = cached && cached[CACHE_KEY];
    if (cache && cache.response && cache.response.ok === true && cache.response.enabled === true) {
      applySettings(cache.response, cache.variables || null);
    }
    const response = await sendMessage({
      type: "get-settings",
      prefersDark: window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches,
    });
    if (response && response.ok === true) {
      if (response.enabled === true) {
        void storageSet({
          [CACHE_KEY]: {
            savedAt: Date.now(),
            response,
            variables: currentVariables || cache?.variables || {},
          },
        });
      }
      applySettings(response, null);
    }
  }

  function detectAndInitialize() {
    if (!publicationDetected()) return;
    initialize();
  }

  detectAndInitialize();
  document.addEventListener("DOMContentLoaded", detectAndInitialize, { once: true });
})();
