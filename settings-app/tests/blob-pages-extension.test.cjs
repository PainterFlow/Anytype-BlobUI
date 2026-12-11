const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const workspace = path.resolve(__dirname, '..', '..');
const source = fs.readFileSync(path.join(workspace, 'browser-extension/src/content.js'), 'utf8');
const contentCss = fs.readFileSync(path.join(workspace, 'browser-extension/src/content.css'), 'utf8');
const fixture = fs.readFileSync(path.join(workspace, 'browser-extension/tests/fixtures/anytype-public-page.html'), 'utf8');

const CUSTOM_CSS = 'html, html.themeDark { --color-bg-primary: #FAFAFA; --color-control-accent: #252525; }';
const FALLBACK_CSS = 'html:not(.themeDark) { --color-bg-primary: #FFFFFF; } html.themeDark { --color-bg-primary: #191918; --color-control-accent: #D4D4D4; }';
const emptyPreferences = () => ({ themeMode: null, fontFamily: null, accentColor: null, hideAnytypeWatermark: true });

function normalizeAccent(value) {
  if (value === 'teal') return 'var(--color-teal)';
  if (value === 'Blob Pink') return '#DE50DE';
  return value;
}

function createHost({ synced = null, preferences = {} } = {}) {
  const state = {
    preferences: { ...emptyPreferences(), ...preferences },
    synced,
    themeScope: synced?.themeScope || 'both',
  };
  const response = () => {
    const manual = state.preferences;
    const baseline = state.synced || {};
    const effective = {
      themeMode: manual.themeMode || baseline.themeMode || 'dark',
      fontFamily: manual.fontFamily || baseline.fontFamily || null,
      codeFontFamily: baseline.codeFontFamily || null,
      accentColor: normalizeAccent(manual.accentColor || baseline.accentColor || null),
      hideAnytypeWatermark: manual.hideAnytypeWatermark !== false,
    };
    return {
      ok: true,
      enabled: true,
      hasSynced: !!state.synced,
      syncedAt: state.synced ? 123 : null,
      preferences: { ...state.preferences },
      syncedValues: state.synced ? {
        themeMode: state.synced.themeMode,
        fontFamily: state.synced.fontFamily,
        codeFontFamily: state.synced.codeFontFamily,
        accentColor: state.synced.accentColor,
      } : null,
      themeScope: state.themeScope,
      includeSelections: true,
      effective,
      themeCss: CUSTOM_CSS,
      fallbackThemeCss: FALLBACK_CSS,
    };
  };
  const responder = message => {
    if (message.type === 'save-preferences') {
      state.preferences = { ...state.preferences, ...message.preferences };
      return response();
    }
    if (message.type === 'sync-settings') {
      const hideAnytypeWatermark = state.preferences.hideAnytypeWatermark !== false;
      state.preferences = { ...emptyPreferences(), hideAnytypeWatermark };
      state.synced = {
        themeMode: 'light',
        themeScope: 'light',
        fontFamily: 'Inter',
        codeFontFamily: 'Consolas',
        accentColor: '#123456',
      };
      state.themeScope = 'light';
      return response();
    }
    return response();
  };
  return { state, responder };
}

function installChrome(window, responder) {
  const messages = [];
  const storageListeners = [];
  const storageData = {};
  window.chrome = {
    storage: {
      local: {
        get(key, callback) {
          const result = {};
          if (typeof key === 'string' && Object.hasOwn(storageData, key)) result[key] = storageData[key];
          callback(result);
        },
        set(value, callback) {
          Object.assign(storageData, value);
          if (callback) callback();
        },
      },
      onChanged: {
        addListener(listener) { storageListeners.push(listener); },
      },
    },
    runtime: {
      lastError: null,
      sendMessage(message, callback) {
        messages.push(message);
        callback(responder(message));
      },
    },
  };
  return { messages, storageListeners, storageData };
}

function installBrowser(window, responder, storageData = {}) {
  const messages = [];
  const storageListeners = [];
  window.browser = {
    storage: {
      local: {
        async get(key) {
          const result = {};
          if (typeof key === 'string' && Object.hasOwn(storageData, key)) result[key] = storageData[key];
          return result;
        },
        async set(value) { Object.assign(storageData, value); },
      },
      onChanged: {
        addListener(listener) { storageListeners.push(listener); },
      },
    },
    runtime: {
      async sendMessage(message) {
        messages.push(message);
        return responder(message);
      },
    },
  };
  return { messages, storageListeners, storageData };
}

function publicationDom(responder) {
  const dom = new JSDOM(fixture, {
    url: 'https://any.coop/A9drcF6fXs9QvXiR114HjF7Lx5ZzrysS1PLZcWFRYYW9Jiob/Blob-Pages',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const chrome = installChrome(dom.window, responder);
  const extensionStyle = dom.window.document.createElement('style');
  extensionStyle.textContent = contentCss;
  dom.window.document.head.appendChild(extensionStyle);
  dom.window.window = dom.window;
  dom.window.eval(source);
  return { dom, ...chrome };
}

function publicationBrowserDom(responder, storageData) {
  const dom = new JSDOM(fixture, {
    url: 'https://any.coop/A9drcF6fXs9QvXiR114HjF7Lx5ZzrysS1PLZcWFRYYW9Jiob/Blob-Pages',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const browser = installBrowser(dom.window, responder, storageData);
  const extensionStyle = dom.window.document.createElement('style');
  extensionStyle.textContent = contentCss;
  dom.window.document.head.appendChild(extensionStyle);
  dom.window.window = dom.window;
  dom.window.eval(source);
  return { dom, ...browser };
}

async function flush(times = 10) {
  for (let index = 0; index < times; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

async function waitForElement(document, selector) {
  const deadline = Date.now() + 2000;
  let element;
  do {
    element = document.querySelector(selector);
    if (element) return element;
    await new Promise(resolve => setTimeout(resolve, 10));
  } while (Date.now() < deadline);
  assert.fail(`Blob-Pages fixture did not render ${selector}`);
}

test('Blob-Pages activates on publications and compact controls edit live', async () => {
  const host = createHost({
    synced: {
      themeMode: 'dark',
      fontFamily: 'Inter',
      codeFontFamily: 'Consolas',
      accentColor: '#de50de',
    },
  });
  const { dom, messages } = publicationDom(host.responder);
  const button = await waitForElement(dom.window.document, '.header .side.right .blob-pages-button');

  assert.equal(messages[0]?.type, 'get-settings');
  assert.ok(button, 'the gray Blob-Pages button is inserted into the Anytype header');
  const icon = button.querySelector('svg');
  assert.equal(icon.getAttribute('stroke'), 'currentColor');
  assert.equal(Number(icon.getAttribute('stroke-width')) >= 2.5, true, 'the mouth is thick enough to match the app icon');
  assert.equal(icon.querySelector('[opacity]'), null, 'the eyes and mouth use the same color');
  assert.ok(icon.querySelector('path'), 'the mouth uses the BlobUI smile shape');
  assert.equal(dom.window.document.documentElement.classList.contains('themeDark'), true);
  assert.equal(dom.window.document.documentElement.classList.contains('blob-pages-synced'), true);
  const themeStyle = dom.window.document.getElementById('blob-pages-theme-css');
  assert.match(themeStyle.textContent, /--color-control-accent:\s*var\(--color-blob-accent\) !important/);
  assert.match(themeStyle.textContent, /--color-blob-accent:\s*#de50de !important/);
  const watermark = dom.window.document.querySelector('main footer.footer a[data-event="PublishSiteClick"]');
  assert.ok(watermark, 'the real Anytype publication fixture contains the watermark');
  assert.equal(watermark.classList.contains('blob-pages-anytype-watermark-hidden'), true, 'the watermark is hidden by default');
  assert.equal(dom.window.getComputedStyle(watermark).display, 'none', 'the packaged extension CSS hides the marked watermark');

  button.click();
  await flush();
  const menu = dom.window.document.querySelector('.blob-pages-menu');
  assert.ok(menu, 'clicking the button opens the Anytype-style menu');
  const rows = Array.from(menu.querySelectorAll('.item'));
  assert.deepEqual(rows.map(row => row.querySelector('.name')?.textContent), [
    'Dark mode',
    'Hide Anytype watermark',
    'Font',
    'Accent color',
    'Sync settings',
  ]);
  assert.equal(rows.at(-1).querySelector('.blob-pages-sync-button')?.textContent, 'Sync');
  assert.equal(menu.querySelector('.blob-pages-font-input').value, 'Inter');
  assert.equal(menu.querySelector('.blob-pages-accent-input').value, '#de50de');

  const switchInput = menu.querySelector('.blob-pages-theme-input');
  assert.equal(switchInput.checked, true);
  rows[0].querySelector('.name').click();
  await flush(2);
  assert.equal(switchInput.checked, true, 'the row label is not a click target');
  assert.equal(messages.some(message => message.type === 'save-preferences'), false);

  switchInput.click();
  await flush(2);
  assert.equal(dom.window.document.documentElement.classList.contains('themeDark'), false, 'theme changes before the native reply');
  assert.equal(dom.window.document.documentElement.classList.contains('blob-pages-light'), true);
  await flush();
  const save = messages.find(message => message.type === 'save-preferences');
  assert.equal(save?.preferences?.themeMode, 'light');

  const font = menu.querySelector('.blob-pages-font-input');
  font.value = 'Arial';
  font.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(dom.window.document.documentElement.style.getPropertyValue('--blob-pages-font-family').includes('Arial'), true, 'font changes while typing');
  font.dispatchEvent(new dom.window.Event('blur'));
  await flush();
  const fontSave = messages.filter(message => message.type === 'save-preferences').at(-1);
  assert.equal(fontSave?.preferences?.fontFamily, 'Arial');

  const accent = menu.querySelector('.blob-pages-accent-input');
  accent.value = 'teal';
  accent.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.match(themeStyle.textContent, /--color-blob-accent:\s*teal !important/, 'accent changes while typing');
  accent.dispatchEvent(new dom.window.Event('blur'));
  await flush();
  const accentSave = messages.filter(message => message.type === 'save-preferences').at(-1);
  assert.equal(accentSave?.preferences?.accentColor, 'teal');
  assert.match(themeStyle.textContent, /--color-blob-accent:\s*var\(--color-teal\) !important/);
});

test('Blob-Pages watermark preference persists, restores the badge, and ignores unrelated links', async () => {
  const host = createHost();
  const first = publicationDom(host.responder);
  const firstDocument = first.dom.window.document;
  const button = await waitForElement(firstDocument, '.blob-pages-button');
  const watermark = firstDocument.querySelector('main footer.footer a[data-event="PublishSiteClick"]');
  assert.ok(watermark, 'the real Anytype publication fixture contains the watermark');
  assert.equal(watermark.classList.contains('blob-pages-anytype-watermark-hidden'), true, 'the watermark is hidden by default');

  button.click();
  await flush();
  const input = firstDocument.querySelector('.blob-pages-watermark-input');
  assert.ok(input, 'the watermark toggle is rendered in the Blob-Pages menu');
  assert.equal(input.checked, true);
  input.click();
  assert.equal(input.checked, false);
  assert.equal(watermark.classList.contains('blob-pages-anytype-watermark-hidden'), false, 'the badge returns before the native reply');
  assert.notEqual(first.dom.window.getComputedStyle(watermark).display, 'none', 'disabling restores the watermark in the rendered fixture');
  await flush();
  const firstSave = first.messages.filter(message => message.type === 'save-preferences').at(-1);
  assert.equal(firstSave?.preferences?.hideAnytypeWatermark, false);
  assert.equal(host.state.preferences.hideAnytypeWatermark, false);
  assert.equal(first.storageData.blobPagesSettingsCacheV3?.response?.preferences?.hideAnytypeWatermark, false, 'the browser settings cache stores the watermark choice');

  const reloaded = publicationBrowserDom(host.responder);
  const reloadedDocument = reloaded.dom.window.document;
  const reloadedButton = await waitForElement(reloadedDocument, '.blob-pages-button');
  const reloadedWatermark = reloadedDocument.querySelector('main footer.footer a[data-event="PublishSiteClick"]');
  assert.ok(reloadedWatermark);
  assert.equal(reloadedWatermark.classList.contains('blob-pages-anytype-watermark-hidden'), false, 'the saved disabled setting keeps the badge visible through the Firefox promise API');
  assert.notEqual(reloaded.dom.window.getComputedStyle(reloadedWatermark).display, 'none', 'the persisted disabled setting renders the badge visible');

  const outsideFooter = reloadedWatermark.cloneNode(true);
  reloadedDocument.getElementById('blocks').appendChild(outsideFooter);
  const changedText = reloadedWatermark.cloneNode(true);
  changedText.querySelector('.text').textContent = 'Anytype';
  reloadedWatermark.parentElement.appendChild(changedText);
  const plainFooterLink = reloadedDocument.createElement('a');
  plainFooterLink.href = 'https://anytype.io/';
  plainFooterLink.textContent = 'Anytype';
  reloadedWatermark.parentElement.appendChild(plainFooterLink);

  reloadedButton.click();
  await flush();
  const reloadedInput = reloadedDocument.querySelector('.blob-pages-watermark-input');
  assert.equal(reloadedInput.checked, false, 'the saved watermark choice is restored in the menu');
  reloadedInput.click();
  assert.equal(reloadedWatermark.classList.contains('blob-pages-anytype-watermark-hidden'), true, 'reenabling hides the exact badge again');
  assert.equal(reloaded.dom.window.getComputedStyle(reloadedWatermark).display, 'none', 'reenabling hides the badge in the rendered fixture');
  for (const unrelated of [outsideFooter, changedText, plainFooterLink]) {
    assert.equal(unrelated.classList.contains('blob-pages-anytype-watermark-hidden'), false, 'unrelated Anytype links stay visible');
    assert.notEqual(reloaded.dom.window.getComputedStyle(unrelated).display, 'none', 'unrelated Anytype links render visible');
  }
  await flush();
  const reloadedSave = reloaded.messages.filter(message => message.type === 'save-preferences').at(-1);
  assert.equal(reloadedSave?.preferences?.hideAnytypeWatermark, true);
  assert.equal(reloaded.storageData.blobPagesSettingsCacheV3?.response?.preferences?.hideAnytypeWatermark, true, 'the Firefox promise storage cache stores the same choice');
});

test('Blob-Pages sync button imports BlobUI settings and manual mode overrides their scope', async () => {
  const host = createHost();
  const { dom, messages } = publicationDom(host.responder);
  const button = await waitForElement(dom.window.document, '.blob-pages-button');
  button.click();
  await flush();
  const menu = dom.window.document.querySelector('.blob-pages-menu');
  menu.querySelector('.blob-pages-watermark-input').click();
  await flush();
  assert.equal(host.state.preferences.hideAnytypeWatermark, false);
  const syncRow = Array.from(menu.querySelectorAll('.item')).at(-1);
  const syncButton = syncRow.querySelector('.blob-pages-sync-button');
  const before = messages.length;
  syncRow.querySelector('.name').click();
  await flush(2);
  assert.equal(messages.length, before, 'the sync row itself is not clickable');

  syncButton.click();
  await flush();
  assert.equal(messages.some(message => message.type === 'sync-settings'), true);
  assert.equal(dom.window.document.documentElement.classList.contains('blob-pages-light'), true, 'syncing switches the toggle state to the imported theme');
  assert.equal(menu.querySelector('.blob-pages-theme-input').checked, false);
  assert.equal(menu.querySelector('.blob-pages-font-input').value, 'Inter');
  assert.equal(menu.querySelector('.blob-pages-accent-input').value, '#123456');
  assert.equal(menu.querySelector('.blob-pages-watermark-input').checked, false, 'syncing appearance does not reset the browser watermark choice');
  assert.equal(menu.querySelector('.blob-pages-menu-note'), null, 'sync errors stay out of the popup');

  const themeStyle = dom.window.document.getElementById('blob-pages-theme-css');
  assert.match(themeStyle.textContent, /#FAFAFA/, 'the synced light custom theme is used in light mode');
  menu.querySelector('.blob-pages-theme-input').click();
  assert.equal(dom.window.document.documentElement.classList.contains('themeDark'), true);
  assert.match(themeStyle.textContent, /#191918/, 'switching to dark immediately leaves the light-only synced theme');
  assert.doesNotMatch(themeStyle.textContent, /#FAFAFA/);
});

test('Blob-Pages popup styles keep every option compact and rows non-clickable', () => {
  assert.match(contentCss, /\.blob-pages-switch \{\s*width: 32px;\s*height: 18px/s);
  assert.match(contentCss, /\.blob-pages-setting > \.name \{[\s\S]*?flex: 0 0 96px !important/);
  assert.match(contentCss, /\.blob-pages-accent-input \{[\s\S]*?height: 24px/);
  assert.match(contentCss, /\.blob-pages-sync-button \{[\s\S]*?height: 24px/);
  assert.match(contentCss, /\.blob-pages-anytype-watermark-hidden \{[\s\S]*?display:\s*none !important/);
  assert.match(contentCss, /\.blob-pages-watermark-setting > \.name \{[\s\S]*?flex: 1 1 auto !important/);
  assert.equal(contentCss.includes('.blob-pages-theme-setting:hover::before'), false);
  assert.equal(source.includes('themeRow.addEventListener'), false);
});

test('Blob-Pages ignores ordinary websites and removes itself from any.coop error documents', async () => {
  const ordinary = new JSDOM('<!doctype html><html><head><title>Example</title></head><body><main>Not Anytype</main></body></html>', {
    url: 'https://example.invalid/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const ordinaryMessages = installChrome(ordinary.window, createHost().responder).messages;
  ordinary.window.window = ordinary.window;
  ordinary.window.eval(source);
  ordinary.window.document.dispatchEvent(new ordinary.window.Event('DOMContentLoaded', { bubbles: true }));
  await flush();
  assert.equal(ordinaryMessages.length, 0);

  const error = new JSDOM('<!doctype html><html><head><title>404</title></head><body>404 page not found</body></html>', {
    url: 'https://any.coop/not-a-real-page/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  installChrome(error.window, createHost().responder);
  error.window.window = error.window;
  error.window.eval(source);
  error.window.document.dispatchEvent(new error.window.Event('DOMContentLoaded', { bubbles: true }));
  await flush();
  assert.equal(error.window.document.querySelector('.blob-pages-button'), null);
  assert.equal(error.window.document.documentElement.classList.contains('blob-pages-theme'), false);
});

test('Blob-Pages extension manifests use stable browser identities and any.coop matches', () => {
  const chromium = JSON.parse(fs.readFileSync(path.join(workspace, 'browser-extension/src/manifest.chromium.json'), 'utf8'));
  const firefox = JSON.parse(fs.readFileSync(path.join(workspace, 'browser-extension/src/manifest.firefox.json'), 'utf8'));
  assert.equal(typeof chromium.key, 'string');
  assert.ok(chromium.key.length > 300);
  assert.equal(firefox.browser_specific_settings.gecko.id, 'blob-pages@blobui');
  assert.deepEqual(chromium.content_scripts[0].matches, ['https://any.coop/*']);
  assert.deepEqual(firefox.content_scripts[0].matches, ['https://any.coop/*']);
  assert.equal(chromium.content_scripts[0].run_at, 'document_start');
  for (const manifest of [chromium, firefox]) {
    assert.ok(manifest.permissions.includes('bookmarks'));
    assert.ok(manifest.permissions.includes('alarms'));
  }

  const background = fs.readFileSync(path.join(workspace, 'browser-extension/src/background.js'), 'utf8');
  assert.match(background, /command:\s*"sync_bookmarks"/);
  assert.match(background, /command:\s*"complete_bookmark_sync"/);
  assert.match(background, /browserPermission/);
  assert.match(background, /"onCreated"/);
  assert.match(background, /periodInMinutes:\s*SYNC_PERIOD_MINUTES/);
});

test("bookmark sync persists a profile ID and reuses an equivalent nested bookmark in place", async () => {
  const { runInNewContext } = require("node:vm");
  const { webcrypto } = require("node:crypto");
  const background = fs.readFileSync(path.join(workspace, "browser-extension/src/background.js"), "utf8");
  const original = { id: "shared-id", title: "Existing", url: "http://example.test/a/?id=9&UTM_medium=test" };
  async function start(local, family = "firefox") {
    const requests = [];
    const updates = [];
    const removed = [];
    const browser = {
      storage: { local: { async get(key) { return { [key]: local[key] }; }, async set(value) { Object.assign(local, value); } } },
      bookmarks: {
        async getTree() { return [{ id: "folder", children: [original,
          { id: "paired", title: "Remove", url: "https://remove.test/" },
          { id: "changed", title: "Edited", url: "https://changed.test/" },
          { id: "linked", title: "Already linked", url: "https://linked.test/" },
        ] }]; },
        async remove(id) { removed.push(id); },
        async update(id, change) { updates.push([id, change]); return { id }; },
        async create() { assert.fail("equivalent bookmark must not be copied out of its folder"); },
        async move() { assert.fail("bookmark must stay in its folder"); },
      },
      runtime: {
        getManifest: () => ({ version: "1.1.4" }),
        onMessage: { addListener() {} },
        async sendNativeMessage(_host, message) {
          requests.push(message);
          return message.command === "sync_bookmarks" ? { ok: true, spaceId: "test-space", linkedBrowserIds: ["linked"], browserChanges: [
            { key: "equivalent", operation: "create", title: "From Anytype", url: "https://example.test/a?id=9#new" },
            { key: "remove", operation: "delete", browserId: "paired", title: "Remove", url: "https://remove.test/" },
            { key: "folder", operation: "delete", browserId: "folder", title: "Folder", url: "https://folder.test/" },
            { key: "changed", operation: "delete", browserId: "changed", title: "Old", url: "https://changed.test/" },
            { key: "gone", operation: "delete", browserId: "already-gone", title: "Gone", url: "https://gone.test/" },
            { key: "linked", operation: "create", title: "Must not take over", url: "https://linked.test/#part" },
          ] } : { ok: true };
        },
      },
    };
    const callbackApi = method => (...args) => {
      const callback = args.pop();
      void method(...args).then(callback);
    };
    const api = family === "firefox" ? { browser } : { chrome: {
      storage: { local: { get: callbackApi(browser.storage.local.get), set: callbackApi(browser.storage.local.set) } },
      bookmarks: Object.fromEntries(Object.entries(browser.bookmarks).map(([name, method]) => [name, callbackApi(method)])),
      runtime: { ...browser.runtime, sendNativeMessage: callbackApi(browser.runtime.sendNativeMessage) },
    } };
    runInNewContext(background, { ...api, crypto: webcrypto, URL,
      navigator: { userAgent: family === "firefox" ? "Firefox/150" : "Chrome/146" } });
    await flush();
    const request = requests.find(message => message.command === "sync_bookmarks");
    const completion = requests.find(message => message.command === "complete_bookmark_sync");
    assert.equal(request.browser, family);
    assert.match(request.bookmarkProfileId, /^[0-9a-f]{32}$/);
    assert.match(request.bookmarkSyncId, /^[0-9a-f]{32}$/);
    assert.equal(request.browserBookmarks[0].id, original.id);
    assert.equal(request.browserBookmarks[0].url, original.url);
    assert.equal(completion.bookmarkProfileId, request.bookmarkProfileId);
    assert.equal(completion.bookmarkSyncId, request.bookmarkSyncId);
    assert.equal(completion.spaceId, "test-space");
    assert.equal(completion.results[0].browserId, original.id);
    assert.deepEqual(removed, ["paired"]);
    assert.equal(request.browserPresentIds.includes("folder"), true);
    assert.equal(completion.results[1].ok, true);
    assert.equal(completion.results[2].ok, false);
    assert.equal(completion.results[3].ok, false);
    assert.equal(completion.results[4].ok, true);
    assert.equal(completion.results[5].ok, false);
    assert.match(completion.results[5].error, /without a unique unlinked match/);
    assert.equal(updates.length, 1);
    assert.equal(updates[0][0], original.id);
    assert.equal(updates[0][1].title, "From Anytype");
    assert.equal(updates[0][1].url, "https://example.test/a?id=9#new");
    assert.equal(Object.hasOwn(updates[0][1], "parentId"), false);
    return request;
  }
  const firstProfile = {};
  const first = await start(firstProfile);
  const reloaded = await start(firstProfile);
  const other = await start({}, "chromium");
  assert.equal(first.bookmarkProfileId, reloaded.bookmarkProfileId);
  assert.notEqual(first.bookmarkSyncId, reloaded.bookmarkSyncId);
  assert.notEqual(first.bookmarkProfileId, other.bookmarkProfileId);
});

test("Firefox native transmission respects bookmark and settings consent independently", async () => {
  const { runInNewContext } = require("node:vm");
  const { webcrypto } = require("node:crypto");
  const background = fs.readFileSync(path.join(workspace, "browser-extension/src/background.js"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(workspace, "browser-extension/src/manifest.firefox.json"), "utf8"));
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions, {
    required: ["none"], optional: ["bookmarksInfo", "technicalAndInteraction"],
  });
  assert.equal(manifest.incognito, "not_allowed");
  let receive, onGranted, treeReads = 0, grants = [], hostEnabled = false;
  const requests = [];
  const local = {};
  const browser = {
    permissions: { getAll: async () => ({ data_collection: grants }), onAdded: { addListener(fn) { onGranted = fn; } } },
    storage: { local: { get: async key => ({ [key]: local[key] }), set: async value => Object.assign(local, value) } },
    bookmarks: { async getTree() { treeReads++; return [{ id: "folder", children: [{ id: "b1", title: "Test", url: "https://example.test/" }] }]; } },
    runtime: {
      getManifest: () => manifest,
      onMessage: { addListener(fn) { receive = fn; } },
      async sendNativeMessage(_host, request) {
        requests.push(request);
        if (request.command === "bookmark_sync_status") return { ok: true, bookmarkSyncEnabled: hostEnabled };
        if (request.command === "permission_warnings") return { ok: true, enabled: true };
        return { ok: true };
      },
    },
  };
  runInNewContext(background, { browser, crypto: webcrypto, URL, navigator: { userAgent: "Firefox/160" } });
  const send = (type, fields = {}) => new Promise(resolve => receive({ blobPages: true, type, ...fields }, {}, resolve));
  await flush();
  assert.equal(treeReads, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{ command: "ping" }, {
    command: "permission_warnings", settingsSharingMissing: true, bookmarkSharingMissing: true,
  }]);
  const requestCount = requests.length;
  const localEdit = await send("save-preferences", { preferences: { themeMode: "light" } });
  assert.equal(localEdit.ok, true);
  assert.equal(localEdit.localOnly, true);
  assert.equal(localEdit.browserPreferences.preferences.themeMode, "light");
  assert.equal(requests.length, requestCount, "no preference travels to the native host without consent");
  await send("get-settings", { prefersDark: true });
  assert.deepEqual(JSON.parse(JSON.stringify(requests.pop())), { command: "get_settings" });

  grants = ["bookmarksInfo"];
  onGranted({ data_collection: grants });
  await flush();
  assert.equal(requests.pop().command, "bookmark_sync_status");
  assert.equal(treeReads, 0, "desktop opt-in is also required");
  hostEnabled = true;
  await send("sync-bookmarks");
  const sent = requests.pop();
  assert.equal(sent.command, "sync_bookmarks");
  assert.equal(sent.browserBookmarks[0].title, "Test");
  assert.equal(sent.browser, undefined, "bookmark consent does not grant settings data");
  assert.equal(sent.extensionVersion, undefined);
  grants = ["technicalAndInteraction"];
  await send("sync-bookmarks");
  assert.equal(treeReads, 1, "revoking bookmark consent prevents further reads");
  onGranted({ data_collection: grants });
  await flush();
  const saved = requests.findLast(request => request.command === "save_preferences");
  assert.equal(saved.preferences.themeMode, "light", "grant sends the explicit browser choice");
  assert.equal(saved.browser, "firefox");
});

test("Firefox browser-local overrides survive denied sharing, reload, stale host cache, and Sync", async () => {
  const host = createHost({
    preferences: { themeMode: "dark", fontFamily: "Obsolete", hideAnytypeWatermark: true },
    synced: { themeMode: "dark", fontFamily: "Inter", accentColor: "#abc", codeFontFamily: "Plex" },
  });
  const data = {};
  const prefKey = "blobPages.browserPreferences.v1";
  let allowed = false;
  const responder = message => {
    if (message.type !== "save-preferences") return host.responder(message);
    const previous = data[prefKey] || { revision: 0, preferences: {} };
    data[prefKey] = { revision: previous.revision + 1, preferences: { ...previous.preferences, ...message.preferences } };
    return allowed
      ? { ...host.responder(message), browserPreferences: data[prefKey] }
      : { ok: true, localOnly: true, browserPreferences: data[prefKey] };
  };
  const first = publicationBrowserDom(responder, data);
  const document = first.dom.window.document;
  (await waitForElement(document, ".blob-pages-button")).click();
  const menu = document.querySelector(".blob-pages-menu");
  menu.querySelector(".blob-pages-theme-input").click();
  menu.querySelector(".blob-pages-watermark-input").click();
  const font = menu.querySelector(".blob-pages-font-input");
  font.value = "";
  font.dispatchEvent(new first.dom.window.Event("input", { bubbles: true }));
  font.dispatchEvent(new first.dom.window.Event("blur"));
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(data[prefKey].preferences)), { themeMode: "light", hideAnytypeWatermark: false, fontFamily: null });
  assert.equal(document.documentElement.classList.contains("blob-pages-light"), true);
  assert.equal(font.value, "Inter", "clearing overrides restores the actual synced value");
  assert.equal(host.state.preferences.fontFamily, "Obsolete", "without consent the host stays unchanged");
  const second = publicationBrowserDom(responder, data);
  const reloaded = second.dom.window.document;
  (await waitForElement(reloaded, ".blob-pages-button")).click();
  assert.equal(reloaded.documentElement.classList.contains("blob-pages-light"), true);
  assert.equal(reloaded.querySelector(".blob-pages-watermark-input").checked, false);
  assert.equal(reloaded.querySelector(".blob-pages-font-input").value, "Inter");
  const stale = host.responder({ type: "get-settings" });
  second.storageListeners[0]({ blobPagesSettingsCacheV3: { newValue: { response: stale } } }, "local");
  assert.equal(reloaded.documentElement.classList.contains("blob-pages-light"), true, "stale cache cannot replace local edits");
  allowed = true;
  // Simulate the app changing the default while the second tab is open.
  host.state.synced.fontFamily = "Libron";
  second.storageListeners[0]({ blobPagesSettingsCacheV3: { newValue: { response: host.responder({ type: "get-settings" }) } } }, "local");
  assert.equal(reloaded.querySelector(".blob-pages-font-input").value, "Libron");
  reloaded.querySelector(".blob-pages-sync-button").click();
  await flush();
  assert.equal(reloaded.documentElement.classList.contains("blob-pages-light"), true);
  assert.equal(reloaded.querySelector(".blob-pages-watermark-input").checked, false);
  assert.equal(reloaded.querySelector(".blob-pages-accent-input").value, "#123456", "untouched fields inherit BlobUI defaults");
});
