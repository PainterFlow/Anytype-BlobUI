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
        if (name === 'discover_calendar_colors') {
          window.__calendarDiscoveryCount = (window.__calendarDiscoveryCount || 0) + 1;
          if (window.__calendarDiscoveryCount > 1) await new Promise(resolve => setTimeout(resolve, 450));
          return {
          types: [{ spaceId: 'space-a', key: 'task', name: 'Task', space: 'Work', properties: [
            { key: 'status', name: 'Status', format: 'select' }, { key: 'done', name: 'Done', format: 'checkbox' },
          ] }],
          views: [{ target: target('month'), name: 'Month', space: 'Work', source: 'Tasks', kind: 'Calendar' }],
          };
        }
        if (name === 'discover_codex_spaces') return [];
        if (name === 'discover_anyblob_types') return { types: [], errors: [] };
        return null;
      } } };
    });

    await loadSettings(page);
    await page.waitForFunction(() => window.appReady && document.documentElement.dataset.liquidGlass === 'enabled');
    assert.equal(await page.locator('#calendar-rule-dialog[open]').count(), 0, 'The calendar modal starts closed.');

    await page.locator('#calendar-events-nav').click();
    const deprecationHelp = page.getByRole('button', { name: 'Calendar Colors deprecation warning' });
    await deprecationHelp.waitFor({ state: 'visible' });
    const calendarColorsChecked = await page.evaluate(() => document.getElementById('calendar-colors-enabled')?.getAttribute('aria-checked'));
    await deprecationHelp.click();
    await page.waitForSelector('.lg-sheet[open]');
    assert.equal(await page.locator('.lg-sheet[open] .lg-sheet-title').textContent(), 'Calendar Colors');
    assert.equal(await page.locator('.lg-sheet[open] .liquid-hint-text').textContent(), 'This features is deprecated and will be removed sometime in the future, use color by property instead.');
    assert.equal(await page.evaluate(() => document.getElementById('calendar-colors-enabled')?.getAttribute('aria-checked')), calendarColorsChecked,
      'Opening the Liquid Glass deprecation hint does not toggle Calendar Colors.');
    await page.locator('.lg-sheet[open] .lg-sheet-close').click();
    await page.waitForFunction(() => !document.querySelector('.lg-sheet[open]'));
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
        rowWidth: document.querySelector('.calendar-rule-row').getBoundingClientRect().width,
        rowRight: document.querySelector('.calendar-rule-row').getBoundingClientRect().right,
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
    await page.waitForTimeout(1100);
    const hoverGeometry = await page.evaluate(() => ({
      pickerX: document.querySelector('.calendar-property-picker').getBoundingClientRect().x,
      rowWidth: document.querySelector('.calendar-rule-row').getBoundingClientRect().width,
      rowRight: document.querySelector('.calendar-rule-row').getBoundingClientRect().right,
    }));
    assert.ok(Math.abs(hoverGeometry.pickerX - before.pickerX) <= 0.1, 'Hovering the close button does not move the selector.');
    assert.ok(Math.abs(hoverGeometry.rowWidth - before.rowWidth) <= 0.1, 'Hovering the close button does not shrink the selector row.');
    assert.ok(Math.abs(hoverGeometry.rowRight - before.rowRight) <= 0.1, 'Hovering the close button does not move the row edge.');

    assert.equal(await page.locator('.calendar-property-picker .lg-combobox').count(), 0, 'The property selector is a button/menu, not a search input.');
    const picker = page.locator('.calendar-property-picker .kanban-select-trigger').first();
    await picker.hover();
    await page.waitForTimeout(350);
    assert.equal(await page.locator('#calendar-override-search:visible').count(), 0, 'Hovering the property selector does not reveal the override search bar.');
    assert.equal(await page.locator('.calendar-modal-controls:visible').count(), 0, 'Hovering the property selector does not reveal chooser controls.');
    await picker.click();
    await page.waitForSelector('.calendar-property-menu[data-state="open"]');
    await page.locator('.calendar-property-menu [role="option"]').filter({ hasText: 'Status' }).click();
    await page.waitForFunction(() => document.querySelector('.calendar-property-picker')?.textContent.includes('Status'));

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
        reloadWidth: document.getElementById('calendar-override-reload').getBoundingClientRect().width,
        filterWidth: document.querySelector('#calendar-override-filter-control button').getBoundingClientRect().width,
        reloadFill: getComputedStyle(document.querySelector('#calendar-override-reload svg')).fill,
        reloadStroke: getComputedStyle(document.querySelector('#calendar-override-reload svg')).stroke,
      };
    });
    assert.ok(Math.abs(chooser.inset - 16) <= 0.1, 'The calendar chooser keeps the shared 16px modal inset.');
    assert.equal(chooser.toolbarBackground, 'rgba(0, 0, 0, 0)', 'The fixed chooser toolbar does not paint an opaque stripe.');
    assert.match(chooser.rowShape, /^(round|superellipse\(1\))$/, 'Glisse calendar rows keep Glisse round corners.');
    assert.ok(chooser.rowWidth > 400, 'The calendar chooser rows use the modal width.');
    assert.ok(Math.abs(chooser.reloadWidth - 32) <= 0.1, 'The reload button stays at the compact 32px toolbar size.');
    assert.ok(Math.abs(chooser.filterWidth - 32) <= 0.1, 'The filter button stays at the compact 32px toolbar size.');
    assert.equal(chooser.reloadFill, 'none', 'The reload icon must not paint a black fill while busy.');
    assert.notEqual(chooser.reloadStroke, 'none', 'The reload icon keeps its visible stroke.');

    const reload = page.locator('#calendar-override-reload').first();
    await reload.click();
    await page.waitForFunction(() => document.getElementById('calendar-override-reload')?.getAttribute('aria-busy') === 'true');
    const busyIcon = await reload.locator('svg').evaluate(icon => ({
      fill: getComputedStyle(icon).fill, stroke: getComputedStyle(icon).stroke,
    }));
    assert.equal(busyIcon.fill, 'none', 'The reload icon does not turn into a black filled glyph while reloading.');
    assert.notEqual(busyIcon.stroke, 'none', 'The reload icon keeps its stroke visible while reloading.');
    await page.waitForFunction(() => document.getElementById('calendar-override-reload')?.getAttribute('aria-busy') === 'false');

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
