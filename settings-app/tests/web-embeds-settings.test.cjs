const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

test('Web Embeds saves independent options and keeps the configured website preference without a key', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true, ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const providers = ['github-issues', 'github-commits', 'github-pull-requests', 'github-repositories',
        'youtube-videos', 'bluesky-posts', 'x-posts', 'custom-websites'].map(id => ({ id, enabled: true, options: {} }));
      window.__TAURI__ = { core: { invoke: async (name, args) => {
        if (name === 'get_app_state') return { ready: true, onboardingComplete: true, theme: 'dark',
          settings: { fontFamily: 'Georgia' }, hasSavedApiKey: false };
        if (name === 'get_updater_state') return { automaticChecksEnabled: false };
        if (name === 'web_embeds_status') return { providers: window.savedProviders || providers, apiAvailable: window.apiAvailable === true };
        if (name === 'configure_connection') {
          window.apiAvailable = true;
          return {};
        }
        if (name === 'configure_web_embeds') {
          window.savedProviders = args.settings.providers;
          return args.settings;
        }
        if (name === 'refresh_web_embeds') window.refreshed = true;
        return {};
      } } };
    });
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    await page.locator('#web-embeds-nav').click();
    const settings = page.locator('#web-embeds-page');
    assert.equal(await settings.getByRole('switch').count(), 8);
    assert.equal(await settings.getByRole('button', { name: / settings$/ }).count(), 6);
    assert.ok(await settings.locator('#web-embeds-custom-websites-enabled').isDisabled());
    await settings.getByRole('button', { name: 'Providers help' }).hover();
    await page.locator('[role="tooltip"][data-open="true"]').filter({ hasText: 'standard bookmark' }).waitFor();
    await page.getByRole('button', { name: 'Custom website embed guide' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('pre').filter({ hasText: 'data-blobui-embed' }).waitFor();
    assert.equal(await dialog.locator('script').count(), 0);
    await page.keyboard.press('Escape');
    await settings.locator('#web-embeds-github-pull-requests-settings').click();
    await dialog.getByText('Display Hover pop-up').click();
    await page.keyboard.press('Escape');
    await settings.locator('#web-embeds-youtube-videos-settings').click();
    await dialog.getByText('Simplified').click();
    await page.keyboard.press('Escape');
    await settings.locator('#web-embeds-bluesky-posts-settings').click();
    const increase = dialog.getByRole('button', { name: 'Increase Attachments' });
    const decrease = dialog.getByRole('button', { name: 'Decrease Attachments' });
    await decrease.click();
    assert.ok(await decrease.isDisabled());
    for (let i = 0; i < 3; i++) await increase.click();
    assert.ok(await increase.isDisabled());
    const filter = dialog.getByRole('button', { name: 'NSFW Filter' });
    assert.equal(await filter.innerText(), "Don't Render");
    await filter.click();
    await page.getByRole('option', { name: 'Blur Attachments & Censor Words' }).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'web-embeds-bluesky-posts-settings');
    await settings.locator('#web-embeds-x-posts-enabled').uncheck();
    await page.locator('#save-button').click();
    await page.waitForFunction(() => window.refreshed);
    const saved = await page.evaluate(() => Object.fromEntries(window.savedProviders.map(row => [row.id, row])));
    assert.deepEqual(saved['bluesky-posts'].options, { attachmentLimit: 3, nsfwFilter: 'blur' });
    assert.equal(saved['x-posts'].enabled, false);
    assert.equal(saved['youtube-videos'].options.showCounts, true);
    assert.equal(saved['github-pull-requests'].options.hoverPopup, false);
    assert.equal(saved['custom-websites'].enabled, true);
    await page.locator('#advanced-nav').click();
    await page.locator('#advanced-api-key').fill('fixture-key');
    await page.locator('#advanced-api-port').fill('31010');
    await page.locator('#save-button').click();
    await page.locator('#web-embeds-nav').click();
    await page.waitForFunction(() => !document.getElementById('web-embeds-custom-websites-enabled').disabled);
    assert.ok(await settings.locator('#web-embeds-custom-websites-enabled').isChecked());
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
