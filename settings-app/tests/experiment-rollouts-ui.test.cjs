const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSettings } = require('./frontend-fixture.cjs');

// This suite uses an isolated browser fixture and never attaches to a running app.
test('experiment rollouts are assigned once, resolve behavior, and prompt for first-run Liquid Glass', async () => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const liquidRandom = /Mac/i.test(navigator.platform) ? 199 : 0;
      const randomQueue = [1099, 1099, liquidRandom];
      Object.defineProperty(window.crypto, 'getRandomValues', {
        configurable: true,
        value(values) {
          values[0] = randomQueue.length ? randomQueue.shift() : 1099;
          return values;
        },
      });
      window.__TAURI__ = { core: { invoke: async command => {
        if (command === 'get_app_state') return { ready: true, onboardingComplete: true, theme: 'dark', settings: { developerMode: true }, hasSavedApiKey: false, apiIp: '', apiPort: 31009 };
        if (command === 'get_updater_state') return { installDirectory: 'C:/fixture', automaticChecksEnabled: false };
        if (command === 'get_calendar_api_availability') return 'available';
        if (command === 'get_release_notes') return null;
        return {};
      } } };
    });
    await loadSettings(page, { experimentRollouts: null });
    await page.waitForFunction(() => window.appReady);
    const first = await page.evaluate(() => JSON.parse(localStorage.getItem('blobui.experimentRollouts.v1')).experiments);
    assert.equal(first.background, 1100);
    assert.equal(first.fullscreen, 1100);
    assert.equal(await page.locator('#restart-confirmation-dialog').isVisible(), true, 'A first-run Liquid Glass rollout prompts for restart.');
    assert.match(await page.locator('#restart-confirmation-message').innerText(), /Liquid Glass Glisse UI is enabled for your rollout group/);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.liquidGlass || ''), '', 'The first-run rollout defers Liquid Glass until restart.');
    await page.locator('#restart-discard').click();
    await page.locator('#restart-confirmation-dialog').waitFor({ state: 'hidden' });
    await page.reload();
    await page.waitForFunction(() => window.appReady);
    const second = await page.evaluate(() => JSON.parse(localStorage.getItem('blobui.experimentRollouts.v1')).experiments);
    assert.deepEqual(second, first, 'Reloading never recalculates rollout values.');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.liquidGlass || ''), 'enabled', 'The same rollout activates Liquid Glass on the next launch.');
    await page.locator('#advanced-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button', { hasText: 'App Settings' }).click();
    assert.equal(await page.locator('#disable-beta-liquid-glass-ui').getAttribute('aria-checked'), 'false',
      'Rollout-assigned Liquid Glass users receive the beta UI override in App Settings.');
    assert.equal(await page.locator('#restart-confirmation-dialog').isVisible(), false, 'The one-time rollout prompt does not repeat after the activation is persisted.');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
