const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const helpText = 'Toggles the experimental Liquid Glass UI that uses Glisse, disable it incase you experience bugs / don’t like the UI. Don’t worry, it wont become the default on windows, although it might become the forced default on MacOS one day as it matches MacOS style more. Additional visual testing for MacOS is still needed.';

async function launchFixture(settings) {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 }, colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(settings => {
    window.__TAURI__ = { core: { invoke: async (name, args) => {
      if (name === 'get_app_state') return {
        ready: true, onboardingComplete: true, theme: 'dark', previewTheme: 'dark', hasSavedApiKey: true,
        apiIp: '127.0.0.1', apiPort: 31009,
        settings: { developerMode: true, ...settings },
      };
      if (name === 'get_updater_state') return { installDirectory: 'C:/fixture', automaticChecksEnabled: false };
      if (name === 'get_calendar_api_availability') return 'available';
      if (name === 'get_release_notes') return null;
      if (name === 'save_settings') { window.savedSettings = args.settings; return {}; }
      return {};
    } } };
  }, settings);
  return { browser, page, errors };
}

function ultraAdvancedGroups(page) {
  return page.evaluate(() => {
    const section = document.getElementById('ultra-advanced-heading')?.closest('section');
    return [...(section?.querySelectorAll(':scope > .settings-list') || [])].map(group => group.textContent);
  });
}

test('Liquid Glass variant 1 exposes the beta disable control with native Glisse components', {
  skip: !require('node:fs').existsSync(chromePath) && 'Google Chrome is required for the isolated Liquid Glass check.',
  timeout: 60000,
}, async () => {
  const { browser, page, errors } = await launchFixture({ liquidGlassExperiment: 'enable-liquid-glass-ui' });
  try {
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady && document.documentElement.dataset.liquidGlass === 'enabled');
    await page.locator('#advanced-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button', { hasText: 'App Settings' }).click();

    const groups = await ultraAdvancedGroups(page);
    assert.equal(groups.length, 2, 'The Liquid Glass disable setting gets its own box below Developer Mode.');
    assert.match(groups[0], /Enable Developer Mode/);
    assert.match(groups[1], /Disable beta liquid glass UI/);

    const liquidControl = await page.evaluate(() => {
      const control = document.getElementById('disable-beta-liquid-glass-ui');
      const hint = document.querySelector('[aria-label="Disable beta liquid glass UI help"]');
      return {
        switchGlisse: control?.classList.contains('lg-switch') === true,
        checked: control?.getAttribute('aria-checked'),
        hintGlisse: hint?.classList.contains('lg-button') === true,
        hintWrench: hint?.classList.contains('liquid-hint-dev-info') === true,
      };
    });
    assert.deepEqual(liquidControl, {
      switchGlisse: true,
      checked: 'false',
      hintGlisse: true,
      hintWrench: true,
    }, 'The experiment renders the toggle and attached wrench with Glisse components.');

    await page.getByRole('button', { name: 'Disable beta liquid glass UI help' }).click();
    await page.waitForSelector('.lg-sheet[open]');
    assert.equal(await page.locator('.lg-sheet[open] .liquid-hint-text').innerText(), helpText);
    await page.locator('.lg-sheet[open] .lg-sheet-close').click();
    await page.waitForFunction(() => !document.querySelector('.lg-sheet[open]'));

    await page.locator('#disable-beta-liquid-glass-ui').click();
    await page.waitForFunction(() => document.getElementById('disable-beta-liquid-glass-ui')?.getAttribute('aria-checked') === 'true');
    await page.locator('.liquid-settings-toolbar #save-button').click();
    await page.waitForFunction(() => window.savedSettings?.disableBetaLiquidGlassUi === true);
    assert.equal(await page.evaluate(() => window.savedSettings.liquidGlassExperiment), 'enable-liquid-glass-ui',
      'Saving the UI override must not rewrite the experiment selection.');
    await page.locator('.liquid-settings-toolbar #restart-button').waitFor({ state: 'visible' });
    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
  } finally {
    await browser.close();
  }
});

test('the beta disable setting overrides Liquid Glass activation without changing variant membership', {
  skip: !require('node:fs').existsSync(chromePath) && 'Google Chrome is required for the isolated Liquid Glass check.',
  timeout: 60000,
}, async () => {
  const { browser, page, errors } = await launchFixture({
    liquidGlassExperiment: 'enable-liquid-glass-ui',
    disableBetaLiquidGlassUi: true,
  });
  try {
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.liquidGlass || ''), '',
      'The saved beta disable preference prevents the Liquid Glass runtime from activating.');

    await page.locator('#advanced-nav').click();
    await page.locator('#advanced-app-tab').click();
    const groups = await ultraAdvancedGroups(page);
    assert.equal(groups.length, 2, 'Variant membership still exposes the control while its UI override is active.');
    assert.match(groups[1], /Disable beta liquid glass UI/);
    const normalControl = await page.evaluate(() => {
      const control = document.getElementById('disable-beta-liquid-glass-ui');
      const hint = document.querySelector('[aria-label="Disable beta liquid glass UI help"]');
      return {
        input: control?.tagName === 'INPUT' && control.getAttribute('role') === 'switch',
        glisse: control?.classList.contains('lg-switch') === true,
        checked: control?.checked,
        hintGlisse: hint?.classList.contains('lg-button') === true,
      };
    });
    assert.deepEqual(normalControl, { input: true, glisse: false, checked: true, hintGlisse: false });

    await page.locator('#disable-beta-liquid-glass-ui').click();
    await page.locator('#save-button').click();
    await page.waitForFunction(() => window.savedSettings?.disableBetaLiquidGlassUi === false);
    assert.equal(await page.evaluate(() => window.savedSettings.liquidGlassExperiment), 'enable-liquid-glass-ui');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.liquidGlass || ''), '',
      'The existing runtime remains unchanged until the required restart.');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
