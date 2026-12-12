const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise the actual event handlers without opening a browser or desktop window.
const elements = new Map();
let activeElement = null;
function element(id) {
  if (!elements.has(id)) {
    const classes = new Set();
    elements.set(id, {
      id,
      value: '', type: ['connection-key', 'advanced-api-key'].includes(id) ? 'password' : 'text',
      selectionStart: 0, selectionEnd: 0,
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      textContent: '', hidden: true, children: [], attributes: {}, style: { setProperty() {} }, dataset: {},
      clientHeight: 500, scrollHeight: 500,
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name),
        toggle(name, active) { active ? classes.add(name) : classes.delete(name); },
      },
      handlers: {}, files: [], clickCount: 0,
      addEventListener(name, handler) {
        const previous = this.handlers[name];
        this.handlers[name] = previous ? (...args) => {
          const previousResult = previous(...args);
          const result = handler(...args);
          return result === undefined ? previousResult : result;
        } : handler;
      },
      removeEventListener(name, handler) { if (this.handlers[name] === handler) delete this.handlers[name]; },
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; if (name === 'src') this.src = undefined; },
      click() { this.clickCount += 1; if (this.handlers.click) this.handlers.click({ target: this }); },
      getAttribute(name) { return this.attributes[name] || null; },
      appendChild(child) { this.children.push(child); },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = [...children]; },
      contains(target) { return target === this || this.children.includes(target); },
      closest() { return null; },
      getClientRects() { return this.hidden ? [] : [{}]; },
      focus() { this.focused = true; activeElement = this; },
      querySelector(selector) {
        if (id === 'kanban-select' && selector === '[aria-haspopup="listbox"]') return element('kanban-view-style');
        if (id === 'kanban-select' && selector === '[role="listbox"]') return element('kanban-style-options');
        if (id === 'kanban-view-style' && selector === '[data-pick-value]') return element('kanban-style-value');
        const match = selector.match(/^\[data-shortcut-action="([^"]+)"\]$/);
        if (id === 'keybind-list' && match) {
          return this.children.flatMap(row => row.children).find(child => child.dataset.shortcutAction === match[1]) || element(id + selector);
        }
        return element(id + selector);
      },
      querySelectorAll() { return this.children; },
    });
  }
  return elements.get(id);
}
const calls = [];
const logLines = [];
const savedSettings = [];
const savedUpdaterSettings = [];
const savedShortcuts = [];
const releaseNotesScenarioArg = process.argv.find(argument => argument.startsWith('--release-notes-scenario='));
const releaseNotesScenario = releaseNotesScenarioArg ? releaseNotesScenarioArg.split('=', 2)[1] : null;
const startupModeScenarioArg = process.argv.find(argument => argument.startsWith('--startup-mode='));
const startupModeScenario = startupModeScenarioArg ? startupModeScenarioArg.split('=', 2)[1] : null;
const loadErrorScenarioArg = process.argv.find(argument => argument.startsWith('--load-error-scenario='));
const loadErrorScenario = loadErrorScenarioArg ? loadErrorScenarioArg.split('=', 2)[1] : null;
const releaseNotesPayload = releaseNotesScenario && releaseNotesScenario !== 'parse-error'
  ? { version: '1.2.0', markdown: '# Fixture release notes', imageManifest: 'images: []' }
  : releaseNotesScenario === 'parse-error' ? { version: '1.2.0', markdown: '# Fixture release notes', imageManifest: 'invalid: [' } : null;
let deferStartupReleaseNotes = releaseNotesScenario === 'slow-startup';
let pendingStartupReleaseNotesResolve = null;
const releaseNotesAcknowledgements = [];
const updaterPrefs = {
  installDirectory: '%APPDATA%\\anytype',
  startupMode: "off",
  automaticUpdatesEnabled: false,
  automaticChecksEnabled: !!releaseNotesScenario,
};
let updaterCheckState = {
  currentVersion: '1.0.0', latestVersion: null, updateAvailable: false,
  lastCheckedAt: null, status: 'current', message: "You're up to date.",
};
let updaterApplyState = { ...updaterCheckState };
let selectedFolder = null;
let recoveryCompleted = false;
const recoveryRequests = [];
let deferGeneralSave = false;
let pendingGeneralSaveResolve = null;
let deferShortcutLoad = false;
let pendingShortcutLoadResolve = null;
let deferLatestReleaseNotes = false;
let pendingLatestReleaseNotesResolve = null;
let deferUpdateApply = false;
let pendingUpdateApplyReject = null;
let rebuildListener = null;
let backgroundErrorListener = null;
const timers = new Map();
const intervals = [];
let nextTimerId = 1;
let saveError = null;
let connectionError = null;
let kanbanRefreshError = null;
const connectionRequests = [];
const acceptedKanbanRefreshes = [];
const fileReaders = [];
let delayFileRead = false;
let copiedLogs = '';
let copyError = false;
const rolloutStorageData = new Map([['blobui.experimentRollouts.v1', JSON.stringify({ version: 1, experiments: { background: 1100, fullscreen: 1100, liquidGlass: 1100 } })]]);
const rolloutStorage = {
  getItem(key) { return rolloutStorageData.has(key) ? rolloutStorageData.get(key) : null; },
  setItem(key, value) { rolloutStorageData.set(key, String(value)); },
  removeItem(key) { rolloutStorageData.delete(key); },
};
const context = {
  localStorage: rolloutStorage,
  Event,
  queueMicrotask,
  navigator: { clipboard: { async writeText(text) { if (copyError) throw new Error('Clipboard unavailable.'); copiedLogs = text; } } },
  document: {
    handlers: {},
    get activeElement() { return activeElement; },
    addEventListener(name, handler) {
      const previous = this.handlers[name];
      this.handlers[name] = previous ? (...args) => {
        const previousResult = previous(...args);
        const result = handler(...args);
        return result === undefined ? previousResult : result;
      } : handler;
    },
    removeEventListener() {},
    documentElement: element('root'),
    getElementById: element,
    querySelector: selector => selector === '.page-content' ? element('page-content') : null,
    createElement: () => element('row-' + elements.size),
    createElementNS: () => element('svg-' + elements.size),
    querySelectorAll: () => ['accent-hue', 'accent-saturation', 'accent-brightness', 'native-accent', 'accent-value', 'font-family', 'code-font-family', 'reduced-motion', 'tab-hover-effect', 'link-hover-effect', 'object-mention-hover-effect', 'install-directory', 'startup-mode', 'automatic-updates-enabled', 'automatic-checks-enabled', 'advanced-api-key', 'advanced-api-ip', 'advanced-api-port'].map(element),
  },
  CSS: { supports: () => true },
  atob,
  FileReader: class {
    readAsDataURL(file) {
      this.result = file.dataUrl;
      fileReaders.push(this);
      if (!delayFileRead) setImmediate(() => this.onload && this.onload());
    }
  },
  createImageBitmap: async file => ({ width: file.width || 1600, height: file.height || 900, close() { file.closed = true; } }),
  window: {
    handlers: {},
    CSS: { supports: () => true },
    setInterval(callback, delay) { intervals.push({ callback, delay }); return intervals.length; },
    setTimeout(callback, delay) {
      const id = nextTimerId++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(name, handler) { const previous = this.handlers[name]; this.handlers[name] = previous ? (...args) => { previous(...args); handler(...args); } : handler; },
    dispatchEvent(event) { this.handlers[event.type]?.(event); return true; },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    __TAURI__: {
      event: { async listen(name, handler) {
        if (name === 'blobui-rebuild-custom-css') rebuildListener = handler;
        else if (name === 'blobui-background-error') backgroundErrorListener = handler;
        else if (name === 'blobui-saved-state-changed') return () => {};
        else assert.equal(name, 'blobui-show-onboarding');
      } },
      core: { async invoke(name, args) {
      calls.push(name);
      if (name === "append_settings_log") return logLines.push(args.line);
      if (name === 'get_keyboard_shortcuts') {
        if (deferShortcutLoad) return new Promise(resolve => { pendingShortcutLoadResolve = resolve; });
        return [
          { action: 'openSettings', code: 'Numpad1', ctrl: false, alt: false, shift: false, meta: false },
          { action: 'rebuildCss', code: 'KeyR', ctrl: false, alt: true, shift: false, meta: false },
          { action: 'openComponentCatalog', code: 'F10', ctrl: false, alt: false, shift: false, meta: false },
          { action: 'openLiquidGlassCatalog', code: 'F1', ctrl: false, alt: false, shift: false, meta: false },
          { action: 'showOnboarding', code: 'F8', ctrl: false, alt: false, shift: false, meta: false },
          { action: 'simulateUpdate', code: 'F9', ctrl: false, alt: false, shift: false, meta: false },
          { action: 'showRestartButton', code: 'F4', ctrl: false, alt: false, shift: false, meta: false },
          { action: 'quitSettings', code: 'KeyQ', ctrl: true, alt: false, shift: false, meta: false },
        ];
      }
      if (name === 'save_keyboard_shortcuts') {
        savedShortcuts.push(args.shortcuts);
        return args.shortcuts;
      }
      if (name === 'get_anytype_version') return 'Anytype 0.1.0';
      if (name === 'select_anytype_folder') return selectedFolder;
      if (name === 'recover_install_directory') {
        recoveryRequests.push(args.installDirectory);
        recoveryCompleted = true;
        Object.assign(updaterPrefs, { installDirectory: args.installDirectory });
        return;
      }
      if (name === 'reveal_api_key') return 'fixture-revealed-key';
      if (name === 'reload_custom_themes') return { cssRebuilt: true, state: {
        theme: 'dark', themeCss: '', previewTheme: 'dark', themeDiagnostics: [], customThemes: [], themeDirectory: 'Settings/themes/built-in-themes',
      } };
      // External refresh behavior is covered by saved-state-refresh.test.cjs.
      if (name === 'get_saved_state_snapshot') return new Promise(() => {});
      if (name === 'get_app_state') {
        if (loadErrorScenario && !recoveryCompleted) throw new Error('BlobUI data.json is not valid JSON.');
        return {
        ready: true, theme: 'dark', onboardingComplete: true,
        apiPort: 31009, apiIp: '', hasSavedApiKey: true, startupMode: startupModeScenario || 'off',
        defaultBannerPreview: 'data:image/png;base64,default-preview',
        settings: {
          fontFamily: 'Libron', codeFontFamily: 'Consolas', accentColor: 'Blob Pink', developerMode: true,
          bannerImage: '',
          tabHoverEffect: false, linkHoverEffect: false, objectMentionHoverEffect: false,
          codexIntegration: { objectMentions: {
            spaces: { all: false, items: [] },
            types: { all: false, items: [{ spaceId: 'space-1', id: 'task', name: 'Task', space: 'Workspace' }] },
          } },
        },
        };
      }
      if (name === 'get_updater_state') {
        if (loadErrorScenario === 'preferences' && !recoveryCompleted) throw new Error('The saved BlobUI updater settings are not valid JSON.');
        return {
        ...updaterPrefs, currentVersion: '1.0.0', latestVersion: null, updateAvailable: false,
        lastCheckedAt: null, status: 'idle', message: null,
        };
      }
      if (name === 'get_release_notes') {
        if (deferStartupReleaseNotes) return new Promise(resolve => { pendingStartupReleaseNotesResolve = resolve; });
        return releaseNotesPayload;
      }
      if (name === 'get_latest_release_notes') {
        if (deferLatestReleaseNotes) return new Promise(resolve => { pendingLatestReleaseNotesResolve = resolve; });
        return {
        version: releaseNotesScenario === 'history' ? '1.2.0' : '1.4.0',
        markdown: '# Latest fixture notes', imageManifest: 'images: []',
        };
      }
      if (name === 'get_adjacent_release_notes') {
        if (releaseNotesScenario === 'offline') throw new Error('offline');
        if (releaseNotesScenario === 'history' && args.older) return {
          version: '1.1.0', tag: 'v1.1.0', markdown: '# Older fixture notes', imageManifest: 'images: []',
        };
        return null;
      }
      if (name === 'get_release_note_image') return 'data:image/png;base64,fixture';
      if (name === 'acknowledge_release_notes') {
        releaseNotesAcknowledgements.push(args.version);
        return true;
      }
      if (name === 'save_updater_settings') {
        Object.assign(updaterPrefs, args.settings);
        savedUpdaterSettings.push({ ...args.settings });
        return { ...updaterPrefs, ...updaterCheckState };
      }
      if (name === 'check_for_updates') return { ...updaterPrefs, ...updaterCheckState };
      if (name === 'apply_update') {
        if (deferUpdateApply) return new Promise((resolve, reject) => { pendingUpdateApplyReject = reject; });
        return { ...updaterPrefs, ...updaterApplyState };
      }
      if (name === 'uninstall_blobui') throw new Error('Uninstall fixture failed.');
      if (name === 'simulate_update') return {
        ...updaterPrefs, currentVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true,
        lastCheckedAt: null, status: 'simulated', message: 'Preview update available.',
      };
      if (name === 'configure_connection') {
        connectionRequests.push(args.connection);
        if (connectionError) throw new Error(connectionError);
      }
      if (name === 'save_settings') {
        savedSettings.push(args.settings);
        if (saveError) throw new Error(saveError);
        if (deferGeneralSave) return new Promise(resolve => { pendingGeneralSaveResolve = resolve; });
        return { calendarStatus: 'cached' };
      }
      if (name === 'refresh_kanban_results') {
        if (kanbanRefreshError) throw new Error(kanbanRefreshError);
        return { revision: 'kanban-refresh-revision', calculatedAt: '2026-11-27T12:00:00Z', categories: 1, info: [] };
      }
    } } },
  },
};
const flush = () => new Promise(resolve => setImmediate(resolve));
function finishReleaseNotesTransition() {
  const pending = [...timers.entries()].find(([, timer]) => timer.delay === 140);
  assert(pending, 'Closing release notes must schedule the modal exit transition.');
  timers.delete(pending[0]);
  pending[1].callback();
}
const input = async (id, value) => {
  element(id).value = value;
  await element(id).handlers.input();
};
const changeToggle = async (id, checked) => {
  element(id).checked = checked;
  await element(id).handlers.change();
};
const status = () => element('status-message').textContent;
// DOM contracts are exercised against mounted components in markup-contract.test.cjs.
const settingsCss = fs.readFileSync(path.join(__dirname, '../ui/styles.css'), 'utf8');
for (const shortcut of ['openSettings', 'rebuildCss', 'openComponentCatalog', 'openLiquidGlassCatalog', 'showOnboarding', 'simulateUpdate', 'quitSettings', 'showRestartButton']) assert.match(fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8'), new RegExp(`\\"${shortcut}\\"`));
assert.match(settingsCss, /\.space-preview-row[^}]*font-family:\s*var\(--font-interface\)/);
assert.match(settingsCss, /\.visibility-field\s*\{[^}]*width:\s*min\(54%, 420px\)/);
assert.match(settingsCss, /\.visibility-field:hover \.visibility-toggle/);
assert.match(settingsCss, /\.visibility-field:focus-within \.visibility-toggle/);
assert.match(settingsCss, /\.visibility-field\[data-filled="true"\] \.visibility-toggle/);
assert.match(settingsCss, /\.visibility-toggle:focus-visible/);
const confirmationDialogStyles = settingsCss.match(/\.confirm-dialog\s*\{([^}]*)\}/)?.[1] || '';
assert(!/opacity\s*:\s*0/.test(confirmationDialogStyles) && !/transform\s*:\s*translateY/.test(confirmationDialogStyles), 'The confirmation dialog stays visible when reduced motion disables animations.');
assert.match(settingsCss, /data-reduced-motion="true"[^}]*\.confirm-dialog[^}]*animation:\s*none/, 'Reduced Motion must disable confirmation animations.');
assert.match(settingsCss, /\.update-now-button\s*\{[^}]*color:\s*var\(--accent\)/);
assert.match(settingsCss, /\.sidebar-actions\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/, 'Sidebar actions stack as a column so hidden controls collapse.');
assert.match(settingsCss, /\.danger-button\s*\{[^}]*background:\s*#b8323c/);
assert.match(settingsCss, /\.danger-button:hover:not\(:disabled\)\s*\{[^}]*background:\s*#942630/);
assert(!settingsCss.includes('`n'), 'The stylesheet must contain real line breaks rather than literal PowerShell escapes.');
assert.match(fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8'), /5 \* 60 \* 1000/);

(async () => {
  const { bindVisibilityField } = require('../ui/shared/visibility-field-controller.js');
  context.window.VisibilityField = { bind: options => bindVisibilityField({ ...options, document: context.document }) };
  const modalController = require('../ui/shared/modal-controller.js');
  context.window.BlobUI = context.window.BlobUI || {};
  const rolloutBundle = require('esbuild').buildSync({
    entryPoints: [path.join(__dirname, '../ui/experiment-rollouts.js')],
    bundle: true, format: 'iife', globalName: 'ExperimentRolloutsModule', platform: 'browser', write: false,
  }).outputFiles[0].text;
  vm.runInNewContext(rolloutBundle + '\nwindow.BlobUI.ExperimentRollouts = ExperimentRolloutsModule;', context);
  context.window.BlobUI.createModalController = options => modalController.createModalController({ ...options, environment: context.window });
  context.window.BlobUI.closeOpenModals = modalController.closeOpenModals;
  const { createEditSession } = require('../ui/state/edit-session.js');
  context.window.BlobUI.createEditSession = createEditSession;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../ui/anyblob-draft.js'), 'utf8')
    .replace(/^export function /, 'function ') + '\nwindow.BlobUI.AnyblobDraft = createAnyblobDraft();', context);
  if (releaseNotesScenario) {
    context.window.BlobUI.Markdown = {
      parseImageManifest(value) {
        if (releaseNotesScenario === 'parse-error') throw new Error('Invalid image manifest.');
        assert.equal(value, 'images: []');
        return {};
      },
      render(markdown) { return `<p>${markdown}</p>`; },
    };
  }
  if (!context.window.BlobUI.Markdown) {
    context.window.BlobUI.Markdown = {
      parseImageManifest() { return {}; },
      render(markdown) { return `<p>${markdown}</p>`; },
    };
  }
  let helperState = { settings: { font: 'Libron' }, connection: { port: 31009 } };
  const helperSession = context.window.BlobUI.createEditSession({
    read: () => helperState,
    restore: snapshot => { helperState = snapshot; },
    equals: (left, right) => JSON.stringify(left) === JSON.stringify(right),
  });
  assert.equal(helperSession.isDirty(), false, 'A new edit session starts at its saved baseline.');
  helperState.settings.font = 'Arial';
  helperState.connection.port = 31010;
  helperSession.commit({ connection: { port: 31010 } });
  assert.equal(helperSession.isDirty(), true, 'A partial save advances only its saved baseline section.');
  helperSession.discard();
  assert.equal(JSON.stringify(helperState), JSON.stringify({ settings: { font: 'Libron' }, connection: { port: 31010 } }), 'Undo restores unsaved sections while retaining successful partial saves.');
  // Layout is covered by the real-browser suite.
  // The formula page has its own browser and storage tests. Keep this form
  // harness independent of its DOM while retaining a stable edit snapshot.
  context.window.BlobUI.CodexPage = {
    normalize: value => value || { spaces: {} },
    init() {}, render() {}, show() {}, setLocked() {},
  };
  context.window.BlobUI.FormulaPage = {
    read: () => ({ version: 2, display: 'balanced', definitions: [] }),
    acceptRefresh(result) { acceptedKanbanRefreshes.push(result); },
    restore() {}, init() {}, setLocked() {}, refresh() {}, reload() {}, async load() {},
  };
  // Use the real shared picker; browser coverage verifies its layout and keyboard behavior.
  for (const value of ['default', 'balanced', 'compact']) {
    const option = element('kanban-option-' + value);
    option.dataset.value = value;
    option.querySelector('.kanban-option-label').textContent = value[0].toUpperCase() + value.slice(1);
    element('kanban-style-options').append(option);
  }
  context.window.document = context.document;
  const { attachScrollbar } = require('../ui/shared/scrollbar-controller.js');
  context.window.BlobUI.Scrollbar = { attach: (container, contentSelector) => attachScrollbar(container, contentSelector, context.window) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../ui/reload-controller.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../ui/saved-state.js'), 'utf8'), context);
  const logStoreModule = require('../ui/state/log-store.js');
  context.window.BlobUI.LogStore = { create: logStoreModule.createLogStore, isConnectionFailure: logStoreModule.isConnectionFailure };
  context.createNativeService = require('../ui/native-service.js').createNativeService;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../ui/external-links.js'), 'utf8'), context);
  let viewState = { page: 'preferences', calendarTab: 0, kanbanTab: 0, releaseChannel: 'release', releaseChannelDisabled: true };
  context.view = {
    updateSettingsFields(values) {
      for (const [id, value] of Object.entries(values)) element(id)[typeof value === 'boolean' ? 'checked' : 'value'] = value;
    },
    getSnapshot() { return viewState; },
    update(patch) {
      viewState = { ...viewState, ...patch };
      if ('page' in patch) {
        const pages = { preferences: 'Preferences', accessibility: 'Accessibility', 'calendar-events': 'Calendar Events',
          'kanban-views': 'Kanban Views', advanced: 'Advanced Settings', codex: 'Anyblob' };
        for (const name of Object.keys(pages)) {
          const selected = patch.page === name;
          element(name + '-page').hidden = !selected;
          element(name + '-nav').classList.toggle('active', selected);
          element(name + '-nav').setAttribute('aria-current', selected ? 'page' : 'false');
        }
        element('page-title').textContent = pages[patch.page];
      }
      if ('saveVisible' in patch) {
        Object.assign(element('save-button'), { hidden: !patch.saveVisible, disabled: patch.saveDisabled });
        Object.assign(element('discard-button'), { hidden: !patch.saveVisible, disabled: patch.discardDisabled });
        element('save-button').classList.toggle('busy', patch.saveBusy);
        element('save-button.save-label').textContent = patch.saveBusy ? 'Saving…' : 'Save changes';
      }
      if ('backgroundExperiment' in patch) element('background-experiment').value = patch.backgroundExperiment;
      if ('backgroundExperimentEffective' in patch) element('window-background').hidden = patch.backgroundExperimentEffective === 'disabled';
      if ('copyLogsCopied' in patch) element('copy-logs').dataset.copied = String(patch.copyLogsCopied);
      if ('logOpen' in patch) {
        element('log-popup').hidden = !patch.logOpen;
        element('log-button').setAttribute('aria-expanded', String(patch.logOpen));
      }
      if ('helpOpen' in patch) {
        element('help-popup').hidden = !patch.helpOpen;
        element('help-button').setAttribute('aria-expanded', String(patch.helpOpen));
      }
      if ('startupMode' in patch) element('startup-mode').value = patch.startupMode;
      if ('startupModeDisabled' in patch) element('startup-mode').disabled = patch.startupModeDisabled;
      if ('kanbanStyle' in patch) element('kanban-view-style').value = patch.kanbanStyle;
      if ('kanbanStyleDisabled' in patch) element('kanban-view-style').disabled = patch.kanbanStyleDisabled;
      if ('logRows' in patch) {
        element('log-entries').replaceChildren(...patch.logRows.map(({ level, text }) => {
          const row = context.document.createElement('p');
          row.className = 'log-entry ' + level;
          row.textContent = text;
          return row;
        }));
        element('log-control').hidden = !patch.logRows.length;
        element('log-button').hidden = !patch.logRows.length;
        element('log-button').dataset.severity = patch.logSeverity;
        element('log-label').textContent = patch.logSeverity === 'error' ? 'Errors and logs'
          : patch.logSeverity === 'warning' ? 'Warnings and logs' : 'Logs';
      }
      if ('shortcutRows' in patch) {
        element('keybind-list').replaceChildren(...patch.shortcutRows.map(({ action, label, fixed, capturing, shortcut }) => {
          const row = context.document.createElement('div');
          const name = element('keybind-label-' + action);
          name.textContent = label;
          const button = element('keybind-button-' + action);
          if (!fixed) {
            button.dataset.shortcutAction = action;
            button.setAttribute('aria-pressed', String(capturing));
            button.handlers.click = () => context.testApp.beginShortcutCapture(action);
          }
          button.textContent = capturing ? 'Press a shortcut…' : shortcut || 'Unavailable';
          row.append(name, button);
          return row;
        }));
      }
      if ('blobuiVersionLabel' in patch) element('blobui-version').textContent = patch.blobuiVersionLabel;
      if ('anytypeVersionLabel' in patch) element('anytype-version').textContent = patch.anytypeVersionLabel;
      if ('updateVersionText' in patch) element('update-version').textContent = patch.updateVersionText;
      if ('updateStatusText' in patch) element('update-status').textContent = patch.updateStatusText;
      if ('updateStatusError' in patch) element('update-status').classList.toggle('error', patch.updateStatusError);
      if ('checkUpdatesLabel' in patch) element('check-updates-button').textContent = patch.checkUpdatesLabel;
      if ('checkUpdatesDisabled' in patch) element('check-updates-button').disabled = patch.checkUpdatesDisabled;
      if ('updateNowVisible' in patch) element('update-now-button').hidden = !patch.updateNowVisible;
      if ('updateNowDisabled' in patch) element('update-now-button').disabled = patch.updateNowDisabled;
      if ('updateNowTitle' in patch) {
        element('update-now-button').title = patch.updateNowTitle;
        element('update-now-button').setAttribute('aria-label', patch.updateNowTitle);
      }
      if ('updaterControlsDisabled' in patch) {
        element('automatic-updates-enabled').disabled = patch.updaterControlsDisabled;
        element('automatic-checks-enabled').disabled = patch.updaterControlsDisabled;
      }
      if ('automaticUpdatesChecked' in patch) element('automatic-updates-enabled').checked = patch.automaticUpdatesChecked;
      if ('automaticChecksChecked' in patch) element('automatic-checks-enabled').checked = patch.automaticChecksChecked;
      if ('backupActionsDisabled' in patch) {
        element('create-blob-backup-button').disabled = patch.backupActionsDisabled;
        element('import-blob-backup-button').disabled = patch.backupActionsDisabled;
      }
      if ('blobBackupStatusText' in patch) element('blob-backup-status').textContent = patch.blobBackupStatusText;
      if ('blobBackupStatusError' in patch) element('blob-backup-status').classList.toggle('error', patch.blobBackupStatusError);
      if ('installDirectoryValue' in patch) element('install-directory').value = patch.installDirectoryValue;
      if ('installDirectoryDisabled' in patch) element('install-directory').disabled = patch.installDirectoryDisabled;
      if ('installDirectoryInvalid' in patch) element('install-directory').classList.toggle('invalid', patch.installDirectoryInvalid);
      if ('installDirectoryBusy' in patch) {
        if (patch.installDirectoryBusy) element('install-directory').setAttribute('aria-busy', 'true');
        else element('install-directory').removeAttribute('aria-busy');
      }
      if ('clearCacheDisabled' in patch) element('clear-cache-button').disabled = patch.clearCacheDisabled;
      if ('uninstallDisabled' in patch) element('uninstall-button').disabled = patch.uninstallDisabled;
      if ('updaterSettingsError' in patch) element('updater-settings-error').textContent = patch.updaterSettingsError;
      if ('bannerChooseLabel' in patch) element('choose-banner-image').textContent = patch.bannerChooseLabel;
      if ('bannerControlsDisabled' in patch) {
        element('choose-banner-image').disabled = patch.bannerControlsDisabled;
        element('reset-banner-image').disabled = patch.bannerControlsDisabled;
      }
      if ('bannerResetVisible' in patch) element('reset-banner-image').hidden = !patch.bannerResetVisible;
      if ('releaseNotesMedia' in patch) {
        element('release-notes-content').innerHTML = patch.releaseNotesMedia
          ? context.window.BlobUI.Markdown.render(patch.releaseNotesMedia.markdown, patch.releaseNotesMedia) : '';
      }
    },
  };
  const appSource = fs.readFileSync(path.join(__dirname, '../ui/app.js'), 'utf8');
  context.testApp = vm.runInNewContext(appSource.replace(/^export function /, 'function ') + '\nstartSettingsApp({ createNativeService, view });', context);
  for (const name of ['preferences', 'accessibility', 'advanced']) {
    element(name + '-nav').handlers.click = () => context.testApp.showSettingsPage(name);
  }
  for (const id of ['native-accent', 'include-selections', 'reduced-motion', 'tab-hover-effect', 'link-hover-effect', 'object-mention-hover-effect', 'collapsed-categories', 'calendar-colors-enabled']) {
    element(id).handlers.change = () => context.testApp.changeSettingField(id, element(id).checked);
  }
  for (const id of ['accent-value', 'font-family', 'code-font-family']) {
    element(id).handlers.input = () => context.testApp.changeSettingField(id, element(id).value);
  }
  element('save-button').handlers.click = () => context.testApp.save();
  element('kanban-view-style').handlers.change = () => context.testApp.changeKanbanStyle(element('kanban-view-style').value);
  element('discard-button').handlers.click = () => context.testApp.openDiscardConfirmation();
  element('install-directory').handlers.click = () => context.testApp.selectAnytypeFolder();
  element('install-directory').handlers.input = () => context.testApp.changeInstallDirectory(element('install-directory').value);
  element('automatic-updates-enabled').handlers.change = () => context.testApp.changeUpdaterSetting('automaticUpdatesEnabled', element('automatic-updates-enabled').checked);
  element('automatic-checks-enabled').handlers.change = () => context.testApp.changeUpdaterSetting('automaticChecksEnabled', element('automatic-checks-enabled').checked);
  element('clear-cache-button').handlers.click = () => context.testApp.clearCache();
  element('check-updates-button').handlers.click = () => context.testApp.checkUpdatesAction();
  element('update-now-button').handlers.click = () => context.testApp.applyUpdate();
  element('create-blob-backup-button').handlers.click = () => context.testApp.createBlobBackup();
  element('import-blob-backup-button').handlers.click = () => context.testApp.importBlobBackup();
  element('uninstall-button').handlers.click = () => context.testApp.openUninstallConfirmation();
  element('choose-banner-image').handlers.click = () => context.testApp.chooseBannerImage();
  element('reset-banner-image').handlers.click = () => context.testApp.resetBannerImage();
  const apiModalButtons = ['api-key-removal-close', 'api-key-removal-undo', 'api-key-removal-save'];
  const discardModalButtons = ['discard-confirmation-close', 'discard-confirmation-undo'];
  const uninstallModalButtons = ['uninstall-close', 'uninstall-cancel', 'uninstall-confirm'];
  const releaseNotesButtons = ['release-notes-close', 'release-notes-previous', 'release-notes-after'];
  [...apiModalButtons, ...discardModalButtons, ...releaseNotesButtons].forEach(id => { element(id).hidden = false; });
  element('api-key-removal-dialog').hidden = false;
  element('api-key-removal-dialog').children.push(...apiModalButtons.map(element));
  element('discard-confirmation-dialog').hidden = false;
  element('discard-confirmation-dialog').children.push(...discardModalButtons.map(element));
  element('release-notes-dialog').hidden = false;
  element('release-notes-dialog').children.push(...releaseNotesButtons.map(element));
  assert.equal(element('log-button').hidden, true, 'Logs stay hidden before any messages arrive.');
  await flush();
  for (let turn = 0; turn < 10 && element('automatic-updates-enabled').disabled; turn += 1) await flush();
  assert.equal(element('automatic-updates-enabled').disabled, false, 'Updater controls unlock after saved App Settings load.');
  if (startupModeScenario) {
    for (let turn = 0; turn < 10 && ![...timers.values()].some(timer => timer.delay === 1600); turn += 1) await flush();
    assert([...timers.values()].some(timer => timer.delay === 1600), 'Autostart delays the initial metadata refresh by 1.6 seconds.');
    const startupTimer = [...timers.entries()].find(([, timer]) => timer.delay === 1600);
    timers.delete(startupTimer[0]);
  }
  if (loadErrorScenario) {
    assert.match(status(), /not valid JSON/, 'The original state-load failure remains visible.');
    assert.equal(element('install-directory').disabled, false, 'The folder picker remains available after a profile load error.');
    assert.equal(element('startup-mode').disabled, true, 'Other updater controls stay disabled until the profile loads.');
    selectedFolder = 'C:\\Recovered Anytype';
    await element('install-directory').handlers.click();
    assert.deepEqual(recoveryRequests, [selectedFolder], 'Selecting a valid profile invokes the recovery command.');
    assert.equal(context.window.appReady, true, 'The selected profile is loaded after recovery.');
    assert.equal(element('install-directory').value, selectedFolder);
    assert.equal(status(), 'Settings loaded from this device.');
    console.log(`Profile recovery after ${loadErrorScenario} load errors passed.`);
    return;
  }
  if (releaseNotesScenario) {
    assert(calls.includes('get_release_notes'), 'Startup checks for pending release notes.');
    if (releaseNotesScenario === 'slow-startup') {
      assert.equal(context.window.appReady, true, 'Settings become usable before the pending changelog request completes.');
      assert.equal(calls.includes('onboarding_ready'), true, 'The frontend finishes startup while release notes load.');
      assert.equal(element('release-notes-backdrop').hidden, true, 'A slow startup changelog does not block Settings.');
      assert.equal(status(), 'Settings loaded from this device.');
      assert.equal(typeof pendingStartupReleaseNotesResolve, 'function');
      deferStartupReleaseNotes = false;
      pendingStartupReleaseNotesResolve(releaseNotesPayload);
      await flush();
      await flush();
      assert.equal(element('release-notes-backdrop').hidden, false, 'The changelog opens after its payload arrives.');
      assert.equal(element('release-notes-content').innerHTML, '<p># Fixture release notes</p>');
      console.log('Slow startup changelog loading does not delay Settings.');
      return;
    }
    if (releaseNotesScenario === 'parse-error') {
      assert.equal(element('release-notes-backdrop').hidden, true, 'Invalid notes do not open a partially rendered dialog.');
      assert.deepEqual(releaseNotesAcknowledgements, [], 'A parse failure leaves the release notes pending.');
      assert.equal(calls.filter(name => name === 'check_for_updates').length, 0, 'Automatic update checks wait while pending notes cannot be rendered.');
      assert.match(status(), /Could not display the release notes/, 'The render failure remains visible in Settings.');
      console.log('Release notes parse failures stay pending and block automatic update checks.');
      return;
    }

    assert.equal(element('release-notes-backdrop').hidden, false, 'Pending notes open the release notes dialog after startup.');
    assert.equal(activeElement, element('release-notes-dialog'), 'The release notes dialog opens with its scrollable content focused.');
    await flush();
    await flush();
    assert.equal(element('release-notes-version').textContent, 'Version 1.2.0', 'The displayed release version follows the selected notes.');
    assert.equal(element('release-notes-current-tag').hidden, false, 'The installed release is marked Current.');
    assert.equal(element('release-notes-latest-tag').hidden, releaseNotesScenario !== 'history', 'The latest-release marker follows the latest version request.');
    if (releaseNotesScenario === 'offline') {
      assert.equal(element('release-notes-previous').disabled, true, 'History navigation stays disabled when GitHub cannot be reached.');
    }
    if (releaseNotesScenario === 'history') {
      assert.equal(element('release-notes-previous').disabled, false, 'An available older release enables Previous.');
      element('release-notes-previous').handlers.click();
      await flush();
      await flush();
      assert.equal(element('release-notes-content').innerHTML, '<p># Older fixture notes</p>', 'Previous loads the earlier release notes.');
      assert.equal(element('release-notes-version').textContent, 'Version 1.1.0', 'The heading follows the historical release.');
      assert.equal(element('release-notes-current-tag').hidden, true, 'Historical releases are not marked Current.');
      assert.equal(element('release-notes-latest-tag').hidden, true, 'Historical releases are not marked Latest.');
      assert.equal(element('release-notes-after').disabled, false, 'Older notes enable the forward navigation button.');
      context.navigator.onLine = false;
      context.window.handlers.offline();
      assert.equal(element('release-notes-previous').disabled, true, 'Going offline disables cached Previous navigation.');
      assert.equal(element('release-notes-after').disabled, true, 'Going offline disables After navigation.');
      context.navigator.onLine = true;
      context.window.handlers.online();
      await flush();
      assert.equal(element('release-notes-after').disabled, false, 'Reconnecting enables After navigation.');
      element('release-notes-after').handlers.click();
      await flush();
      await flush();
      assert.equal(element('release-notes-content').innerHTML, '<p># Fixture release notes</p>', 'After returns to the newer notes.');
      assert.equal(element('release-notes-version').textContent, 'Version 1.2.0', 'Returning restores the newer release version heading.');
      assert.equal(element('release-notes-current-tag').hidden, false, 'Returning restores the Current marker.');
      assert.equal(element('release-notes-latest-tag').hidden, false, 'Returning restores the Latest marker.');
    }
    assert.deepEqual(releaseNotesAcknowledgements, [], 'Opening the dialog does not acknowledge the notes.');
    const updaterInterval = intervals.find(interval => interval.delay === 5 * 60 * 1000);
    assert(updaterInterval, 'Automatic update checks use a five-minute interval.');
    await updaterInterval.callback();
    assert.equal(calls.filter(name => name === 'check_for_updates').length, 0, 'Automatic update checks wait until the release notes are dismissed.');

    if (releaseNotesScenario === 'backdrop') element('release-notes-backdrop').handlers.pointerdown({ target: element('release-notes-backdrop') });
    else if (releaseNotesScenario === 'close-button') element('release-notes-close').handlers.click();
    else if (['escape', 'history', 'offline'].includes(releaseNotesScenario)) context.document.handlers.keydown({ key: 'Escape', preventDefault() {} });
    else throw new Error(`Unknown release notes scenario: ${releaseNotesScenario}`);
    assert.deepEqual(releaseNotesAcknowledgements, [], 'Closing starts the modal transition but does not acknowledge early.');
    finishReleaseNotesTransition();
    await flush();
    await flush();
    assert.deepEqual(releaseNotesAcknowledgements, ['1.2.0'], 'Dismissal acknowledges only after the modal has closed.');
    assert(calls.indexOf('acknowledge_release_notes') < calls.indexOf('check_for_updates'), 'The automatic update check resumes only after acknowledgement.');
    console.log(`Release notes ${releaseNotesScenario} dismissal lifecycle passed.`);
    return;
  }
  assert.equal(status(), 'Settings loaded from this device.');
  assert.equal(element('install-directory').value, '%APPDATA%\\anytype', 'App Settings load the configured Anytype data folder.');
  assert.equal(element('startup-mode').value, 'off', 'Startup is opt-in by default.');
  assert.equal(element('automatic-updates-enabled').checked, false);
  assert.equal(element('automatic-checks-enabled').checked, false);
  assert.equal(viewState.releaseChannel, 'release', 'Missing release channel settings default to Release.');
  context.testApp.changeReleaseChannel('invalid');
  assert.equal(viewState.releaseChannel, 'release', 'Unknown release channels are ignored.');
  const updaterInterval = intervals.find(interval => interval.delay === 5 * 60 * 1000);
  assert(updaterInterval, 'Automatic update checks use a five-minute interval.');
  element('advanced-nav').handlers.click();
  assert.equal(element('advanced-page').hidden, false, 'Advanced Settings shows all controls on one page.');
  assert.equal(element('page-title').textContent, 'Advanced Settings');
  const initialFolder = element('install-directory').value;
  await element('install-directory').handlers.click();
  assert.equal(element('install-directory').value, initialFolder, 'Canceling the folder picker preserves the selected folder.');
  selectedFolder = 'C:\\Chosen Anytype';
  await element('install-directory').handlers.click();
  assert.equal(element('install-directory').value, selectedFolder, 'Selecting a folder updates the field.');
  context.window.BlobUI.discardChanges();
  element('check-updates-button').handlers.click();
  await flush();
  assert.equal(calls.at(-1), 'check_for_updates', 'The manual update action checks for updates.');
  assert.equal(element('check-updates-button').textContent, "You're up to date");
  assert.equal(element('background-experiment').value, 'rollout');
  assert.equal(element('window-background').hidden, true);
  context.testApp.changeBackgroundExperiment('normal');
  assert.equal(element('window-background').hidden, false, 'Normal previews the background action.');
  context.window.BlobUI.discardChanges();
  assert.equal(element('background-experiment').value, 'rollout');
  assert.equal(element('window-background').hidden, true, 'Undo restores the experiment preview.');
  context.testApp.changeBackgroundExperiment('autostart-background');
  await element('save-button').handlers.click();
  assert.equal(savedSettings.at(-1).backgroundExperiment, 'autostart-background');
  assert.equal(element('save-button').hidden, true);
  context.testApp.changeBackgroundExperiment('normal');
  context.window.BlobUI.discardChanges();
  assert.equal(element('background-experiment').value, 'autostart-background', 'Undo uses the saved experiment variant.');
  const generalSavesBeforeUpdaterSave = savedSettings.length;
  await input('install-directory', 'C:\\BlobUI\\AnytypeData');
  context.testApp.changeStartupMode('background');
  await changeToggle('automatic-updates-enabled', true);
  await changeToggle('automatic-checks-enabled', true);
  context.testApp.changeReleaseChannel('dev');
  assert.equal(viewState.releaseChannel, 'dev', 'Selecting Dev Builds updates the updater draft.');
  assert.equal(element('save-button').hidden, false, 'App Settings edits use the shared Save action.');
  await element('save-button').handlers.click();
  assert.equal(savedUpdaterSettings.length, 1);
  assert.deepEqual(savedUpdaterSettings.at(-1), {
    installDirectory: 'C:\\BlobUI\\AnytypeData', startupMode: "background", startupModeNormal: "off", startupModeExperiment: "background", autoplayVideos: true, automaticUpdatesEnabled: true, automaticChecksEnabled: true, releaseChannel: 'dev',
  });
  assert.equal(savedSettings.length, generalSavesBeforeUpdaterSave, 'Saving App Settings does not rebuild custom.css.');
  assert.match(status(), /Loaded settings from the selected Anytype data folder/);
  assert.equal(element('save-button').hidden, true);
  await input('font-family', 'Arial');
  await input('install-directory', 'C:\\BlobUI\\OtherProfile');
  const updaterSavesBeforeMixedTarget = savedUpdaterSettings.length;
  await element('save-button').handlers.click();
  assert.match(status(), /Save or undo your appearance and Anytype API changes/);
  assert.equal(savedUpdaterSettings.length, updaterSavesBeforeMixedTarget, 'Changing data folders cannot save a stale appearance draft into the new profile.');
  element('discard-button').handlers.click();
  element('discard-confirmation-undo').handlers.click();
  finishRemovalTransition();
  assert.equal(element('font-family').value, 'Libron');
  assert.equal(element('install-directory').value, 'C:\\BlobUI\\AnytypeData');
  await changeToggle('automatic-updates-enabled', false);
  context.testApp.changeStartupMode('off');
  element('discard-button').handlers.click();
  element('discard-confirmation-undo').handlers.click();
  finishRemovalTransition();
  assert.equal(element('automatic-updates-enabled').checked, true, 'Undo restores saved App Settings toggles.');
  assert.equal(element('startup-mode').value, 'off', 'Undo restores the startup preference for the active experiment context.');
  context.testApp.changeReleaseChannel('release');
  assert.equal(viewState.releaseChannel, 'release', 'Changing Release Channel edits the updater draft.');
  context.window.BlobUI.discardChanges();
  assert.equal(viewState.releaseChannel, 'dev', 'Undo restores the saved Release Channel.');

  context.testApp.toggleHelp();
  assert.equal(element('help-popup').hidden, false, 'The Help button opens its mini-menu.');
  assert.equal(element('help-button').attributes['aria-expanded'], 'true');
  assert(element('help-whats-new').focused, 'Opening Help moves focus into the menu.');
  deferShortcutLoad = true;
  const shortcutReadCount = calls.filter(name => name === 'get_keyboard_shortcuts').length;
  context.testApp.openKeybinds();
  assert.equal(element('keybinds-backdrop').hidden, false, 'Keybinds opens with its cached bindings.');
  assert.equal(element('keybind-status').textContent, '');
  assert.equal(element('keybind-list').children.length, 9, 'Keybinds keeps its rows available while the app is open.');
  assert.equal(element('keybind-button-openComponentCatalog').textContent, 'F10');
  assert.equal(calls.filter(name => name === 'get_keyboard_shortcuts').length, shortcutReadCount, 'Opening Keybinds does not reload a saved list.');
  assert.equal(pendingShortcutLoadResolve, null);
  deferShortcutLoad = false;
  assert.equal(element('keybind-list').children.length, 9, 'Keybinds lists global shortcuts and the in-app reload shortcut.');
  assert.equal(element('keybind-button-openComponentCatalog').textContent, 'F10', 'The component catalog shortcut is listed.');
  assert.equal(element('keybind-status').textContent, '', 'Shortcut loading clears its status after success.');
  const shortcutButton = element('keybind-list').querySelector('[data-shortcut-action="showOnboarding"]');
  await shortcutButton.handlers.click();
  assert.equal(activeElement, element('keybind-list').querySelector('[data-shortcut-action="showOnboarding"]'), 'Shortcut capture keeps focus on the active action.');
  await context.document.handlers.keydown({
    key: 'z', code: 'KeyZ', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  const saveShortcutCall = calls.lastIndexOf('save_keyboard_shortcuts');
  assert(saveShortcutCall >= 0, 'A valid captured combination is persisted.');
  assert.equal(savedShortcuts.length, 1);
  assert.equal(JSON.stringify(savedShortcuts[0].find(binding => binding.action === 'showOnboarding')),
    JSON.stringify({ action: 'showOnboarding', code: 'KeyZ', ctrl: true, alt: true, shift: false, meta: false }));
  assert.equal(element('keybind-status').textContent, 'Shortcut saved.');
  await element('keybind-list').querySelector('[data-shortcut-action="openComponentCatalog"]').handlers.click();
  await context.document.handlers.keydown({
    key: 'F10', code: 'F10', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  assert.equal(savedShortcuts.at(-1).find(binding => binding.action === 'openComponentCatalog').ctrl, true, 'F10 can be reassigned and saved.');
  element('keybinds-close').handlers.click();
  finishRemovalTransition();

  deferLatestReleaseNotes = true;
  context.testApp.toggleHelp();
  element('help-whats-new').handlers.click();
  assert.equal(element('release-notes-backdrop').hidden, false, 'What’s New opens before the native changelog request finishes.');
  assert.equal(element('release-notes-status').textContent, 'Loading the latest changelog…');
  assert.equal(typeof pendingLatestReleaseNotesResolve, 'function');
  deferLatestReleaseNotes = false;
  pendingLatestReleaseNotesResolve({ version: '1.4.0', markdown: '# Latest fixture notes', imageManifest: 'images: []' });
  await flush();
  assert.equal(element('release-notes-content').innerHTML, '<p># Latest fixture notes</p>', 'The changelog text appears as soon as it arrives.');
  assert.equal(element('release-notes-status').hidden, true);
  context.document.handlers.keydown({ key: 'Escape', code: 'Escape', preventDefault() {} });
  finishReleaseNotesTransition();

  const realApplyCallsBeforeSimulation = calls.filter(name => name === 'apply_update').length;
  const realCheckCallsBeforeSimulation = calls.filter(name => name === 'check_for_updates').length;
  let componentShortcutPrevented = false;
  await context.document.handlers.keydown({ key: 'F10', code: 'F10', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false,
    preventDefault() { componentShortcutPrevented = true; } });
  assert(componentShortcutPrevented);
  assert.equal(calls.at(-1), 'open_component_catalog', 'The reassigned component catalog shortcut opens its window.');
  let f9Prevented = false;
  context.document.handlers.keydown({ key: 'F9', code: 'F9', repeat: true, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, preventDefault() {} });
  context.document.handlers.keydown({ key: 'F9', code: 'F9', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, preventDefault() {} });
  assert.equal(calls.filter(name => name === 'simulate_update').length, 0, 'Repeated or modified F9 does not start a preview.');
  context.document.handlers.keydown({ key: 'F9', code: 'F9', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, preventDefault() { f9Prevented = true; } });
  await flush();
  assert(f9Prevented);
  assert.equal(calls.at(-1), 'simulate_update', 'F9 uses the display-only update simulation command.');
  assert.equal(element('update-now-button').hidden, false, 'A simulated update reveals the pink sidebar action.');
  assert.equal(element('check-updates-button').textContent, 'Update now');
  await updaterInterval.callback();
  assert.equal(calls.filter(name => name === 'check_for_updates').length, realCheckCallsBeforeSimulation, 'Scheduled checks preserve the F9 preview.');
  assert.equal(element('update-status').textContent, 'Preview update available.');
  await element('update-now-button').handlers.click();
  assert.equal(calls.filter(name => name === 'apply_update').length, realApplyCallsBeforeSimulation, 'Clicking a simulated update never invokes the installer.');
  assert.equal(element('update-now-button').hidden, true, 'Completing the preview clears its update action.');
  assert.equal(element('update-status').textContent, 'Preview complete. No files were changed.');

  updaterCheckState = {
    currentVersion: '1.0.0', latestVersion: '1.2.0', updateAvailable: true,
    lastCheckedAt: null, status: 'available', message: 'Version 1.2.0 is available.',
  };
  updaterApplyState = {
    currentVersion: '1.2.0', latestVersion: '1.2.0', updateAvailable: false,
    lastCheckedAt: null, status: 'updated', message: 'Update completed.',
  };
  await input('font-family', 'Arial');
  const applyCallsBeforeDirtyCheck = calls.filter(name => name === 'apply_update').length;
  await updaterInterval.callback();
  assert.equal(calls.filter(name => name === 'apply_update').length, applyCallsBeforeDirtyCheck, 'Automatic updates wait while settings are unsaved.');
  assert.match(element('update-status').textContent, /Save or undo your pending settings/);
  await element('update-now-button').handlers.click();
  assert.equal(calls.filter(name => name === 'apply_update').length, applyCallsBeforeDirtyCheck, 'A manual update action also waits for unsaved settings.');
  element('discard-button').handlers.click();
  element('discard-confirmation-undo').handlers.click();
  finishRemovalTransition();
  await flush();
  assert.equal(calls.filter(name => name === 'apply_update').length, applyCallsBeforeDirtyCheck + 1, 'A deferred automatic update resumes after Undo clears unsaved changes.');

  updaterCheckState = { ...updaterCheckState, status: 'available' };
  await input('font-family', 'Arial');
  deferGeneralSave = true;
  const busySave = element('save-button').handlers.click();
  assert.equal(element('save-button').disabled, true, 'Save reports its busy state before awaiting the backend.');
  const applyCallsBeforeBusyCheck = calls.filter(name => name === 'apply_update').length;
  await updaterInterval.callback();
  assert.equal(calls.filter(name => name === 'apply_update').length, applyCallsBeforeBusyCheck, 'Automatic updates wait while Save is busy.');
  deferGeneralSave = false;
  pendingGeneralSaveResolve({ calendarStatus: 'cached' });
  await busySave;
  for (let turn = 0; turn < 10 && calls.filter(name => name === 'apply_update').length === applyCallsBeforeBusyCheck; turn += 1) await flush();
  assert.equal(calls.filter(name => name === 'apply_update').length, applyCallsBeforeBusyCheck + 1, 'A deferred automatic update resumes after Save completes.');
  for (let turn = 0; turn < 10 && element('font-family').disabled; turn += 1) await flush();
  assert.equal(element('font-family').disabled, false, 'Wait for the deferred updater to unlock the Settings fields.');
  await input('font-family', 'Libron');
  await element('save-button').handlers.click();
  assert.equal(element('save-button').hidden, true, 'The updater deferral fixture restores the original appearance baseline.');

  element('preferences-nav').handlers.click();
  assert.equal(element('reduced-motion').checked, false, 'Reduced Motion must load disabled by default.');
  assert.equal(element('kanban-view-style').value, 'default');
  assert.equal(element('collapsed-categories').checked, false);
  element('kanban-view-style').value = 'compact';
  element('kanban-view-style').handlers.change();
  await changeToggle('collapsed-categories', true);
  assert.equal(element('save-button').hidden, false, 'Kanban edits mark the draft dirty.');
  context.window.BlobUI.discardChanges();
  assert.equal(element('kanban-view-style').value, 'default', 'Undo restores the saved style.');
  assert.equal(element('collapsed-categories').checked, false, 'Undo restores collapse.');
  for (const style of ['balanced', 'compact', 'default']) {
    element('kanban-view-style').value = style;
    element('kanban-view-style').handlers.change();
    await changeToggle('collapsed-categories', style !== 'default');
    await element('save-button').handlers.click();
    await flush();
    assert.equal(savedSettings.at(-1).kanbanViewStyle, style);
    assert.equal(savedSettings.at(-1).collapsedCategories, style !== 'default');
    assert.equal(element('save-button').hidden, true, 'Save establishes the Kanban baseline.');
  }
  assert.equal(element('tab-hover-effect').checked, false, 'Tab hover previews must load disabled by default.');
  assert.equal(element('link-hover-effect').checked, false, 'Link hover previews must load disabled by default.');
  assert.equal(element('object-mention-hover-effect').checked, false, 'Object mention hover previews must load disabled by default.');
  assert.equal(element('preferences-page').hidden, false, 'Preferences must be the initial page.');
  element('accessibility-nav').handlers.click();
  assert.equal(element('accessibility-page').hidden, false, 'The Accessibility navigation item must open its page.');
  assert.equal(element('preferences-page').hidden, true, 'Opening Accessibility must hide Preferences.');
  assert.equal(element('page-title').textContent, 'Accessibility');
  assert.equal(element('accessibility-nav').attributes['aria-current'], 'page');
  await changeToggle('reduced-motion', true);
  assert.equal(element('save-button').hidden, false, 'Accessibility changes must make Save available.');
  await changeToggle('reduced-motion', false);
  assert.equal(element('save-button').hidden, true, 'Restoring an accessibility setting must clear its dirty state.');
  element('preferences-nav').handlers.click();
  assert.equal(element('accessibility-page').hidden, true, 'Preferences navigation must return to its page.');
  assert.equal(element('page-title').textContent, 'Preferences');
  element('advanced-nav').handlers.click();
  assert.equal(element('advanced-page').hidden, false, 'Advanced navigation must open its settings page.');
  assert.equal(element('accessibility-page').hidden, true, 'Opening Advanced must hide Accessibility.');
  assert.equal(element('preferences-page').hidden, true, 'Opening Advanced must hide Preferences.');
  assert.equal(element('page-title').textContent, 'Advanced Settings');
  assert.equal(element('advanced-api-key').value, '••••••••', 'A saved key is represented by a mask instead of plaintext.');
  assert.equal(element('save-button').hidden, true, 'Loaded API settings start clean.');
  assert.equal(element('advanced-api-key').type, 'password', 'The saved key mask starts concealed.');
  assert.equal(element('advanced-api-key-visibility').attributes['aria-pressed'], 'false');
  assert.equal(element('advanced-api-ip').type, 'text', 'IP starts readable.');
  assert.equal(element('advanced-api-ip-visibility').attributes['aria-pressed'], 'true');
  assert.equal(element('advanced-api-port').type, 'text', 'Port starts readable.');
  assert.equal(element('advanced-api-key-field').dataset.filled, 'true', 'A filled field keeps its eye control available.');
  assert.equal(element('advanced-api-ip-field').dataset.filled, 'false');
  const visibilityCallCount = calls.length;
  const visibilityConnectionCount = connectionRequests.length;
  element('advanced-api-key').focus();
  element('advanced-api-key').setSelectionRange(2, 5);
  await element('advanced-api-key-visibility').handlers.click({ preventDefault() {} });
  assert.equal(element('advanced-api-key').value, 'fixture-revealed-key', 'Reveal must load the saved key, not placeholder dots.');
  assert.equal(element('advanced-api-key').type, 'text', 'The key eye reveals only the current input value.');
  assert.equal(activeElement, element('advanced-api-key'), 'Mouse visibility toggles preserve input focus.');
  assert.deepEqual([element('advanced-api-key').selectionStart, element('advanced-api-key').selectionEnd], [2, 5], 'Visibility toggles preserve the caret or selection.');
  assert.equal(element('advanced-api-key-visibility').attributes['aria-pressed'], 'true');
  element('advanced-api-key-visibility').handlers.click({ preventDefault() {} });
  assert.equal(element('advanced-api-key').type, 'password');
  assert.equal(element('advanced-api-key').value, '••••••••', 'Hiding the saved key clears the revealed plaintext.');
  element('advanced-api-ip-visibility').handlers.click({ preventDefault() {} });
  assert.equal(element('advanced-api-ip').type, 'password', 'The IP eye can mask the readable value.');
  element('advanced-api-ip-visibility').handlers.click({ preventDefault() {} });
  assert.equal(element('advanced-api-ip').type, 'text');
  element('advanced-api-port-visibility').handlers.click({ preventDefault() {} });
  assert.equal(element('advanced-api-port').type, 'password');
  element('advanced-api-port-visibility').handlers.click({ preventDefault() {} });
  assert.equal(element('advanced-api-port').type, 'text');
  assert.equal(element('save-button').hidden, true, 'Visibility toggles do not make Advanced dirty.');
  assert.deepEqual(calls.slice(visibilityCallCount), ['reveal_api_key'], 'The eye only reads the key and does not save.');
  assert.equal(connectionRequests.length, visibilityConnectionCount, 'Visibility toggles do not change the connection save payload.');
  await input('advanced-api-ip', '192.168.1.24');
  assert.equal(element('advanced-api-ip-field').dataset.filled, 'true', 'Typing keeps the eye control available.');
  element('advanced-api-ip-visibility').handlers.click({ preventDefault() {} });
  assert.equal(element('advanced-api-ip').type, 'password');
  assert.equal(element('advanced-api-ip').value, '192.168.1.24', 'Masking preserves the IP value used by validation and saving.');
  assert.equal(element('save-button').hidden, false, 'Visibility does not clear unrelated dirty state.');
  element('save-button').handlers.click();
  await flush();
  assert.equal(connectionRequests.at(-1).enabled, true);
  assert.equal(connectionRequests.at(-1).apiKey, '');
  assert.equal(connectionRequests.at(-1).keepExistingKey, true, 'Changing the IP keeps the existing encrypted key.');
  assert.equal(connectionRequests.at(-1).ip, '192.168.1.24');
  assert.equal(connectionRequests.at(-1).port, null, 'A blank port uses the default port.');
  assert.equal(element('save-button').hidden, true, 'A successful connection save clears Advanced dirty state.');
  await input('advanced-api-key', '');
  element('save-button').handlers.click();
  assert.equal(element('api-key-removal-backdrop').hidden, false, 'Clearing a saved key must ask before removal.');
  element('api-key-removal-backdrop').handlers.pointerdown({ target: element('api-key-removal-dialog') });
  assert.equal(element('api-key-removal-backdrop').hidden, false, 'Pointer input inside the dialog must not cancel it.');
  element('api-key-removal-close').focus();
  context.document.handlers.keydown({ key: 'Tab', shiftKey: true, preventDefault() {} });
  assert.equal(activeElement, element('api-key-removal-save'), 'Keyboard focus must cycle inside the modal.');
  context.document.handlers.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(element('api-key-removal-backdrop').hidden, false, 'Escape starts the modal exit animation.');
  function finishRemovalTransition() {
    const pending = [...timers.entries()].find(([, timer]) => timer.delay === 140);
    assert(pending, 'Closing the modal must schedule its fade and slide out.');
    timers.delete(pending[0]);
    pending[1].callback();
  }
  finishRemovalTransition();
  assert.equal(element('api-key-removal-backdrop').hidden, true, 'Escape cancels the removal and closes the modal.');
  assert.equal(element('save-button').hidden, false, 'Cancelling removal leaves the key change pending.');
  element('save-button').handlers.click();
  assert.equal(element('api-key-removal-backdrop').hidden, false);
  element('api-key-removal-backdrop').handlers.pointerdown({ target: element('api-key-removal-backdrop') });
  finishRemovalTransition();
  assert.equal(element('api-key-removal-backdrop').hidden, true, 'Clicking the backdrop cancels saving.');
  element('save-button').handlers.click();
  element('api-key-removal-save').handlers.click();
  await flush();
  finishRemovalTransition();
  assert.equal(connectionRequests.at(-1).enabled, false, 'Confirming removal disables API features.');
  assert.equal(connectionRequests.at(-1).apiKey, '');
  assert.equal(connectionRequests.at(-1).keepExistingKey, false);
  assert.equal(element('save-button').hidden, true, 'A successful removal clears Advanced dirty state.');

  const requestsAfterRemoval = connectionRequests.length;
  await input('advanced-api-port', '31010');
  assert.equal(element('advanced-api-port-field').dataset.filled, 'true');
  element('save-button').handlers.click();
  assert.equal(element('api-key-removal-backdrop').hidden, false, 'Saving connection edits with no saved key still requires confirmation.');
  assert.equal(connectionRequests.length, requestsAfterRemoval, 'Unconfirmed empty-key saves must not reach the backend.');
  context.document.handlers.keydown({ key: 'Escape', preventDefault() {} });
  finishRemovalTransition();
  await input('advanced-api-port', '');

  await input('font-family', 'Arial');
  element('save-button').handlers.click();
  assert.equal(element('api-key-removal-backdrop').hidden, false, 'An Advanced-page settings save with an empty key requires confirmation.');
  assert.equal(connectionRequests.length, requestsAfterRemoval, 'Theme-only changes do not configure the API connection.');
  element('api-key-removal-close').handlers.click();
  finishRemovalTransition();
  await input('font-family', 'Libron');

  element('preferences-nav').handlers.click();
  assert.equal(typeof rebuildListener, 'function', 'The global rebuild shortcut must be connected to the UI save action.');
  assert.equal(element('save-button').hidden, true);
  assert.equal(element('log-control').hidden, false, 'The Logs container appears with its first message.');
  assert.equal(element('log-button').hidden, false);
  assert.equal(element('log-button').dataset.severity, 'info');
  const logsBeforePreferenceEdits = element('log-entries').children.length;
  assert(logsBeforePreferenceEdits > 0);

  const pageContent = element('page-content');
  assert.equal(pageContent.classList.contains('has-overflow'), false, 'A page without overflow starts without a scrollbar.');
  pageContent.handlers.scroll();
  assert.equal(pageContent.classList.contains('is-scrolling'), false, 'A page without overflow must not show a scrollbar.');
  pageContent.scrollHeight = 900;
  context.window.handlers.resize();
  assert.equal(pageContent.classList.contains('has-overflow'), true, 'The page must expose its scrollbar when content overflows.');
  pageContent.handlers.scroll();
  assert.equal(pageContent.classList.contains('is-scrolling'), true, 'The scrollbar must appear during scrolling.');
  const firstScrollbarTimerId = [...timers.keys()][0];
  pageContent.handlers.scroll();
  assert.equal(timers.has(firstScrollbarTimerId), false, 'A new scroll event must restart the idle delay.');
  assert.equal(timers.size, 1);
  const [scrollbarTimerId, scrollbarTimer] = [...timers.entries()][0];
  assert.equal(scrollbarTimer.delay, 900);
  timers.delete(scrollbarTimerId);
  scrollbarTimer.callback();
  assert.equal(pageContent.classList.contains('is-scrolling'), false, 'The scrollbar must hide after scrolling stops.');
  pageContent.handlers.scroll();
  assert.equal(pageContent.classList.contains('is-scrolling'), true);
  pageContent.scrollHeight = 500;
  context.window.handlers.resize();
  assert.equal(pageContent.classList.contains('has-overflow'), false, 'The page must hide its scrollbar when content no longer overflows.');
  assert.equal(pageContent.classList.contains('is-scrolling'), false, 'The scrollbar must disappear if overflow ends during a scroll.');
  assert.equal(timers.size, 0, 'An obsolete idle timer must be cleared when overflow ends.');

  await input('font-family', 'Arial');
  assert.match(status(), /Unsaved changes/);
  assert.equal(element('save-button').disabled, false);
  assert.equal(element('save-button').hidden, false);
  await input('font-family', 'Libron');
  assert.equal(status(), 'No unsaved changes.');
  assert.equal(element('save-button').hidden, true);
  await input('accent-value', '#123456');
  assert.equal(element('save-button').hidden, false);
  await input('accent-value', '#DE50DE');
  assert.equal(element('save-button').hidden, true);
  assert.equal(element('log-entries').children.length, logsBeforePreferenceEdits, 'Editing should not fill the log.');

  await input('font-family', 'Arial');
  await changeToggle('reduced-motion', false);
  const pendingSave = element('save-button').handlers.click();
  assert.equal(element('api-key-removal-backdrop').hidden, true, 'Ordinary Preferences saves must not ask about an empty API key.');
  assert.equal(element('save-button').hidden, false, 'Pending changes remain visible while saving.');
  assert.equal(element('save-button').disabled, true, 'Repeated saves must be blocked.');
  await pendingSave;
  assert.equal(savedSettings.at(-1).reducedMotion, false, 'Accessibility settings must be included in the save request.');
  assert.equal(savedSettings.at(-1).tabHoverEffect, false);
  assert.equal(savedSettings.at(-1).linkHoverEffect, false);
  assert.equal(savedSettings.at(-1).objectMentionHoverEffect, false);
  assert.match(status(), /^Saved\./);
  assert.equal(element('save-button').hidden, true);
  assert.equal(element('log-button').dataset.severity, 'info', 'Successful saves with cached calendar colors are informational.');
  await input('font-family', 'Libron');
  saveError = '<script>Rebuild failed.</script>';
  await element('save-button').handlers.click();
  assert.equal(status(), saveError);
  assert.equal(element('save-button').hidden, false);
  assert.equal(element('log-button').dataset.severity, 'error');
  assert(element('log-entries').children.at(-1).textContent.endsWith(saveError), 'Log messages must remain plain text.');
  saveError = null;
  await element('save-button').handlers.click();
  assert.equal(element('log-button').dataset.severity, 'error', 'Retained errors take precedence over informational save messages.');
  assert.equal(element('save-button').hidden, true);

  let altRPrevented = false;
  const saveCallsBeforeAltR = calls.filter(name => name === 'save_settings').length;
  const refreshCallsBeforeAltR = calls.filter(name => name === 'refresh_kanban_results').length;
  const acceptedRefreshesBeforeAltR = acceptedKanbanRefreshes.length;
  assert.equal(refreshCallsBeforeAltR, 0, 'Ordinary saves must not recalculate Kanban results.');
  await context.document.handlers.keydown({
    key: 'r', code: 'KeyR', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false,
    preventDefault() { altRPrevented = true; },
  });
  assert(altRPrevented, 'Alt+R must stay out of the focused input.');
  await flush();
  assert.equal(calls.filter(name => name === 'save_settings').length, saveCallsBeforeAltR + 1, 'The in-window shortcut must use the existing save/rebuild action.');
  assert.equal(calls.filter(name => name === 'refresh_kanban_results').length, refreshCallsBeforeAltR + 1, 'Alt+R must recalculate saved Kanban results.');
  assert(calls.lastIndexOf('refresh_kanban_results') > calls.lastIndexOf('save_settings'), 'Kanban results refresh after custom.css is rebuilt.');
  assert.equal(acceptedKanbanRefreshes.length, acceptedRefreshesBeforeAltR + 1, 'The calculation page receives the refreshed timestamp.');
  assert.equal(acceptedKanbanRefreshes.at(-1).calculatedAt, '2026-11-27T12:00:00Z');
  const saveCallsBeforeGlobalEvent = calls.filter(name => name === 'save_settings').length;
  const refreshCallsBeforeGlobalEvent = calls.filter(name => name === 'refresh_kanban_results').length;
  await Promise.all([rebuildListener(), rebuildListener()]);
  assert.equal(calls.filter(name => name === 'save_settings').length, saveCallsBeforeGlobalEvent + 1, 'A background hotkey event must start only one rebuild.');
  assert.equal(calls.filter(name => name === 'refresh_kanban_results').length, refreshCallsBeforeGlobalEvent + 1, 'A background hotkey event must start only one Kanban recalculation.');
  kanbanRefreshError = 'Anytype API unavailable.';
  const saveCallsBeforeFailedRefresh = calls.filter(name => name === 'save_settings').length;
  const refreshCallsBeforeFailedRefresh = calls.filter(name => name === 'refresh_kanban_results').length;
  await rebuildListener();
  assert.equal(calls.filter(name => name === 'save_settings').length, saveCallsBeforeFailedRefresh + 1, 'A Kanban refresh failure does not block the custom.css rebuild.');
  assert.equal(calls.filter(name => name === 'refresh_kanban_results').length, refreshCallsBeforeFailedRefresh + 1);
  assert.equal(status(), 'custom.css was rebuilt, but Kanban calculations could not be refreshed. Anytype API unavailable.');
  kanbanRefreshError = null;
  const formulaPage = context.window.BlobUI.FormulaPage;
  const beforeFormulaRebuild = calls.filter(name => name === 'refresh_web_embeds').length;
  const originalRead = formulaPage.read;
  formulaPage.read = () => ({ ...originalRead(), display: 'spacious' });
  formulaPage.save = async () => {};
  await rebuildListener();
  assert.equal(calls.filter(name => name === 'refresh_web_embeds').length, beforeFormulaRebuild + 1,
    'Rebuilding with a pending formula must also refresh Web Embeds.');

  context.testApp.toggleLogs();
  assert.equal(element('log-popup').hidden, false);
  assert.equal(element('log-button').attributes['aria-expanded'], 'true');
  assert(element('copy-logs').focused);
  await element('copy-logs').handlers.click();
  assert(copiedLogs.includes('Rebuild failed.'));
  assert.equal(copiedLogs.split('\n').length, element('log-entries').children.length);
  assert.equal(element('copy-logs').dataset.copied, 'true', 'Copying logs shows the checkmark state.');
  const copyFeedback = [...timers.entries()].find(([, timer]) => timer.delay === 1400);
  assert(copyFeedback, 'The copied state has a short reset timer.');
  timers.delete(copyFeedback[0]);
  copyFeedback[1].callback();
  assert.equal(element('copy-logs').dataset.copied, 'false');
  context.document.handlers.pointerdown({ target: element('log-control') });
  assert.equal(element('log-popup').hidden, false);
  context.document.handlers.pointerdown({ target: element('font-family') });
  assert.equal(element('log-popup').hidden, true);
  context.testApp.toggleLogs();
  context.document.handlers.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(element('log-popup').hidden, true);
  assert(element('log-button').focused);
  context.testApp.toggleLogs();
  context.document.handlers.focusin({ target: element('font-family') });
  assert.equal(element('log-popup').hidden, true);
  copyError = true;
  await element('copy-logs').handlers.click();
  assert.match(element('copy-status').textContent, /Could not copy/);
  assert.match(element('log-entries').children.at(-1).textContent, /Clipboard unavailable/);
  element('clear-logs').handlers.click();
  assert.match(logLines.at(-1), /INFO Logs were cleared\.$/);
  assert(logLines.some(line => line.includes('Rebuild failed.')));
  assert.equal(element('log-entries').children.length, 0, 'Clear removes every log entry.');
  assert.equal(element('log-control').hidden, true, 'Clear hides the Logs container so the remaining actions close the gap.');
  assert.equal(element('log-button').hidden, true, 'Clear hides the Logs control after resetting it.');
  assert.equal(element('log-button').dataset.severity, 'info', 'Clear restores the default severity.');
  assert.equal(element('log-popup').hidden, true, 'Clear closes the now-empty Logs popup.');
  assert.equal(element('copy-status').textContent, '');
  assert(element('help-button').focused, 'Focus moves to a visible control when clearing hides Logs.');

  for (const [id, command] of [
    ['window-minimize', 'minimize_window'], ['window-close', 'hide_window'],
    ['open-repository', 'open_project_repository'],
    ['open-author', 'open_author_profile'],
  ]) {
    await element(id).handlers.click();
    assert.equal(calls.at(-1), command);
  }

  let prevented = false;
  const quitKey = {
    key: 'q', code: 'KeyQ', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false,
    preventDefault() { prevented = true; },
  };
  context.document.handlers.keydown(quitKey);
  assert.equal(calls.at(-1), 'quit_app');
  assert(prevented);
  const beforeIgnoredKeys = calls.length;
  context.document.handlers.keydown({ ...quitKey, ctrlKey: false });
  context.document.handlers.keydown({ ...quitKey, repeat: true });
  context.document.handlers.keydown({ ...quitKey, altKey: true });
  const beforeHandledComponentKey = calls.length;
  context.document.handlers.keydown({ ...quitKey, defaultPrevented: true, preventDefault() {} });
  assert.equal(calls.length, beforeHandledComponentKey, 'Handled component keys must not trigger a global shortcut.');
  assert.equal(calls.length, beforeIgnoredKeys);
  element('title-drag-region').handlers.pointerdown({ button: 0, target: { closest: () => null } });
  assert.equal(calls.at(-1), 'start_window_drag');
  const count = calls.length;
  element('title-drag-region').handlers.pointerdown({ button: 0, target: { closest: () => ({}) } });
  assert.equal(calls.length, count, 'Window control clicks must not start a drag.');
  const welcome = element('onboarding-welcome');
  const onboarding = element('onboarding');
  const preferences = element('onboarding-preferences');
  const connection = element('onboarding-connection');
  const guide = element('onboarding-guide');
  const shell = element('settings-shell');
  context.document.activeElement = element('font-family');
  const unsavedFont = element('font-family').value;
  const debugKey = {
    key: 'z', code: 'KeyZ', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, repeat: false,
    preventDefault() {},
  };
  context.document.handlers.keydown({ ...debugKey, repeat: true });
  assert.equal(onboarding.hidden, true, 'Key repeat must not open onboarding.');
  context.document.handlers.keydown({ ...debugKey, metaKey: true });
  assert.equal(onboarding.hidden, true, 'Modified shortcuts must not open onboarding.');
  context.testApp.openKeybinds();
  assert.equal(element('keybinds-backdrop').hidden, false);
  context.document.handlers.keydown(debugKey);
  assert.equal(onboarding.hidden, true, 'Onboarding waits for the open modal to close.');
  assert.equal(element('keybinds-backdrop').hidden, false, 'The modal close animation starts before onboarding opens.');
  finishRemovalTransition();
  assert.equal(element('keybinds-backdrop').hidden, true, 'Onboarding closes the open modal.');
  const onboardingDelay = [...timers.entries()].find(([, timer]) => timer.delay === 150);
  assert(onboardingDelay, 'Onboarding waits for modal teardown.');
  timers.delete(onboardingDelay[0]);
  onboardingDelay[1].callback();
  assert.equal(onboarding.hidden, false);
  assert.equal(welcome.hidden, false);
  assert.equal(shell.inert, true);
  assert(element('root').classList.contains('onboarding-active'));
  welcome.handlers.click();
  assert.equal(preferences.hidden, true, 'Welcome fades out before the questions open.');
  function finishOnboardingTransition() {
    const pending = [...timers.entries()].filter(([, timer]) => timer.delay === 320).at(-1);
    assert(pending, 'Onboarding must schedule a transition.');
    timers.delete(pending[0]);
    pending[1].callback();
  }
  finishOnboardingTransition();
  assert.equal(welcome.hidden, true);
  assert.equal(preferences.hidden, false);
  assert(element('onboarding-preferences-title').focused);
  assert.equal(element('onboarding-preview-interface').hidden, false, 'The first preview is the default.');
  element('onboarding-choice-codex').handlers.pointerenter();
  assert.equal(element('onboarding-preview-codex').hidden, false, 'Hovering a choice updates the preview.');
  assert.equal(element('onboarding-preview-interface').hidden, true);

  await changeToggle('onboarding-option-annoying', true);
  assert.equal(element('onboarding-warning-write').classList.contains('visible'), false);
  assert.equal(element('onboarding-warning-read').classList.contains('visible'), false);
  await changeToggle('onboarding-option-notion', true);
  assert.equal(element('onboarding-warning-read').classList.contains('visible'), true, 'Notion-style API features need read access.');
  await changeToggle('onboarding-option-codex', true);
  assert.equal(element('onboarding-warning-read').classList.contains('visible'), false);
  assert.equal(element('onboarding-warning-write').classList.contains('visible'), true, 'Anyblob needs read-write access.');
  assert.equal(element('connection-access-level').textContent, 'Read-write');

  element('onboarding-forward').handlers.click();
  finishOnboardingTransition();
  assert.equal(connection.hidden, false, 'API-dependent choices open the connection page.');
  element('onboarding-back').handlers.click();
  finishOnboardingTransition();
  assert.equal(preferences.hidden, false);
  assert.equal(element('onboarding-option-annoying').checked, true, 'Choices persist while moving backward.');
  assert.equal(element('onboarding-option-codex').checked, true);
  assert.equal(element('onboarding-preview-interface').hidden, false, 'Re-entering the questions resets the preview.');
  element('onboarding-forward').handlers.click();
  finishOnboardingTransition();
  assert.equal(connection.hidden, false);

  const beforeInvalidConnection = connectionRequests.length;
  const submit = () => element('connection-form').handlers.submit({ preventDefault() {} });
  element('connection-key').value = 'test-key';
  await element('connection-key').handlers.input();
  element('connection-port').value = '65536';
  await element('connection-port').handlers.input();
  submit();
  assert.match(element('connection-error').textContent, /Port must/);
  assert.equal(connectionRequests.length, beforeInvalidConnection, 'Invalid onboarding values must not start a connection request.');
  assert.equal(connection.hidden, false, 'Invalid connection values keep the user on the connection page.');
  element('connection-port').value = '31010';
  await element('connection-port').handlers.input();
  assert.equal(element('connection-key-field').dataset.filled, 'true');
  assert.equal(element('connection-port-field').dataset.filled, 'true');
  element('connection-error').textContent = '';
  submit();
  finishOnboardingTransition();
  assert.equal(guide.hidden, false, 'The Anyblob choice opens the guide after the API page.');

  const savesBeforeFinish = savedSettings.length;
  element('onboarding-forward').handlers.click();
  assert.equal(element('onboarding-forward').disabled, true, 'Navigation locks while onboarding finishes.');
  for (let turn = 0; turn < 6; turn += 1) await flush();
  assert.equal(savedSettings.length, savesBeforeFinish + 1, 'Choices apply only when onboarding finishes.');
  const onboardingSettings = savedSettings.at(-1);
  assert.equal(onboardingSettings.tabHoverEffect, false);
  assert.equal(onboardingSettings.linkHoverEffect, false);
  assert.equal(onboardingSettings.objectMentionHoverEffect, false);
  assert.equal(onboardingSettings.kanbanViewStyle, 'balanced');
  assert.equal(onboardingSettings.calendarColorsEnabled, true);
  assert.equal(onboardingSettings.codexIntegration.objectMentions.spaces.all, true, 'Disabled mention spaces are enabled.');
  const mentionTypes = onboardingSettings.codexIntegration.objectMentions.types;
  assert.equal(mentionTypes.all, false, 'Existing object mention type filters are preserved.');
  assert.equal(mentionTypes.items.length, 1);
  assert.equal(mentionTypes.items[0].spaceId, 'space-1');
  assert.equal(mentionTypes.items[0].id, 'task');
  assert.equal(mentionTypes.items[0].name, 'Task');
  assert.equal(mentionTypes.items[0].space, 'Workspace');
  assert.equal(connectionRequests.at(-1).apiKey, 'test-key');
  assert.equal(connectionRequests.at(-1).port, 31010);
  assert(calls.includes('configure_anyblob'), 'The Anyblob choice enables Anyblob.');
  assert(calls.includes('configure_anyblob_agents_guide'), 'The Anyblob choice enables the AGENTS.md page.');
  finishOnboardingTransition();
  assert.equal(onboarding.hidden, true);
  assert.equal(shell.inert, false);
  assert(shell.classList.contains('onboarding-entering'));
  assert.equal(element('connection-key').value, '', 'The submitted key is cleared from temporary onboarding state.');

  const savedAfterFinish = savedSettings.length;
  const connectionsAfterFinish = connectionRequests.length;
  context.document.handlers.keydown(debugKey);
  welcome.handlers.click();
  finishOnboardingTransition();
  await changeToggle('onboarding-option-interface', true);
  context.document.handlers.keydown(debugKey);
  assert.equal(element('onboarding-option-interface').checked, true, 'Repeating the onboarding shortcut keeps the temporary choice.');
  context.document.handlers.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(onboarding.hidden, true, 'Escape closes onboarding.');
  assert.equal(savedSettings.length, savedAfterFinish, 'Escape discards temporary onboarding settings.');
  assert.equal(connectionRequests.length, connectionsAfterFinish, 'Escape discards temporary onboarding connection edits.');
  assert.equal(element('onboarding-option-interface').checked, false, 'Discarded choices reset for the next opening.');
  assert.equal(element('font-family').value, unsavedFont);

  element('advanced-nav').handlers.click();
  await input('advanced-api-key', 'replacement-test-key');
  await input('advanced-api-port', '31011');
  await element('save-button').handlers.click();
  await flush();
  assert.equal(connectionRequests.at(-1).apiKey, 'replacement-test-key');
  assert.equal(connectionRequests.at(-1).port, 31011);

  // Discard uses the latest saved connection, including Advanced Settings saves.
  assert.equal(element('discard-button').hidden, true);
  const savedFont = element('font-family').value;
  const savedAccent = element('accent-value').value;
  await input('font-family', 'invalid;font');
  await input('accent-value', '#ffffff');
  await input('advanced-api-port', '65536');
  await element('save-button').handlers.click();
  assert.equal(element('font-family').classList.contains('invalid'), true);
  assert.equal(element('discard-button').hidden, false, 'Undo appears with Save even for invalid edits.');
  element('discard-button').handlers.click();
  assert.equal(element('discard-confirmation-backdrop').hidden, false);
  element('discard-confirmation-close').handlers.click();
  finishRemovalTransition();
  assert.equal(element('font-family').value, 'invalid;font', 'Closing the undo warning preserves edits.');
  const callsBeforeDiscard = calls.length;
  element('discard-button').handlers.click();
  element('discard-confirmation-undo').handlers.click();
  finishRemovalTransition();
  assert.equal(element('font-family').value, savedFont);
  assert.equal(element('accent-value').value, savedAccent);
  assert.equal(element('advanced-api-port').value, '31011', 'Undo keeps the connection saved through Advanced Settings.');
  assert.equal(element('advanced-api-key').value, '••••••••');
  assert.equal(element('advanced-api-key').type, 'password');
  assert.equal(element('font-family').classList.contains('invalid'), false);
  assert.equal(element('font-error').textContent, '');
  assert.equal(element('accent-error').textContent, '');
  assert.equal(element('advanced-api-error').textContent, '');
  assert.equal(element('save-button').hidden, true);
  assert.equal(element('discard-button').hidden, true);
  assert.equal(status(), 'No unsaved changes.');
  assert.equal(calls.length, callsBeforeDiscard, 'Undo never writes to the backend.');

  element('advanced-nav').handlers.click();
  for (const discardAction of ['api-key-removal-close', 'api-key-removal-undo']) {
    await input('font-family', 'Arial');
    await input('advanced-api-key', '');
    await element('save-button').handlers.click();
    assert.equal(element('api-key-removal-backdrop').hidden, false);
    element(discardAction).handlers.click();
    finishRemovalTransition();
    assert.equal(element('font-family').value, savedFont, 'API warning discard restores every edited setting.');
    assert.equal(element('advanced-api-key').value, '••••••••');
    assert.equal(element('save-button').hidden, true);
    assert.equal(element('discard-confirmation-backdrop').hidden, true, 'API warning Undo never opens another warning.');
  }

  await input('font-family', 'Arial');
  await input('advanced-api-port', '31012');
  saveError = 'General settings save failed.';
  await element('save-button').handlers.click();
  assert.match(status(), /Connection saved\. Other settings could not be saved/);
  assert.equal(connectionRequests.at(-1).port, 31012);
  saveError = null;
  element('discard-button').handlers.click();
  element('discard-confirmation-undo').handlers.click();
  finishRemovalTransition();
  assert.equal(element('font-family').value, savedFont, 'Undo restores general settings after a failed save.');
  assert.equal(element('advanced-api-port').value, '31012', 'Undo preserves the part that saved successfully.');
  assert.equal(element('save-button').hidden, true);

  await input('font-family', 'Arial');
  await element('save-button').handlers.click();
  await input('font-family', 'Consolas');
  element('discard-button').handlers.click();
  element('discard-confirmation-undo').handlers.click();
  finishRemovalTransition();
  assert.equal(element('font-family').value, 'Arial', 'A successful save advances the undo baseline.');

  element('preferences-nav').handlers.click();
  const bannerButton = element('choose-banner-image');
  const bannerInput = element('banner-image-input');
  const bannerDataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(element('space-preview-image').src, 'data:image/png;base64,default-preview', 'The preview starts with the default banner.');
  bannerButton.handlers.click();
  assert.equal(bannerInput.clickCount, 1, 'Choose image opens the native file input.');
  bannerInput.files = [{ type: 'image/png', size: 8, dataUrl: bannerDataUrl }];
  await bannerInput.handlers.change();
  await flush();
  assert.equal(element('space-preview-image').src, bannerDataUrl, 'Selecting an image updates the rendered sidebar preview.');
  assert.equal(element('discard-button').hidden, false, 'A selected banner participates in Undo tracking.');
  assert.equal(element('save-button').disabled, false);
  await element('save-button').handlers.click();
  await flush();
  assert.equal(savedSettings.at(-1).bannerImage, bannerDataUrl, 'Save persists the selected banner data.');

  element('reset-banner-image').handlers.click();
  assert.equal(element('space-preview-image').src, 'data:image/png;base64,default-preview', 'Use default switches the preview back.');
  element('discard-button').handlers.click();
  element('discard-confirmation-undo').handlers.click();
  finishRemovalTransition();
  assert.equal(element('space-preview-image').src, bannerDataUrl, 'Undo restores the saved banner preview.');

  element('reset-banner-image').handlers.click();
  await element('save-button').handlers.click();
  await flush();
  assert.equal(savedSettings.at(-1).bannerImage, '', 'Save persists the default banner selection.');
  assert.equal(element('reset-banner-image').hidden, true);

  bannerInput.files = [{ type: 'image/gif', size: 8, dataUrl: 'data:image/gif;base64,R0lGODlh' }];
  await bannerInput.handlers.change();
  assert.match(element('banner-error').textContent, /PNG, JPEG, or WebP/);
  assert.equal(element('save-button').hidden, true, 'An invalid image does not create a settings edit.');

  delayFileRead = true;
  bannerInput.files = [{ type: 'image/png', size: 8, dataUrl: bannerDataUrl }];
  await bannerInput.handlers.change();
  const staleReader = fileReaders.at(-1);
  assert.equal(element('save-button').disabled, true, 'Save waits while an image is loading.');
  context.window.BlobUI.discardChanges();
  await staleReader.onload();
  assert.equal(element('space-preview-image').src, 'data:image/png;base64,default-preview', 'Undo invalidates a pending image read.');
  delayFileRead = false;

  updaterCheckState = {
    currentVersion: '1.2.0', latestVersion: '1.3.0', updateAvailable: true,
    lastCheckedAt: null, status: 'available', message: 'Version 1.3.0 is available.',
  };
  assert.equal(element('update-now-button').hidden, true, 'The prior completed update clears its action before the deferred check.');
  element('check-updates-button').handlers.click();
  for (let turn = 0; turn < 10 && element('update-now-button').hidden; turn += 1) await flush();
  assert.equal(element('update-now-button').hidden, false, 'The manual check reveals the available update before the apply attempt.');
  deferUpdateApply = true;
  const applyCallsBeforeDeferredInstall = calls.filter(name => name === 'apply_update').length;
  const inFlightUpdate = element('update-now-button').handlers.click();
  assert.equal(calls.filter(name => name === 'apply_update').length, applyCallsBeforeDeferredInstall + 1, 'The deferred test reaches the native installer.');
  assert.equal(typeof pendingUpdateApplyReject, 'function', 'The test holds the native installer promise open.');
  assert.equal(element('font-family').disabled, true, 'Installing an update locks settings inputs while the native updater runs.');
  assert.equal(element('install-directory').disabled, true, 'Installing an update locks updater preferences.');
  assert.equal(element('save-button').disabled, true, 'Installing an update blocks Save.');
  assert.equal(element('discard-button').disabled, true, 'Installing an update blocks Undo.');
  const savesDuringUpdate = calls.filter(name => name === 'save_settings').length;
  await element('save-button').handlers.click();
  assert.equal(calls.filter(name => name === 'save_settings').length, savesDuringUpdate, 'A direct Save action is ignored during installation.');
  let forceRebuildPrevented = false;
  await context.document.handlers.keydown({
    key: 'r', code: 'KeyR', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false,
    preventDefault() { forceRebuildPrevented = true; },
  });
  assert(forceRebuildPrevented, 'Alt+R remains handled during installation.');
  assert.equal(calls.filter(name => name === 'save_settings').length, savesDuringUpdate, 'Force rebuild is ignored during installation.');
  element('discard-button').handlers.click();
  assert.equal(element('discard-confirmation-backdrop').hidden, true, 'Undo confirmation cannot open during installation.');
  await context.document.handlers.keydown({
    key: 'z', code: 'KeyZ', altKey: true, ctrlKey: true, metaKey: false, shiftKey: false, repeat: false,
    preventDefault() {},
  });
  assert.equal(element('onboarding').hidden, true, 'The setup guide cannot open during installation.');
  pendingUpdateApplyReject(new Error('Fixture update failed.'));
  await inFlightUpdate;
  deferUpdateApply = false;
  assert.equal(element('font-family').disabled, false, 'Settings inputs are restored after the updater fails.');
  await input('font-family', 'Consolas');
  assert.equal(element('save-button').disabled, false, 'Save is restored after the updater fails.');
  assert.equal(element('discard-button').disabled, false, 'Undo is restored after the updater fails.');
  context.window.BlobUI.discardChanges();
  assert.equal(element('save-button').hidden, true, 'The failure fixture leaves no pending settings edits.');

  assert.equal(typeof backgroundErrorListener, 'function');
  backgroundErrorListener({ payload: 'Fixture tray creation failed.' });
  assert(element('log-entries').children.some(row => row.textContent.includes('Fixture tray creation failed.')),
    'Native tray failures must appear in Logs.');
  console.log('UI save, Alt+R rebuild, log severity, popup, copy, and window action tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
