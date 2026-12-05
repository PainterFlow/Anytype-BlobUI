const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

const uiDirectory = path.resolve(__dirname, '../ui');

function cssFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return cssFiles(fullPath);
    return entry.isFile() && entry.name.endsWith('.css') && !entry.name.startsWith('liquid-glass') ? [fullPath] : [];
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

test('non-Glisse rounded rectangles declare squircle corners', () => {
  const failures = [];
  for (const file of cssFiles(uiDirectory)) {
    const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1].trim().replace(/\s+/g, ' ');
      if (!selector || selector.startsWith('@')) continue;
      const rules = declarations(match[2]);
      const radiusRules = rules.filter(({ property }) => /^border(?:-[a-z-]+)?-radius$/.test(property));
      if (!radiusRules.length) continue;
      const shape = rules.find(({ property }) => property === 'corner-shape')?.value;
      for (const radius of radiusRules) {
        if (isZeroRadius(radius.value) || isCircularRadius(radius.value)) continue;
        if (radius.value === 'inherit' && selector.includes('.sidebar-action::before')) continue;
        if (shape !== 'squircle') {
          failures.push(`${path.relative(uiDirectory, file)}: ${selector} (${radius.property}: ${radius.value})`);
        }
      }
    }
  }
  assert.deepEqual(failures.slice(0, 20), [], `Rounded rectangles missing corner-shape: squircle:\n${failures.slice(0, 20).join('\n')}`);
});

test('representative non-Glisse controls compute squircle corners while circular controls stay round', async () => {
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
      const shape = selector => {
        const element = document.querySelector(selector);
        return element ? getComputedStyle(element).cornerTopLeftShape : null;
      };
      const switchThumb = document.querySelector('.switch-track');
      const navigation = shape('.nav-item');
      document.documentElement.dataset.sidebarCollapsed = 'true';
      const collapsedNavigation = shape('.nav-item');
      document.documentElement.dataset.sidebarCollapsed = 'false';
      return {
        navigation,
        collapsedNavigation,
        settingsGroup: shape('.settings-list'),
        textInput: shape('.input-field input'),
        picker: shape('.kanban-select-trigger'),
        dialog: shape('.confirm-dialog'),
        circularIconButton: shape('.neutral-icon-button'),
        switchThumb: switchThumb ? getComputedStyle(switchThumb, '::after').cornerTopLeftShape : null,
      };
    });
    for (const key of ['navigation', 'settingsGroup', 'textInput', 'picker', 'dialog']) {
      assert.equal(result[key], 'superellipse(2)', `${key} must use squircle corners`);
    }
    assert.equal(result.collapsedNavigation, 'superellipse(1)', 'collapsed circular navigation buttons must stay circular');
    assert.equal(result.circularIconButton, 'superellipse(1)', 'intentional circular icon buttons must stay circular');
    assert.equal(result.switchThumb, 'superellipse(1)', 'intentional circular switch thumbs must stay circular');
  } finally {
    await browser.close();
  }
});
