const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

const uiDirectory = path.resolve(__dirname, '../ui');

function cssFiles(directory, includeGlass = false) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return cssFiles(fullPath, includeGlass);
    return entry.isFile() && entry.name.endsWith('.css') && (includeGlass || !entry.name.startsWith('liquid-glass')) ? [fullPath] : [];
  });
}

function declarations(ruleBody) {
  return [...ruleBody.matchAll(/(?:^|;)\s*([a-zA-Z-]+)\s*:\s*([^;]+)/g)]
    .map(match => ({ property: match[1].trim().toLowerCase(), value: match[2].trim() }));
}

function radiusTokens(value) {
  return value.split('/').flatMap(part => part.trim().split(/\s+/)).filter(Boolean);
}

function isZeroRadius(value) {
  return radiusTokens(value).every(token => /^0(?:\.0+)?(?:px)?$/i.test(token));
}

function isCircularRadius(value) {
  return radiusTokens(value).every(token => token === '50%');
}

const interactiveRoundedSelectors = new Set([
  '.nav-item',
  '.repository-link',
  '.switch-track',
  '.kanban-select-trigger',
  '.kanban-select-option',
  '.banner-image-button, .release-notes-nav-button',
  '.banner-reset-button',
  '.update-check-button',
  '.blob-backup-button',
  '.help-item',
  '.keybind-button',
  '.keybind-keycap',
  '.copy-logs, .clear-logs',
  '.confirm-actions button',
  '.documentation-item',
  '.connection-actions button',
  '.manage-connection',
  '.installation-settings-box .clear-cache-button',
  '.uninstall-button',
  '.button-text',
  '.button-icon',
  '.catalog-list-heading',
  '.formula-button, .formula-variable-button, .formula-remove-calculation, .formula-property-insert',
  '.formula-view-row',
  '.formula-key',
]);

function roundedShapeRules(includeGlass = false) {
  return cssFiles(uiDirectory, includeGlass).flatMap(file => {
    const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
      file,
      selector: match[1].trim().replace(/\s+/g, ' '),
      rules: declarations(match[2]),
    })).filter(({ selector }) => selector && !selector.startsWith('@'));
  });
}

test('non-Glisse rounded rectangles declare squircle corners', () => {
  const failures = [];
  for (const { file, selector, rules } of roundedShapeRules()) {
    const radiusRules = rules.filter(({ property }) => /^border(?:-[a-z-]+)?-radius$/.test(property));
    if (!radiusRules.length) continue;
    const shape = rules.find(({ property }) => property === 'corner-shape')?.value;
    if (interactiveRoundedSelectors.has(selector) || selector.includes('::-webkit-scrollbar')) continue;
    for (const radius of radiusRules) {
      if (isZeroRadius(radius.value) || isCircularRadius(radius.value)) continue;
      if (radius.value === 'inherit' && selector.includes('.sidebar-action::before')) continue;
      if (shape !== 'squircle') {
        failures.push(`${path.relative(uiDirectory, file)}: ${selector} (${radius.property}: ${radius.value})`);
      }
    }
  }
  assert.deepEqual(failures.slice(0, 20), [], `Rounded rectangles missing corner-shape: squircle:\n${failures.slice(0, 20).join('\n')}`);
});

test('app scrollbars use only round corners', () => {
  const rules = roundedShapeRules(true).filter(({ selector }) => selector.includes('::-webkit-scrollbar'));
  assert.ok(rules.some(({ selector }) => selector.includes('.release-notes-dialog::-webkit-scrollbar-thumb')));
  for (const { file, selector, rules: declarations } of rules) {
    const shape = declarations.find(({ property }) => property === 'corner-shape');
    if (shape) assert.equal(shape.value, 'round', path.relative(uiDirectory, file) + ': ' + selector);
  }
});

test('regular Settings buttons and switch tracks do not declare squircle corners', () => {
  const failures = [];
  const radii = new Map();
  for (const { file, selector, rules } of roundedShapeRules()) {
    if (!interactiveRoundedSelectors.has(selector)) continue;
    const key = file + '|' + selector;
    if (rules.some(({ property }) => /^border(?:-[a-z-]+)?-radius$/.test(property))) radii.set(key, true);
    if (rules.find(({ property }) => property === 'corner-shape')?.value === 'squircle') {
      failures.push(path.relative(uiDirectory, file) + ': ' + selector + ' still declares squircle corners');
    }
  }
  for (const { file, selector } of roundedShapeRules()) {
    if (!interactiveRoundedSelectors.has(selector)) continue;
    const key = file + '|' + selector;
    if (!radii.has(key)) failures.push(path.relative(uiDirectory, file) + ': ' + selector + ' lost its intended border radius');
  }
  const uniqueFailures = [...new Set(failures)];
  assert.deepEqual(uniqueFailures, [], 'Interactive controls must keep their radii without squircle corners:\n' + uniqueFailures.slice(0, 20).join('\n'));
});

test('regular buttons and switch tracks stay round while deliberate panels and fields keep squircles', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.__TAURI__ = { core: { invoke: async command => {
        if (command === 'get_app_state') return { ready: true, onboardingComplete: true, theme: 'dark', settings: {} };
        if (command === 'load_kanban_formulas') return { configuration: { version: 2, display: 'balanced', definitions: [] } };
        if (command === 'load_calendar_rules') return { version: 1, types: [] };
        if (command === 'get_calendar_api_availability') return 'missing';
        return null;
      } } };
    });
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    const result = await page.evaluate(() => {
      const style = selector => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const computed = getComputedStyle(element);
        return {
          shape: computed.cornerTopLeftShape,
          radius: computed.borderTopLeftRadius,
        };
      };
      const trackStyle = selector => {
        const input = document.querySelector(selector);
        const track = input?.nextElementSibling?.classList.contains('switch-track') ? input.nextElementSibling : null;
        if (!track) return null;
        const computed = getComputedStyle(track);
        const thumb = getComputedStyle(track, '::after');
        return {
          shape: computed.cornerTopLeftShape,
          radius: computed.borderTopLeftRadius,
          thumbShape: thumb.cornerTopLeftShape,
          thumbRadius: thumb.borderTopLeftRadius,
          width: computed.width,
          height: computed.height,
        };
      };
      const navigation = style('.nav-item');
      document.documentElement.dataset.sidebarCollapsed = 'true';
      const collapsedNavigation = style('.nav-item');
      document.documentElement.dataset.sidebarCollapsed = 'false';
      return {
        navigation,
        collapsedNavigation,
        picker: style('.kanban-select-trigger'),
        updateButton: style('#check-updates-button'),
        backupButton: style('#create-blob-backup-button'),
        uninstallButton: style('#uninstall-button'),
        releaseArrow: style('#release-notes-previous'),
        confirmButton: style('#api-key-removal-save'),
        copyLogs: style('#copy-logs'),
        onTrack: trackStyle('#include-selections'),
        offTrack: trackStyle('#native-accent'),
        settingsGroup: style('.settings-list'),
        textInput: style('.input-field input'),
        dialog: style('.confirm-dialog'),
        circularIconButton: style('.neutral-icon-button'),
      };
    });

    for (const key of ['navigation', 'picker', 'updateButton', 'backupButton', 'uninstallButton', 'releaseArrow', 'confirmButton', 'copyLogs']) {
      assert.match(result[key]?.shape || '', /^(round|superellipse\(1\))$/, `${key} must use its pre-squircle circular corners`);
    }
    assert.equal(result.navigation.radius, '6px', 'Navigation rows keep their original 6px radius.');
    assert.match(result.collapsedNavigation?.shape || '', /^(round|superellipse\(1\))$/, 'collapsed circular navigation buttons must stay circular');
    assert.equal(result.collapsedNavigation.radius, '50%', 'Collapsed navigation keeps its circular radius.');
    assert.equal(result.picker.radius, '10px', 'Select triggers keep their original 10px radius.');
    assert.equal(result.updateButton.radius, '20px', 'Pill buttons keep their original 20px radius.');
    assert.equal(result.releaseArrow.radius, '24px', 'Release-note arrows keep their original 24px radius.');

    for (const key of ['onTrack', 'offTrack']) {
      assert.match(result[key]?.shape || '', /^(round|superellipse\(1\))$/, `${key} must be a circular pill track`);
      assert.equal(result[key]?.radius, '24px', `${key} keeps the original pill radius`);
      assert.match(result[key]?.thumbShape || '', /^(round|superellipse\(1\))$/, `${key} thumb stays circular`);
      assert.equal(result[key]?.thumbRadius, '50%', `${key} thumb keeps its circular radius`);
      assert.equal(result[key]?.width, '40px', `${key} keeps the 40px track width`);
      assert.equal(result[key]?.height, '24px', `${key} keeps the 24px track height`);
    }

    for (const [id, label] of [['include-selections', 'on'], ['native-accent', 'off']]) {
      const track = page.locator('#' + id + ' + .switch-track');
      const [outside, corner, center] = await elementPixels(page, track, [[-2, -2], [3, 3], [20, 12]]);
      assert.ok(
        colourDistance(corner, outside) < colourDistance(corner, center),
        label + ' switch track pixel at the circularly empty corner must stay outside the pill track.',
      );
    }

    for (const key of ['settingsGroup', 'textInput', 'dialog']) {
      assert.equal(result[key]?.shape, 'superellipse(2)', `${key} deliberately keeps squircle corners`);
    }
    assert.match(result.circularIconButton?.shape || '', /^(round|superellipse\(1\))$/, 'intentional circular icon buttons must stay circular');
  } finally {
    await browser.close();
  }
});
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
