const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('Liquid Glass experiment keeps controls aligned, compact and interactive', {
  skip: !require('node:fs').existsSync(chromePath) && 'Google Chrome is required for the isolated Liquid Glass check.',
  timeout: 60000,
}, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.spaces = [{ id: 'one', name: 'Private' }, { id: 'two', name: 'Own Game' }];
      window.__TAURI__ = { core: { invoke: async (name, args) => {
        if (name === 'get_app_state') return {
          ready: true, onboardingComplete: true, theme: 'dark', previewTheme: 'dark', themeCss: '', hasSavedApiKey: true,
          themeDirectory: 'Settings/themes/built-in-themes',
          customThemes: [{ id: 'dark-mode-plus.css', name: 'Dark Mode+', author: 'PainterFlow11', mainColor: '#191918' }],
          settings: {
            fontFamily: 'Inter', codeFontFamily: 'Consolas', accentColor: '#DE50DE', enableCustomThemes: true,
            accentMode: 'custom', basedTheme: 'dark', themePreset: '', themeColor: '#191918', includeSelections: true,
            reducedMotion: false, tabHoverEffect: false, linkHoverEffect: false, objectMentionHoverEffect: false,
            kanbanViewStyle: 'balanced', collapsedCategories: false, calendarColorsEnabled: true, sidebarResizeMode: 'off',
            liquidGlassExperiment: 'enable-liquid-glass-ui', developerMode: true, alwaysStartFullscreen: false,
            codexIntegration: { spaces: {} },
          },
        };
        if (name === 'get_updater_state') return { automaticChecksEnabled: false };
        if (name === 'get_anytype_theme') return 'dark';
        if (name === 'get_anytype_version') return 'Fixture';
        if (name === 'load_kanban_formulas') return { configuration: { version: 2, display: 'balanced', definitions: [] } };
        if (name === 'load_calendar_rules') return { version: 1, types: [] };
        if (name === 'get_calendar_api_availability') return 'available';
        if (name === 'discover_codex_spaces') return window.spaces;
        if (name === 'discover_anyblob_types') return { types: [], errors: [] };
        if (name === 'save_settings') { window.saved = args.settings; return {}; }
        return null;
      } } };
    });

    await loadSettings(page);
    await page.waitForFunction(() => window.appReady && document.documentElement.dataset.liquidGlass === 'enabled');
    await page.waitForSelector('.hue-slider.lg-slider');

    const slider = await page.evaluate(() => {
      const root = document.querySelector('.hue-slider.lg-slider');
      const track = root.querySelector('.lg-slider-track').getBoundingClientRect();
      const thumb = root.querySelector('.lg-slider-thumb').getBoundingClientRect();
      return { trackCenter: track.top + track.height / 2, thumbCenter: thumb.top + thumb.height / 2 };
    });
    assert.ok(Math.abs(slider.trackCenter - slider.thumbCenter) < 0.51, 'The glass hue thumb stays centered on its track.');

    const includeSelections = page.locator('#include-selections');
    assert.equal(await includeSelections.getAttribute('aria-checked'), 'true');
    await includeSelections.click();
    assert.equal(await includeSelections.getAttribute('aria-checked'), 'false', 'The Glisse switch toggles once.');
    await includeSelections.click();
    assert.equal(await includeSelections.getAttribute('aria-checked'), 'true');
    await page.locator('#include-selections').evaluate(button => button.closest('label').querySelector(':scope > span').click());
    assert.equal(await includeSelections.getAttribute('aria-checked'), 'false', 'Clicking the switch row still toggles once.');
    await page.locator('#include-selections').evaluate(button => button.closest('label').querySelector(':scope > span').click());
    assert.equal(await includeSelections.getAttribute('aria-checked'), 'true');

    await page.locator('#preference-tab-2').click();
    await page.waitForTimeout(1100);
    const layout = await page.locator('#preferences-page .lg-tab-bar').evaluate(bar => {
      const center = element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2, width };
      };
      const tabs = [...bar.querySelectorAll('.lg-tab')];
      return {
        bar: center(bar),
        pane: center(bar.closest('.settings-content')),
        headingGap: bar.getBoundingClientRect().top - document.querySelector('.page-heading').getBoundingClientRect().bottom,
        lens: center(bar.querySelector('.lg-tab-lens')),
        tintLabel: center(bar.querySelectorAll('.lg-tab-tint .lg-tab-text')[2]),
        tabs: tabs.map(tab => ({
          button: center(tab),
          label: center(tab.querySelector('.lg-tab-text')),
          borderBottom: getComputedStyle(tab).borderBottomWidth,
        })),
      };
    });
    const centered = (a, b) => Math.abs(a - b) < 1;
    assert.ok(centered(layout.bar.x, layout.pane.x), 'The tab bar is centered in the Settings pane.');
    assert.equal(layout.headingGap, 24, 'The glass bar sits 8 pixels closer to the heading.');
    for (const { button, label, borderBottom } of layout.tabs) {
      assert.ok(label.width < button.width - 16, 'Glass tab widths leave room for their labels.');
      assert.ok(centered(button.x, label.x) && centered(button.y, label.y), 'Each label is centered in its tab.');
      assert.equal(borderBottom, '0px', 'Glass tabs do not keep the normal underline rim.');
    }
    const selected = layout.tabs[2].button;
    assert.ok(centered(selected.x, layout.lens.x) && centered(selected.x, layout.tintLabel.x), 'The glass lens and selected label match the tab position.');

    const banner = await page.evaluate(() => {
      const choose = document.getElementById('choose-banner-image');
      const input = document.getElementById('banner-image-input');
      input.click = () => { window.bannerInputClicked = true; };
      choose.click();
      return { glass: choose.classList.contains('lg-button'), clicked: window.bannerInputClicked === true };
    });
    assert.deepEqual(banner, { glass: true, clicked: true }, 'The banner action remains a working Glisse button after lazy replacement.');

    await page.locator('#preference-tab-2').focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#preference-panel-1').getAttribute('hidden'), null, 'Glisse keeps single-step arrow-key tab navigation.');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#preference-panel-0').getAttribute('hidden'), null);

    await page.locator('#based-theme-select .kanban-select-trigger').click();
    const themeOptions = page.locator('#based-theme-options');
    await themeOptions.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const { a, d, f } = new DOMMatrix(getComputedStyle(document.getElementById('based-theme-options')).transform);
      return Math.abs(a - 1) < 0.0001 && Math.abs(d - 1) < 0.0001 && Math.abs(f) < 0.01;
    });
    const menu = await page.evaluate(() => {
      const menu = document.getElementById('based-theme-options');
      const option = menu.querySelector('.kanban-select-option');
      const selected = menu.querySelector('[aria-selected="true"]');
      return {
        surface: menu.classList.contains('lg-glass'),
        background: getComputedStyle(menu).backgroundColor,
        optionHeight: getComputedStyle(option).height,
        optionBackground: getComputedStyle(option).backgroundColor,
        selectedBackground: getComputedStyle(selected).backgroundColor,
      };
    });
    assert.equal(menu.surface, true);
    assert.match(menu.background, /0\.52\)$/);
    assert.equal(menu.optionHeight, '32px');
    assert.equal(menu.optionBackground, 'rgba(0, 0, 0, 0)');
    assert.equal(menu.selectedBackground, 'rgba(0, 0, 0, 0)');
    await page.keyboard.press('Escape');

    await page.locator('#advanced-nav').click();
    await page.locator('#advanced-app-tab').click();
    const actions = await page.evaluate(() => ({
      exportGlass: document.getElementById('create-blob-backup-button').classList.contains('lg-button'),
      exportHeight: getComputedStyle(document.getElementById('create-blob-backup-button')).height,
      uninstallGlass: document.getElementById('uninstall-button').classList.contains('lg-button'),
      uninstallDestructive: document.getElementById('uninstall-button').hasAttribute('data-destructive'),
    }));
    assert.deepEqual(actions, { exportGlass: true, exportHeight: '40px', uninstallGlass: true, uninstallDestructive: true });

    await page.locator('#help-button').click();
    const helpCredits = await page.evaluate(() => [...document.querySelectorAll('.help-credit')].map(credit => ({
      glass: credit.classList.contains('lg-button'),
      background: getComputedStyle(credit).backgroundColor,
      shadow: getComputedStyle(credit).boxShadow,
    })));
    assert.ok(helpCredits.length >= 2);
    assert.ok(helpCredits.every(credit => credit.glass && credit.background === 'rgba(0, 0, 0, 0)' && credit.shadow === 'none'));
    await page.locator('#help-keybinds.lg-button').click();
    await page.locator('#keybinds-dialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#help-button').getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('Escape');
    await page.locator('#keybinds-dialog').waitFor({ state: 'hidden' });

    const sidebarColors = await page.evaluate(() => ({
      save: getComputedStyle(document.getElementById('save-button')).color,
      restart: getComputedStyle(document.getElementById('restart-button')).color,
    }));
    assert.equal(sidebarColors.save, 'rgb(222, 80, 222)');
    assert.equal(sidebarColors.restart, 'rgb(242, 80, 64)');

    await page.locator('#codex-nav').click();
    await page.locator('#codex-tab-1').click();
    await page.locator('.codex-space').first().waitFor();
    const row = await page.evaluate(() => {
      const element = document.querySelector('.codex-space');
      const style = getComputedStyle(element);
      const grid = getComputedStyle(document.querySelector('.codex-space-bottom')).gridTemplateColumns;
      return { glass: element.classList.contains('lg-glass'), background: style.backgroundColor, shadow: style.boxShadow, grid };
    });
    assert.equal(row.glass, true);
    assert.equal(row.background, 'rgba(0, 0, 0, 0)');
    assert.equal(row.shadow, 'none');
    assert.match(row.grid, /62px/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
