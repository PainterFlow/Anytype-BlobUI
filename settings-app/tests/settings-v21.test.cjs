const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadSettings } = require('./frontend-fixture.cjs');
const source = path.resolve(__dirname, '../ui');

// This suite creates its own browser and a mocked bridge. It never attaches to
// a running Settings instance and cannot change a native API connection.
test('standard settings uses Docs disclosures, section icons and full-width tabs without search', async () => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.mockCalls = [];
      localStorage.setItem("blobui.experimentRollouts.v1", JSON.stringify({ version: 1, experiments: { background: 1100, fullscreen: 1100, liquidGlass: 1100 } }));
      window.__TAURI__ = { core: { invoke: async (command, args) => {
        window.mockCalls.push(command);
        if (command === 'get_app_state') return { ready: true, onboardingComplete: true, theme: 'dark', settings: { settingsV21Enabled: false, developerMode: true }, hasSavedApiKey: true, apiIp: '127.0.0.1', apiPort: 31009 };
        if (command === 'get_updater_state') return { installDirectory: 'C:/fixture', automaticChecksEnabled: false };
        if (command === 'get_calendar_api_availability') return 'available';
        if (command === 'save_settings') {
          if (window.failSave) throw Error('fixture save failed');
          window.saved = args.settings;
          return {};
        }
        if (command === 'configure_connection' || command === 'reveal_api_key') throw Error('This layout test must never change or reveal a native credential.');
        return {};
      } } };
    });
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    assert.equal(await page.locator('#settings-v21-enabled').count(), 0);
    assert.equal(await page.locator('#advanced-experiments-tab').count(), 1);
    assert.equal(await page.locator('.preference-tabs').isVisible(), true);
    assert.equal(await page.locator('#save-button').isVisible(), false);
    assert.equal(await page.locator('#preferences-page input[type="search"], #advanced-page input[type="search"], #accessibility-page input[type="search"], .v21-search').count(), 0);
    assert.equal(await page.locator('#advanced-section-links .v21-section-link').nth(1).innerText(), 'App Settings');
    assert.equal(await page.locator('.v21-section-link svg').count(), 11);
    assert.deepEqual(await page.locator('.sidebar-nav [data-settings-page]').evaluateAll(nodes => nodes.map(node => node.dataset.settingsPage)),
      ['preferences', 'accessibility', 'calendar-events', 'kanban-views', 'advanced', 'codex', 'blob-pages', 'web-embeds']);
    assert.equal(await page.locator('.v21-section-links .documentation-chevron').count(), 0);
    await page.locator('#preferences-nav').click();
    assert.equal(await page.locator('#preferences-nav').getAttribute('aria-expanded'), 'true');
    await page.locator('#preferences-nav').click();
    await page.locator('#preferences-section-links').waitFor({ state: 'hidden' });
    await page.locator('#preferences-nav').click();
    const disclosureStyle = await page.locator('#preferences-section-links').evaluate(node => ({
      duration: getComputedStyle(node).transitionDuration,
      easing: getComputedStyle(node).transitionTimingFunction,
    }));
    assert.ok(disclosureStyle.duration.split(',').every(value => value.trim() === '0.2s'));
    assert.match(disclosureStyle.easing, /cubic-bezier/);
    const widths = await page.locator('.preference-tabs [role="tab"]').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    assert.ok(Math.max(...widths) - Math.min(...widths) < 1, 'Preferences tabs divide the width equally');
    await page.locator('#preference-tab-0').focus(); await page.keyboard.press('End');
    assert.equal(await page.locator('#preference-tab-2').getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Home');
    assert.equal(await page.locator('#preference-tab-0').getAttribute('aria-selected'), 'true');
    await page.locator('#preference-tab-1').click(); await page.locator('#font-family').fill('Arial');
    assert.deepEqual(await page.locator('#preferences-section-links .v21-section-link .documentation-item-label').allTextContents(), ['Colors', 'Font', 'Space Banner']);
    assert.equal(await page.locator('#preferences-section-links .settings-emoji-icon').textContent(), '🎨');
    await page.locator('#calendar-events-nav').click();
    assert.equal(await page.locator('#page-title').innerText(), 'Calendar Events');
    assert.equal(await page.locator('#calendar-events-tab-0').getAttribute('aria-selected'), 'true');
    await page.locator('#calendar-events-section-links').getByRole('button', { name: 'Color by property', exact: true }).click();
    assert.equal(await page.locator('#calendar-events-tab-1').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#calendar-colors-help').isHidden(), true);
    assert.equal(await page.locator('#calendar-events-section-links').getByRole('button', { name: 'Showcase', exact: true }).count(), 0);
    await page.locator('#kanban-views-nav').click();
    assert.equal(await page.locator('#page-title').innerText(), 'Kanban Views');
    await page.locator('#kanban-views-section-links').getByRole('button', { name: 'Kanban Calculations', exact: true }).click();
    assert.equal(await page.locator('#kanban-views-tab-1').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#kanban-views-section-links').getByRole('button', { name: 'Showcase', exact: true }).count(), 0);
    await page.locator('#accessibility-nav').click();
    assert.equal(await page.locator('#accessibility-nav').getAttribute('aria-expanded'), null);
    assert.equal(await page.locator('#accessibility-section-links').count(), 0);
    assert.equal(await page.locator('#accessibility-page > section').nth(1).evaluate(node => getComputedStyle(node).borderTopWidth), '0px');
    await page.locator('#advanced-nav').click(); await page.locator('#advanced-app-tab').click();
    const advancedWidths = await page.locator('#advanced-page [role="tab"]').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    assert.ok(Math.max(...advancedWidths) - Math.min(...advancedWidths) < 1, 'Advanced tabs divide the width equally');
    assert.equal(await page.locator('#advanced-app-panel > section').nth(1).evaluate(node => getComputedStyle(node).borderTopWidth), '0px');
    assert.equal(await page.locator('.app-general-settings .settings-list').count(), 0);
    assert.equal(await page.locator('#advanced-app-panel #start-on-login').isVisible(), true);
    assert.equal(await page.locator('#startup-mode, #experiment-run-background').count(), 0);
    assert.equal(await page.locator('.app-backup-box #import-blob-backup-button').count(), 1);
    assert.equal(await page.locator('.app-backup-box #create-blob-backup-button').count(), 1);
    const releaseChannel = page.locator('#release-channel');
    await releaseChannel.waitFor({ state: 'visible' });
    await releaseChannel.click();
    const devOption = page.getByRole('option', { name: 'Dev Builds', exact: true });
    await devOption.waitFor({ state: 'visible' });
    const devOptionLayout = await devOption.evaluate(option => {
      const rect = option.getBoundingClientRect();
      const menu = option.closest('[role="listbox"]');
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { visibleInViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
        reachable: Boolean(hit && option.contains(hit)) };
    });
    assert.equal(devOptionLayout.visibleInViewport, true);
    assert.equal(devOptionLayout.reachable, true, 'Release Channel options must remain clickable outside the Updates group.');
    await devOption.click();
    assert.equal(await releaseChannel.locator('.kanban-trigger-value').innerText(), 'Dev Builds');
    await releaseChannel.click();
    await page.getByRole('option', { name: 'Release', exact: true }).click();
    assert.equal(await releaseChannel.locator('.kanban-trigger-value').innerText(), 'Release');
    await page.locator('#advanced-api-tab').click();
    await page.locator('#advanced-section-links').getByRole('button', { name: 'Experiments', exact: true }).click();
    assert.equal(await page.locator('#advanced-experiments-tab').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#advanced-experiments-panel').isVisible(), true);
    await page.locator('#advanced-api-tab').click();
    await page.locator('#advanced-api-key').fill('fixture-pending-key');
    await page.locator('#advanced-api-tab').focus();
    await page.keyboard.press('End');
    assert.equal(await page.locator('#advanced-experiments-tab').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#advanced-experiments-panel').isVisible(), true);
    assert.equal(await page.locator('#advanced-experiments-panel #startup-mode, #advanced-experiments-panel #start-on-login, #experiment-run-background').count(), 0);
    assert.equal(await page.locator('#advanced-experiments-panel #background-experiment').isVisible(), true);
    assert.equal(await page.locator('#background-experiment .kanban-trigger-value').innerText(), 'Rollout');
    await page.getByRole('button', { name: 'Run in background help', exact: true }).hover();
    const rolloutTooltip = page.locator('.help-tooltip-popover[data-open="true"]');
    await assert.doesNotReject(() => rolloutTooltip.waitFor({ state: 'visible' }));
    assert.ok((await rolloutTooltip.innerText()).includes('Current Rollout: Variant 1: 1500-5000 (Windows, MacOS), 8100-10000 (Windows, MacOS); Variant 2: 6000-8000 (Windows, MacOS), 500-1000 (Windows, MacOS) - Your rollout: 1100'));
    assert.equal(await page.getByRole('radiogroup').count(), 0);
    await page.setViewportSize({ width: 800, height: 650 });
    await page.locator('#background-experiment').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.getByRole('option', { name: 'Disabled', exact: true }).isVisible(), true);
    await page.waitForFunction(() => {
      const trigger = document.getElementById('background-experiment');
      return document.getElementById(trigger?.getAttribute('aria-controls'))?.dataset.state === 'open';
    });
    await page.setViewportSize({ width: 801, height: 651 });
    assert.equal(await page.getByRole('option', { name: 'Disabled', exact: true }).isVisible(), true, 'Resize repositions the open selector instead of clipping it');
    const resized = await page.getByRole('listbox').evaluate(menu => ({ rect: menu.getBoundingClientRect(), width: innerWidth, height: innerHeight }));
    assert.ok(resized.rect.left >= 0 && resized.rect.right <= resized.width && resized.rect.bottom <= resized.height);
    await page.setViewportSize({ width: 800, height: 650 });
    for (const label of ['Disabled', 'Rollout', 'Background Button', 'Autostart in Background']) {
      const option = page.getByRole('option', { name: label, exact: true });
      assert.equal(await option.isVisible(), true);
      const geometry = await option.evaluate(button => {
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return { descriptions: button.querySelectorAll('.kanban-select-option-description').length,
          height: rect.height, overflow: button.scrollWidth > button.clientWidth, reachable: Boolean(hit && button.contains(hit)) };
      });
      assert.equal(geometry.descriptions, 0, 'Selector options no longer render gray descriptions');
      assert.ok(Math.abs(geometry.height - 40) < 0.1);
      assert.equal(geometry.overflow, false);
      assert.equal(geometry.reachable, true, 'Each dropdown option must remain visible outside the settings group.');
    }
    assert.equal(await page.locator('#advanced-experiments-panel').evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await page.screenshot({ path: path.resolve(__dirname, '../../.test-run/advanced-experiments-options-dark.png') });
    await page.keyboard.press('Escape');
    await page.locator('#advanced-experiments-tab').focus();
    await page.waitForFunction(() => {
      const strip = document.getElementById('advanced-tabs');
      const current = new DOMMatrixReadOnly(getComputedStyle(strip, '::after').transform).m41;
      return Math.abs(current - document.getElementById('advanced-experiments-tab').offsetLeft) < 1;
    });
    await page.screenshot({ path: path.resolve(__dirname, '../../.test-run/advanced-experiments-dark.png') });
    await page.keyboard.press('Home');
    assert.equal(await page.locator('#advanced-api-tab').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#advanced-api-key').inputValue(), 'fixture-pending-key');
    await page.locator('#preferences-nav').click();
    await page.locator('#preference-tab-1').click();
    assert.equal(await page.locator('#font-family').inputValue(), 'Arial');
    assert.equal(await page.locator('#advanced-api-key').inputValue(), 'fixture-pending-key');
    assert.equal(await page.locator('.preference-tabs').isVisible(), true);
    await page.locator('#preference-tab-0').click();
    await page.waitForFunction(() => {
      const panel = document.getElementById('preferences-section-links');
      return panel.getBoundingClientRect().height >= panel.firstElementChild.scrollHeight;
    });
    for (const theme of ['dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.screenshot({ path: path.resolve(__dirname, `../../.test-run/settings-v21-revised-${theme}.png`) });
    }
    await page.setViewportSize({ width: 800, height: 650 }); await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('#preferences-nav').click(); await page.locator('#preferences-nav').click();
    assert.equal(await page.locator('#preferences-nav').getAttribute('aria-expanded'), 'true');
    await page.screenshot({ path: path.resolve(__dirname, '../../.test-run/settings-v21-revised-narrow.png') });
    assert.equal(await page.evaluate(() => window.mockCalls.includes('configure_connection')), false);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

