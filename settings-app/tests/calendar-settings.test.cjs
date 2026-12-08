const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadSettings } = require('./frontend-fixture.cjs');
const test = require('node:test');
let chromium;
try { chromium = require(process.env.PLAYWRIGHT_MODULE || 'playwright').chromium; } catch {}
const workspace = path.resolve(__dirname, '../..');
const chrome = (process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe');
test('Calendar Colors preserves drafts, gates interaction, and recovers API availability', {
  skip: (!chromium || !fs.existsSync(chrome)) && 'Playwright and Chrome required',
}, async () => {
  const root = path.join(workspace, '.test-run/calendar-settings');
  fs.mkdirSync(path.join(root, 'temp'), { recursive: true });
  process.env.TEMP = process.env.TMP = path.join(root, 'temp');
  const context = await chromium.launchPersistentContext(path.join(root, 'profile'), { headless: true, executablePath: chrome });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.__availability = 'missing';
      window.__availabilityCalls = 0;
      window.__pending = [];
      window.__connections = [];
      window.__saves = [];
      window.__failSave = false;
      window.__TAURI__ = { core: { invoke: async (name, args) => {
        if (name === 'get_app_state') return { ready: true, theme: 'dark', onboardingComplete: true, settings: {} };
        if (name === 'get_calendar_api_availability') {
          window.__availabilityCalls++;
          if (window.__availability === 'pending') return new Promise(resolve => window.__pending.push(resolve));
          return window.__availability;
        }
        if (name === 'configure_connection') { window.__connections.push(args.connection); return {}; }
        if (name === 'save_settings') {
          if (window.__failSave) throw new Error('Save fixture failed');
          window.__saves.push(args.settings);
          return { calendarStatus: args.settings.calendarColorsEnabled ? 'cached' : 'off' };
        }
        if (name === 'get_theme') return 'dark';
        return null;
      } } };
    });
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    const toggle = page.locator('#calendar-colors-enabled');
    let nextPort = 31010;
    const saveConnection = async status => {
      await page.evaluate(value => { window.__availability = value; }, status);
      const before = await page.evaluate(() => window.__connections.length);
      await page.locator('#advanced-nav').click();
      if (before === 0) await page.locator('#advanced-api-key').fill('fixture-api-key');
      await page.locator('#advanced-api-port').fill(String(nextPort++));
      await page.locator('#save-button').click();
      await page.waitForFunction(count => window.__connections.length === count + 1, before);
    };
    const navigateToCalendar = async () => {
      await page.locator('#calendar-events-nav').click();
      await page.locator('#calendar-events-tab-0').click();
    };
    assert.equal(await toggle.isChecked(), true);
    await page.waitForFunction(() => document.getElementById('calendar-colors-help').textContent.includes('Add an Anytype API key'));
    assert.equal(await toggle.isDisabled(), true);
    await saveConnection('available');
    await navigateToCalendar();
    await toggle.waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.getElementById('calendar-colors-enabled').disabled);
    const deprecationHelp = page.getByRole('button', { name: 'Calendar Colors deprecation warning' });
    assert.equal(await deprecationHelp.count(), 1);
    assert.equal(await deprecationHelp.evaluate(button => button.closest('.help-tooltip-warning') != null), true);
    await deprecationHelp.hover();
    assert.equal(await page.locator('[role="tooltip"][data-open="true"]').textContent(), 'This features is deprecated and will be removed sometime in the future, use color by property instead.');
    await toggle.focus();
    await page.keyboard.press('Space');
    assert.equal(await toggle.isChecked(), false);
    await page.evaluate(() => window.BlobUI.discardChanges());
    assert.equal(await toggle.isChecked(), true);
    await toggle.uncheck();
    await page.evaluate(() => { window.__failSave = true; });
    await page.locator('#save-button').click();
    await page.waitForFunction(() => !document.getElementById('save-button').disabled);
    assert.equal(await toggle.isChecked(), false);
    await page.evaluate(() => { window.__failSave = false; });
    await page.locator('#save-button').click();
    await page.waitForFunction(() => window.__saves.length === 1);
    assert.equal(await page.evaluate(() => window.__saves[0].calendarColorsEnabled), false);
    await saveConnection('unavailable');
    await navigateToCalendar();
    await page.waitForFunction(() => document.getElementById('calendar-colors-help').textContent.includes('unavailable'));
    assert.equal(await toggle.isDisabled(), true);
    assert.equal(await toggle.isChecked(), false);
    await saveConnection('pending');
    await navigateToCalendar();
    await page.waitForFunction(() => window.__pending.length > 0);
    assert.equal(await toggle.isDisabled(), true);
    await saveConnection('available');
    await navigateToCalendar();
    await page.waitForFunction(() => !document.getElementById('calendar-colors-enabled').disabled);
    await page.evaluate(() => { window.__pending.splice(0).forEach(resolve => resolve('unavailable')); });
    assert.equal(await toggle.isDisabled(), false);
    assert.equal(await toggle.isChecked(), false);
    // A stale result never sticks: Ctrl+R re-checks the connection and unlocks the toggle once the API answers.
    await page.evaluate(() => { window.__availability = 'unavailable'; });
    const checked = await page.evaluate(() => window.__availabilityCalls);
    await page.evaluate(() => window.BlobUI.AppReload.run({ checkUpdates: false }));
    assert.equal(await page.evaluate(() => window.__availabilityCalls), checked + 1);
    await page.waitForFunction(() => document.getElementById('calendar-colors-help').textContent.includes('unavailable'));
    assert.equal(await toggle.isDisabled(), true);
    await page.evaluate(() => { window.__availability = 'available'; });
    await page.evaluate(() => window.BlobUI.AppReload.run({ checkUpdates: false }));
    await page.waitForFunction(() => !document.getElementById('calendar-colors-enabled').disabled);
    assert.equal(await page.locator('#calendar-colors-help').isHidden(), true);
    for (const theme of ['dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await page.locator('#calendar-events-panel-0').screenshot({ path: path.join(root, theme + '.png') });
    }
  } finally { await context.close(); }
});
