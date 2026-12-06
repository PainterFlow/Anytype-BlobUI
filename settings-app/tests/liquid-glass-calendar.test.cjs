const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('Liquid Glass calendar color modal closes and keeps selectors stable', {
  skip: !require('node:fs').existsSync(chromePath) && 'Google Chrome is required for the isolated Liquid Glass check.',
  timeout: 30000,
}, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const target = viewId => ({ spaceId: 'space-a', objectId: 'host', blockId: 'calendar', viewId });
      window.__TAURI__ = { core: { invoke: async name => {
        if (name === 'get_app_state') return {
          ready: true, onboardingComplete: true, theme: 'dark', previewTheme: 'dark', hasSavedApiKey: true,
          themeDirectory: 'Settings/themes/built-in-themes', customThemes: [],
          settings: {
            fontFamily: 'Inter', codeFontFamily: 'Consolas', accentColor: '#DE50DE', themeColor: '#191918',
            liquidGlassExperiment: 'enable-liquid-glass-ui', fullscreenExperiment: 'enable-full-screen', developerMode: true,
            codexIntegration: { spaces: {} },
          },
        };
        if (name === 'get_updater_state') return { automaticChecksEnabled: false };
        if (name === 'get_anytype_theme') return 'dark';
        if (name === 'get_anytype_version') return 'Fixture';
        if (name === 'get_calendar_api_availability') return 'available';
        if (name === 'load_kanban_formulas') return { configuration: { version: 2, display: 'balanced', definitions: [] } };
        if (name === 'discover_kanban_views') return { views: [] };
        if (name === 'load_calendar_rules') return { version: 1, types: [] };
        if (name === 'discover_calendar_colors') return {
          types: [{ spaceId: 'space-a', key: 'task', name: 'Task', space: 'Work', properties: [
            { key: 'status', name: 'Status', format: 'select' }, { key: 'done', name: 'Done', format: 'checkbox' },
          ] }],
          views: [{ target: target('month'), name: 'Month', space: 'Work', source: 'Tasks', kind: 'Calendar' }],
        };
        if (name === 'discover_codex_spaces') return [];
        if (name === 'discover_anyblob_types') return { types: [], errors: [] };
        return null;
      } } };
    });

    await loadSettings(page);
    await page.waitForFunction(() => window.appReady && document.documentElement.dataset.liquidGlass === 'enabled');
    assert.equal(await page.locator('#calendar-rule-dialog[open]').count(), 0, 'The calendar modal starts closed.');

    await page.locator('#calendar-events-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button').filter({ hasText: 'Color by property' }).click();
    await page.locator('#calendar-type-list .formula-view-row').filter({ hasText: 'Task' }).first().click();
    await page.waitForSelector('#calendar-rule-dialog[open]');
    await page.waitForTimeout(350);

    const before = await page.evaluate(() => {
      const dialog = document.getElementById('calendar-rule-dialog');
      const close = dialog.querySelector('.lg-sheet-close');
      const closeBounds = close.getBoundingClientRect();
      const iconBounds = close.querySelector('svg').getBoundingClientRect();
      return {
        pickerX: document.querySelector('.calendar-property-picker').getBoundingClientRect().x,
        closeWidth: closeBounds.width,
        closeHeight: closeBounds.height,
        closeDx: (iconBounds.x + iconBounds.width / 2) - (closeBounds.x + closeBounds.width / 2),
        closeDy: (iconBounds.y + iconBounds.height / 2) - (closeBounds.y + closeBounds.height / 2),
        iconWidth: iconBounds.width,
        iconHeight: iconBounds.height,
      };
    });
    assert.ok(Math.abs(before.closeWidth - 40) <= 0.1, 'The native Glisse close button uses its 40px width.');
    assert.ok(Math.abs(before.closeHeight - 40) <= 0.1, 'The native Glisse close button uses its 40px height.');
    assert.ok(Math.abs(before.closeDx) <= 0.1, 'The close glyph is horizontally centered.');
    assert.ok(Math.abs(before.closeDy) <= 0.1, 'The close glyph is vertically centered.');
    assert.ok(before.iconWidth >= 19.5 && before.iconHeight >= 19.5, 'The close glyph is not undersized.');

    const closeButton = page.locator('#calendar-rule-dialog .lg-sheet-close');
    await closeButton.hover();
    await page.waitForTimeout(650);
    const hoverPickerX = await page.evaluate(() => document.querySelector('.calendar-property-picker').getBoundingClientRect().x);
    assert.ok(Math.abs(hoverPickerX - before.pickerX) <= 0.1, 'Hovering the close button does not move the selector.');

    await page.locator('.calendar-modal-content > .formula-button').click();
    await page.waitForFunction(() => document.getElementById('calendar-rule-dialog')?.dataset.screen === 'calendars');
    await page.waitForSelector('.calendar-view-results .catalog-list-row');
    const chooser = await page.evaluate(() => {
      const card = document.querySelector('#calendar-rule-dialog .lg-modal-card').getBoundingClientRect();
      const content = document.querySelector('.calendar-modal-content').getBoundingClientRect();
      const toolbar = document.querySelector('.calendar-sticky-toolbar');
      const row = document.querySelector('.calendar-view-results .catalog-list-row');
      return {
        inset: content.x - card.x,
        toolbarBackground: getComputedStyle(toolbar).backgroundColor,
        rowShape: getComputedStyle(row).getPropertyValue('corner-shape'),
        rowWidth: row.getBoundingClientRect().width,
      };
    });
    assert.ok(Math.abs(chooser.inset - 16) <= 0.1, 'The calendar chooser keeps the shared 16px modal inset.');
    assert.equal(chooser.toolbarBackground, 'rgba(0, 0, 0, 0)', 'The fixed chooser toolbar does not paint an opaque stripe.');
    assert.match(chooser.rowShape, /^(round|superellipse\(1\))$/, 'Glisse calendar rows keep Glisse round corners.');
    assert.ok(chooser.rowWidth > 400, 'The calendar chooser rows use the modal width.');

    await page.locator('.calendar-view-results .catalog-list-row').first().click();
    await page.waitForFunction(() => document.getElementById('calendar-rule-dialog')?.dataset.screen === 'type');
    assert.equal(await page.locator('.calendar-rule-row').count(), 2, 'Selecting a calendar returns to the rules screen with its override.');
    const addShape = await page.locator('.calendar-modal-content > .formula-button').evaluate(button => getComputedStyle(button).getPropertyValue('corner-shape'));
    assert.match(addShape, /^(round|superellipse\(1\))$/, 'Add override keeps Glisse round corners.');

    await closeButton.click();
    await page.waitForFunction(() => document.getElementById('calendar-rule-backdrop').hidden);
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#calendar-rule-dialog[open]').count(), 0, 'The native Glisse close button closes the compatibility modal.');
    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
  } finally {
    await browser.close();
  }
});
