const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const skip = !fs.existsSync(chromePath) && 'Google Chrome is required for the isolated Liquid Glass checks.';

function kanbanViews(count = 32) {
  return Array.from({ length: count }, (_, index) => ({
    target: { spaceId: 'space-a', objectId: 'object-a', blockId: 'board', viewId: 'view-' + index },
    name: index === count - 1 ? 'zz-unique' : 'Board ' + String(index).padStart(2, '0'),
    space: 'Work', source: 'Tasks', kind: 'Collection',
    properties: [{ key: 'points', name: 'Points', format: 'number' }],
  }));
}

async function openLiquidSettings(browser, { views = [], viewport = { width: 1280, height: 900 } } = {}) {
  const page = await browser.newPage({ viewport, colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(views => {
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
      if (name === 'get_updater_state') return { currentVersion: 'v1.7.0', automaticChecksEnabled: false };
      if (name === 'get_anytype_theme') return 'dark';
      if (name === 'get_anytype_version') return 'Fixture';
      if (name === 'load_kanban_formulas') return { configuration: { version: 2, display: 'balanced', definitions: [] } };
      if (name === 'discover_kanban_views') return { views };
      if (name === 'load_calendar_rules') return { version: 1, types: [] };
      if (name === 'get_calendar_api_availability') return 'available';
      if (name === 'discover_calendar_colors') return { types: [], views: [] };
      if (name === 'discover_codex_spaces') return [];
      if (name === 'discover_anyblob_types') return { types: [], errors: [] };
      if (name === 'get_latest_release_notes') throw Error('Fixture offline');
      return null;
    } } };
  }, views);
  await loadSettings(page);
  await page.waitForFunction(() => window.appReady && document.documentElement.dataset.liquidGlass === 'enabled');
  return { page, errors };
}

function assertRound(value, message) {
  assert.match(value, /^(round|superellipse\(1\))$/, message);
}

test('base Settings squircles do not leak into representative Glisse controls', { skip, timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const { page, errors } = await openLiquidSettings(browser);
    const shapes = await page.evaluate(() => {
      const shape = element => element ? getComputedStyle(element).getPropertyValue('corner-shape') : 'missing';
      const input = document.getElementById('font-family');
      return {
        standardGroup: shape(document.querySelector('.settings-list')),
        bannerButton: shape(document.getElementById('choose-banner-image')),
        textRoot: shape(input?.closest('.lg-input')),
        textInner: shape(input),
        hexRoot: shape(document.querySelector('.color-text-input')),
        hexInner: shape(document.getElementById('accent-value')),
        hueRoot: shape(document.querySelector('.hue-slider')),
        hueInner: shape(document.getElementById('accent-hue')),
        switchTrack: shape(document.querySelector('.lg-switch-track')),
      };
    });
    assert.match(shapes.standardGroup, /^(squircle|superellipse\(2\))$/, 'Deliberate non-Glisse Settings groups keep squircles.');
    for (const key of ['bannerButton', 'textRoot', 'textInner', 'hexRoot', 'hexInner', 'hueRoot', 'hueInner', 'switchTrack']) {
      assertRound(shapes[key], key + ' keeps the Glisse round corner shape.');
    }

    await page.locator('#include-selections').click();
    await page.locator('.liquid-settings-toolbar #discard-button').click();
    await page.waitForSelector('#discard-confirmation-dialog[open]');
    assertRound(await page.locator('#discard-confirmation-undo').evaluate(element => getComputedStyle(element).getPropertyValue('corner-shape')),
      'Confirmation actions keep the Glisse round corner shape.');
    await page.locator('#discard-confirmation-close').click();
    await page.waitForFunction(() => document.getElementById('discard-confirmation-backdrop').hidden);

    await page.locator('#help-button').click();
    await page.locator('.lg-menu-card').getByText('What’s New?', { exact: true }).click();
    await page.waitForSelector('#release-notes-retry:not([hidden])');
    assertRound(await page.locator('#release-notes-retry').evaluate(element => getComputedStyle(element).getPropertyValue('corner-shape')),
      'The What’s New retry button keeps the Glisse round corner shape.');
    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
    await page.close();
  } finally { await browser.close(); }
});

test('filtering a long Liquid Glass list does not move rows when its scrollbar disappears', { skip, timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const { page, errors } = await openLiquidSettings(browser, { views: kanbanViews(), viewport: { width: 1100, height: 620 } });
    await page.locator('#kanban-views-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button').filter({ hasText: 'Kanban Calculations' }).click();
    await page.locator('.formula-view-row').first().waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('.liquid-settings-scroll')?.dataset.soften);
    const before = await page.evaluate(() => {
      const row = document.querySelector('.formula-view-row').getBoundingClientRect();
      const view = document.getElementById('liquid-settings-scroll-view');
      return { x: row.x, width: row.width, margin: getComputedStyle(view).marginRight };
    });
    await page.locator('#formula-search').fill('zz-unique');
    await page.waitForFunction(() => document.querySelectorAll('.formula-view-row').length === 1);
    await page.waitForFunction(() => !document.querySelector('.liquid-settings-scroll')?.dataset.soften);
    const after = await page.evaluate(() => {
      const row = document.querySelector('.formula-view-row').getBoundingClientRect();
      const view = document.getElementById('liquid-settings-scroll-view');
      return { x: row.x, width: row.width, margin: getComputedStyle(view).marginRight };
    });
    assert.equal(after.margin, before.margin, 'The scroll lane remains reserved after overflow disappears.');
    assert.ok(Math.abs(after.x - before.x) <= 0.1, `Rows must not move horizontally: ${before.x} -> ${after.x}`);
    assert.ok(Math.abs(after.width - before.width) <= 0.1, `Rows must not change width: ${before.width} -> ${after.width}`);
    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
    await page.close();
  } finally { await browser.close(); }
});

test('the asynchronous Logs control keeps a fixed toolbar slot', { skip, timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const { page, errors } = await openLiquidSettings(browser);
    await page.locator('#log-button').click();
    await page.locator('#clear-logs').click();
    await page.waitForFunction(() => document.querySelector('.liquid-settings-toolbar .lg-toolbar-item[aria-label="Logs"]')?.disabled);
    const measure = () => page.evaluate(() => {
      const logs = document.querySelector('.liquid-settings-toolbar .lg-toolbar-item[aria-label="Logs"]');
      const group = logs?.closest('.lg-toolbar-group');
      const help = document.getElementById('help-button').getBoundingClientRect();
      return {
        exists: Boolean(logs), disabled: logs?.disabled, visibility: group && getComputedStyle(group).visibility,
        groupWidth: group?.getBoundingClientRect().width, helpX: help.x,
      };
    });
    const empty = await measure();
    assert.deepEqual({ ...empty, helpX: undefined }, {
      exists: true, disabled: true, visibility: 'hidden', groupWidth: 36, helpX: undefined,
    }, 'An empty Logs control remains mounted as an invisible fixed-width slot.');

    await page.locator('#help-button').click();
    await page.locator('.lg-menu-card').getByText('What’s New?', { exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.liquid-settings-toolbar .lg-toolbar-item[aria-label="Logs"]')?.disabled);
    const populated = await measure();
    assert.equal(populated.disabled, false, 'The first new log entry enables the existing Logs control.');
    assert.equal(populated.visibility, 'visible', 'The Logs control becomes visible in the reserved slot.');
    assert.equal(populated.groupWidth, empty.groupWidth, 'The Logs group width does not change.');
    assert.ok(Math.abs(populated.helpX - empty.helpX) <= 0.1, `The Help control must not move: ${empty.helpX} -> ${populated.helpX}`);
    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
    await page.close();
  } finally { await browser.close(); }
});
