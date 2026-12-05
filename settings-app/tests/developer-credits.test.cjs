const { loadSettings } = require('./frontend-fixture.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');

const shortcuts = [
  { action: 'openSettings', code: 'Numpad1', ctrl: false, alt: false, shift: false, meta: false },
  { action: 'rebuildCss', code: 'KeyR', ctrl: false, alt: true, shift: false, meta: false },
  { action: 'openComponentCatalog', code: 'F10', ctrl: false, alt: false, shift: false, meta: false },
  { action: 'openLiquidGlassCatalog', code: 'F1', ctrl: false, alt: false, shift: false, meta: false },
  { action: 'showOnboarding', code: 'F8', ctrl: false, alt: false, shift: false, meta: false },
  { action: 'simulateUpdate', code: 'F9', ctrl: false, alt: false, shift: false, meta: false },
  { action: 'quitSettings', code: 'KeyQ', ctrl: true, alt: false, shift: false, meta: false },
  { action: 'toggleFullscreen', code: 'F11', ctrl: false, alt: false, shift: false, meta: false },
  { action: 'showRestartButton', code: 'F4', ctrl: false, alt: false, shift: false, meta: false },
];

async function launch(developerMode, settings = {}, theme = 'dark') {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.addInitScript(([mode, extraSettings, fixtureTheme]) => {
    window.mockCalls = [];
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      window.mockCalls.push({ command, args });
      if (command === 'get_app_state') return {
        ready: true, onboardingComplete: true, theme: fixtureTheme,
        settings: { developerMode: mode, ...extraSettings }, hasSavedApiKey: false, apiIp: '127.0.0.1', apiPort: 31009,
      };
      if (command === 'get_keyboard_shortcuts') return window.fixtureShortcuts;
      if (command === 'save_keyboard_shortcuts') return args.shortcuts;
      if (command === 'save_settings') return {};
      if (command === 'get_updater_state') return { installDirectory: 'C:/fixture', startupMode: 'off', automaticUpdatesEnabled: false, automaticChecksEnabled: false, status: 'current', currentVersion: 'Dev+fixture' };
      if (command === 'get_calendar_api_availability') return 'available';
      if (command === 'load_kanban_formulas') return { configuration: { version: 2, display: 'balanced', definitions: [] }, calculatedAt: null };
      if (command === 'load_calendar_rules') return { version: 1, types: [] };
      if (command === 'discover_kanban_views') return { views: [] };
      if (command === 'get_release_notes' || command === 'get_latest_release_notes') return null;
      return {};
    } } };
  }, [developerMode, settings, theme]);
  await page.evaluate(() => {});
  await page.addInitScript(list => { window.fixtureShortcuts = list; }, shortcuts);
  return { browser, page };
}

test('developer mode gates experiments and developer shortcuts', async () => {
  const { browser, page } = await launch(false);
  try {
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('glisse-runtime'))), false, 'Normal Settings does not load the Glisse runtime.');
    await page.locator('#advanced-nav').click();

    assert.equal(await page.locator('#advanced-experiments-tab').count(), 0, 'Experiments tab is hidden without developer mode.');
    assert.equal(await page.locator('#developer-mode').count(), 1, 'The developer mode toggle is present.');

    // F4 and F1 are ignored while developer mode is off.
    await page.keyboard.press('F4');
    assert.equal(await page.locator('#restart-button').isHidden(), true, 'F4 stays disabled without developer mode.');
    await page.keyboard.press('F1');
    assert.equal(await page.evaluate(() => window.mockCalls.some(call => call.command === 'open_liquid_glass_catalog')), false, 'F1 stays disabled without developer mode.');

    // Developer shortcuts do not appear in the keybinds modal.
    await page.locator('#help-button').click();
    await page.locator('#help-keybinds').click();
    await page.waitForFunction(() => !document.getElementById('keybinds-backdrop').hidden);
    const rowLabels = await page.locator('.keybind-row').allTextContents();
    assert.equal(rowLabels.some(text => text.includes('Preview an update')), false, 'F9 row hidden.');
    assert.equal(rowLabels.some(text => text.includes('Show restart button')), false, 'F4 row hidden.');
    assert.equal(rowLabels.some(text => text.includes('Liquid Glass Component Catalog')), false, 'F1 row hidden.');
    assert.equal(rowLabels.some(text => text.includes('Rebuild custom.css')), true, 'Non-developer rows remain.');
    await page.keyboard.press('Escape');

    // Enabling developer mode reveals the experiments tab and the shortcut rows.
    await page.locator('#advanced-app-tab').click();
    await page.locator('#developer-mode').click();
    assert.equal(await page.locator('#save-button').isVisible(), true, 'Toggling developer mode enters the save/undo loop.');
    assert.equal(await page.locator('#discard-button').isVisible(), true, 'Undo appears alongside save.');
    assert.equal(await page.locator('#advanced-experiments-tab').count(), 1, 'Experiments tab appears with developer mode.');
    await page.locator('#help-button').click();
    await page.locator('#help-keybinds').click();
    await page.waitForFunction(() => !document.getElementById('keybinds-backdrop').hidden);
    const updatedLabels = await page.locator('.keybind-row').allTextContents();
    assert.equal(updatedLabels.some(text => text.includes('Show restart button')), true, 'F4 row appears with developer mode.');
    assert.equal(updatedLabels.some(text => text.includes('Liquid Glass Component Catalog')), true, 'F1 row appears with developer mode.');
    await page.keyboard.press('Escape');

    // F4 now reveals the red restart button, and F1 opens the Liquid Glass catalog.
    await page.keyboard.press('F4');
    assert.equal(await page.locator('#restart-button').isVisible(), true, 'F4 reveals the restart button.');
    await page.keyboard.press('F1');
    assert.equal(await page.evaluate(() => window.mockCalls.some(call => call.command === 'open_liquid_glass_catalog')), true, 'F1 invokes the Liquid Glass catalog with developer mode.');
  } finally { await browser.close(); }
});

test('restart dialog discards or saves before restarting', async () => {
  const { browser, page } = await launch(true);
  try {
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    await page.locator('#advanced-nav').click();
    await page.locator('#advanced-experiments-tab').click();

    await page.getByRole('button', { name: 'Liquid Glass Glisse UI help' }).hover();
    const liquidHelp = page.getByRole('tooltip').filter({ hasText: 'Enables experimental Liquid Glass UI with Glisse.' });
    await liquidHelp.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#liquid-glass-experiment-backdrop').isVisible(), false, 'Liquid Glass help is a tooltip rather than a modal.');
    await page.mouse.move(4, 4);
    await liquidHelp.waitFor({ state: 'hidden' });

    await page.locator('#liquid-glass-experiment').click();
    await page.getByRole('option', { name: 'Enable Liquid Glass UI', exact: true }).click();
    assert.equal(await page.locator('#restart-button').isVisible(), true, 'The Liquid Glass experiment reveals the restart button.');

    await page.locator('#background-experiment').click();
    await page.getByRole('option', { name: 'Background Button', exact: true }).click();

    // The pending experiment change makes the restart button appear on its own.
    assert.equal(await page.locator('#restart-button').isVisible(), true, 'Experiment changes reveal the restart button.');
    await page.locator('#restart-button').click();
    await page.waitForFunction(() => !document.getElementById('restart-confirmation-backdrop').hidden);
    assert.equal(await page.locator('#restart-discard').textContent(), 'Discard all changes');
    assert.equal(await page.locator('#restart-save').textContent(), 'Save changes and restart');

    // Discard path: unsaved changes are dropped and the app restarts.
    await page.locator('#restart-discard').click();
    await page.waitForFunction(() => window.mockCalls.some(call => call.command === 'restart_app'));
    assert.equal(await page.evaluate(() => window.mockCalls.some(call => call.command === 'save_settings')), false, 'Discard must not save.');
  } finally { await browser.close(); }
});

test('credits open from the help menu and close with Escape', async () => {
  const { browser, page } = await launch(false);
  try {
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    await page.locator('#help-button').click();
    const creditIndex = await page.locator('#help-credits').evaluate(node => {
      const items = [...node.parentElement.querySelectorAll('.help-item')];
      return items.indexOf(node);
    });
    assert.equal(creditIndex, 3, 'Credits is the last help action before the divider.');
    await page.locator('#help-credits').click();
    await page.waitForFunction(() => document.getElementById('credits') && document.getElementById('credits-content'));
    assert.equal(await page.locator('#help-popup').isHidden(), true, 'Opening credits closes the help menu.');
    const centered = await page.locator('#credits-content').evaluate(node => getComputedStyle(node).textAlign === 'center');
    assert.equal(centered, true, 'Credits text is centered.');
    const content = await page.locator('#credits-content').textContent();
    assert.match(content, /BlobUI Credits/, 'credits.md renders in the credits page.');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('credits'), null, { timeout: 5000 });
  } finally { await browser.close(); }
});

test('credits auto-scroll pauses while held and resumes after release or cancellation', async () => {
  const { browser, page } = await launch(false);
  try {
    await page.setViewportSize({ width: 860, height: 480 });
    const start = new Date('2026-01-01T00:00:00Z');
    await page.clock.install({ time: start });
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    await page.locator('#help-button').dispatchEvent('click');
    await page.locator('#help-credits').dispatchEvent('click');
    await page.locator('#credits-content').waitFor({ state: 'attached' });
    const scroller = page.locator('#credits-scroll');
    const scrollTop = () => scroller.evaluate(element => element.scrollTop);
    assert.ok(await scroller.evaluate(element => element.scrollHeight - element.clientHeight > 50));

    const startTop = await scrollTop();
    await page.clock.runFor(320);
    assert.ok(await scrollTop() > startTop, 'Credits advance with 16 ms animation frames.');

    for (const endEvent of ['pointerup', 'pointercancel']) {
      const pointer = { pointerId: 7, pointerType: 'mouse', isPrimary: true, bubbles: true };
      await scroller.dispatchEvent('pointerdown', pointer);
      const heldTop = await scrollTop();
      await page.clock.runFor(400);
      assert.equal(await scrollTop(), heldTop, 'Credits remain paused while a pointer is held.');

      // The pointer can be released outside of the scrolling element.
      await page.locator('body').dispatchEvent(endEvent, pointer);
      await page.clock.runFor(80);
      assert.equal(await scrollTop(), heldTop, 'Credits honor the short release delay.');
      await page.clock.runFor(320);
      assert.ok(await scrollTop() > heldTop, `Credits resume after ${endEvent}.`);
    }
  } finally { await browser.close(); }
});

test('Liquid Glass experiment saves its selected variant and requires restart', async () => {
  const { browser, page } = await launch(true);
  try {
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    await page.locator('#advanced-nav').click();
    await page.locator('#advanced-experiments-tab').click();
    await page.locator('#liquid-glass-experiment').click();
    await page.getByRole('option', { name: 'Enable Liquid Glass UI', exact: true }).click();
    await page.locator('#save-button').click();
    await page.waitForFunction(() => window.mockCalls.some(call => call.command === 'save_settings'));
    const saved = await page.evaluate(() => window.mockCalls.find(call => call.command === 'save_settings').args.settings);
    assert.equal(saved.liquidGlassExperiment, 'enable-liquid-glass-ui');
    assert.equal(await page.locator('#restart-button').isVisible(), true, 'Saving the experiment leaves restart required.');
    assert.equal(await page.locator('.liquid-glass-stage').count(), 0, 'Selecting the experiment does not activate it before restart.');
  } finally { await browser.close(); }
});

test('Liquid Glass experiment activates the Glisse revamp shell', async () => {
  const { browser, page } = await launch(true, { liquidGlassExperiment: 'enable-liquid-glass-ui' }, 'light');
  try {
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    await page.waitForSelector('.liquid-settings-shell .lg-sidebar');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.liquidGlass), 'enabled');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
    assert.ok(await page.locator('#sidebar-nav .lg-sidebar-menu-button').count() > 0, 'The Glisse sidebar owns navigation.');
    assert.equal(await page.locator('.sidebar-actions').count(), 0, 'The old circular sidebar action cluster is removed.');
    assert.equal(await page.locator('.liquid-settings-toolbar .liquid-toolbar-location').textContent(), 'Preferences • Colors');
    assert.equal(await page.locator('.liquid-settings-toolbar .lg-menu').count(), 1, 'Help is exposed as a Glisse Menu.');

    await page.locator('#advanced-nav').click();
    assert.equal(await page.locator('#advanced-page').isVisible(), true, 'Glisse sidebar navigation opens Settings pages.');
    await page.locator('.lg-sidebar-menu-sub-button', { hasText: 'App Settings' }).click();
    assert.equal(await page.locator('#advanced-app-panel').isVisible(), true, 'Glisse child navigation opens Settings sections.');

    assert.equal(await page.locator('#include-selections.lg-switch').count(), 1, 'Settings toggles use real Glisse switches.');
    assert.equal(await page.locator('#accent-hue').evaluate(input => input.closest('.lg-slider') !== null), true, 'The accent hue slider uses a real Glisse slider.');
    assert.ok(await page.locator('.glisse-picker-root .lg-combobox').count() > 0, 'Basic picker triggers use the read-only Glisse combobox liquid menu.');
    assert.equal(await page.locator('#onboarding-option-interface').evaluate(input => input.classList.contains('lg-checkbox')), true, 'Settings checkboxes use real Glisse checkboxes.');
  } finally { await browser.close(); }
});
