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

async function openLiquidSettings(browser, { views = [], viewport = { width: 1280, height: 900 }, delayCss = 0 } = {}) {
  const page = await browser.newPage({ viewport, colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (delayCss) {
    await page.route('**/assets/settings-root-*.css', async route => {
      await new Promise(resolve => setTimeout(resolve, delayCss));
      await route.continue();
    });
  }
  await page.addInitScript(views => {
    window.__liquidToolbarSamples = [];
    const sampleToolbar = () => {
      const logs = document.querySelector('.liquid-settings-toolbar .lg-toolbar-item[aria-label="Logs"]');
      const help = document.querySelector('.liquid-settings-toolbar #help-button');
      if (logs && help) {
        const group = logs.closest('.lg-toolbar-group');
        window.__liquidToolbarSamples.push({
          time: performance.now(), disabled: logs.disabled,
          visibility: group ? getComputedStyle(group).visibility : 'missing',
          width: group?.getBoundingClientRect().width || 0,
          logsX: group?.getBoundingClientRect().x || 0,
          helpX: help.getBoundingClientRect().x,
        });
      }
      requestAnimationFrame(sampleToolbar);
    };
    requestAnimationFrame(sampleToolbar);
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


async function rimAlphaAt(locator, x, y) {
  return locator.evaluate(async (element, point) => {
    const url = getComputedStyle(element).getPropertyValue('--lg-rim').match(/url\(["']?(.*?)["']?\)/)?.[1];
    if (!url) return null;
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const sx = Math.min(image.width - 1, Math.round(point[0] * image.width / element.offsetWidth));
    const sy = Math.min(image.height - 1, Math.round(point[1] * image.height / element.offsetHeight));
    return context.getImageData(sx, sy, 1, 1).data[3];
  }, [x, y]);
}

async function elementPixels(page, locator, points) {
  const box = await locator.boundingBox();
  const margin = 3;
  const shot = await page.screenshot({ clip: {
    x: box.x - margin, y: box.y - margin,
    width: box.width + margin * 2, height: box.height + margin * 2,
  } });
  return page.evaluate(async ({ base64, points: requested, margin: offset }) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return requested.map(([x, y]) => [...context.getImageData(Math.round(x + offset), Math.round(y + offset), 1, 1).data]);
  }, { base64: shot.toString('base64'), points, margin });
}

function colourDistance(left, right) {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}

test('rendered Glisse glass and switch tracks are circular in both switch states', { skip, timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const { page, errors } = await openLiquidSettings(browser);
    const toolbarButton = page.locator('.liquid-settings-toolbar .lg-toolbar-item').first();
    assert.equal(await toolbarButton.evaluate(element => getComputedStyle(element).getPropertyValue('corner-top-left-shape')), 'superellipse(1)');
    assert.ok((await rimAlphaAt(toolbarButton, 3, 3)) <= 2, 'The painted glass rim must be circular rather than filled into a squircle corner.');

    const switchControl = page.locator('.lg-switch').first();
    const track = switchControl.locator('.lg-switch-track').first();
    const assertRoundTrack = async label => {
      const pixels = await elementPixels(page, track, [[0, 0], [3, 3], [31, 13]]);
      const [outside, corner, center] = pixels;
      assert.ok(
        colourDistance(corner, outside) < colourDistance(corner, center),
        label + ': the switch track pixel at the circularly empty corner must stay outside the track.',
      );
    };
    await assertRoundTrack('initial switch state');
    await switchControl.click();
    await page.waitForTimeout(250);
    await assertRoundTrack('toggled switch state');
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
      exists: true, disabled: true, visibility: 'visible', groupWidth: 36, helpX: undefined,
    }, 'An empty Logs control remains mounted as a visible fixed-width slot.');

    await page.locator('#help-button').click();
    await page.locator('.lg-menu-card').getByText('What’s New?', { exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.liquid-settings-toolbar .lg-toolbar-item[aria-label="Logs"]')?.disabled);
    const populated = await measure();
    assert.equal(populated.disabled, false, 'The first new log entry enables the existing Logs control.');
    assert.equal(populated.visibility, 'visible', 'The Logs control stays visible in the reserved slot.');
    assert.equal(populated.groupWidth, empty.groupWidth, 'The Logs group width does not change.');
    assert.ok(Math.abs(populated.helpX - empty.helpX) <= 0.1, `The Help control must not move: ${empty.helpX} -> ${populated.helpX}`);
    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
    await page.close();
  } finally { await browser.close(); }
});


test('startup keeps the Logs toolbar slot visible and geometrically stable', { skip, timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const { page, errors } = await openLiquidSettings(browser);
    await page.waitForTimeout(800);
    const samples = await page.evaluate(() => window.__liquidToolbarSamples);
    assert.ok(samples.length > 5, 'The startup probe should capture toolbar frames.');
    const first = samples[0];
    for (const sample of samples) {
      assert.equal(sample.visibility, 'visible', 'Logs must not pop in from a hidden slot during startup.');
      assert.ok(Math.abs(sample.width - first.width) <= 0.1, `Logs width changed during startup: ${first.width} -> ${sample.width}`);
      assert.ok(Math.abs(sample.helpX - first.helpX) <= 0.1, `Help moved during startup: ${first.helpX} -> ${sample.helpX}`);
    }
    assert.ok(samples.some(sample => sample.disabled === true), 'The startup probe should capture the initially empty Logs state.');
    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
    await page.close();
  } finally { await browser.close(); }
});

test('a late-loading Liquid Glass stylesheet cannot leave squircle rims', { skip, timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const { page, errors } = await openLiquidSettings(browser, { delayCss: 1200 });
    const button = page.locator('.liquid-settings-toolbar .lg-toolbar-item').first();
    await page.waitForTimeout(1500);
    assert.ok((await rimAlphaAt(button, 3, 3)) <= 2, 'The painted rim must be circular even when the Liquid stylesheet is slow.');
    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
    await page.close();
  } finally { await browser.close(); }
});
