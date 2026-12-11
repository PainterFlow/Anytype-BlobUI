const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('Blob-Pages installation guide renders Markdown inside the Liquid Glass modal', {
  skip: !require('node:fs').existsSync(chromePath) && 'Google Chrome is required for the isolated Liquid Glass check.',
  timeout: 30000,
}, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.__TAURI__ = { core: { invoke: async (name, args) => {
        if (name === 'get_app_state') return {
          ready: true,
          onboardingComplete: true,
          theme: 'dark',
          previewTheme: 'dark',
          themeCss: '',
          hasSavedApiKey: true,
          themeDirectory: 'Settings/themes/built-in-themes',
          customThemes: [],
          settings: {
            fontFamily: 'Inter',
            codeFontFamily: 'Consolas',
            accentColor: '#DE50DE',
            accentMode: 'custom',
            basedTheme: 'dark',
            themeColor: '#191918',
            liquidGlassExperiment: 'enable-liquid-glass-ui',
            codexIntegration: { spaces: {} },
          },
        };
        if (name === 'get_updater_state') return { automaticChecksEnabled: false };
        if (name === 'get_anytype_theme') return 'dark';
        if (name === 'get_anytype_version') return 'Fixture';
        if (name === 'get_calendar_api_availability') return 'available';
        if (name === 'blob_pages_status') return {
          enabled: true,
          bookmarks: { enabled: true, direction: 'anytypeToBrowser', spaceId: 'space-1' },
        };
        if (name === 'blob_pages_integration_status') return {
          installed: true,
          enabled: true,
          version: '1.1.4',
          latestVersion: '1.1.4',
          connection: 'connected',
          everConnected: true,
          errors: [],
        };
        if (name === 'discover_blob_pages_bookmark_spaces') return {
          spaces: [{ id: 'space-1', name: 'Personal', hasBookmarks: true }],
          writeAccess: true,
          settings: { spaceId: 'space-1' },
        };
        if (name === 'save_settings') { window.saved = args.settings; return {}; }
        return null;
      } } };
    });

    await loadSettings(page);
    await page.waitForFunction(() => window.appReady && document.documentElement.dataset.liquidGlass === 'enabled');
    await page.locator('#blob-pages-nav').click();
    await page.getByRole('button', { name: 'General help' }).click();
    await page.waitForSelector('#blob-pages-guide-dialog[open]');
    await page.waitForFunction(() => document.querySelector('#blob-pages-guide-dialog .lg-modal-body .markdown-content')?.textContent.includes('How to install Blob Pages'));

    const guide = await page.evaluate(() => {
      const dialog = document.getElementById('blob-pages-guide-dialog');
      const body = dialog.querySelector('.lg-modal-body');
      const legacyHeader = dialog.querySelector('.calendar-modal-header');
      const close = dialog.querySelector('.lg-modal-bar .lg-sheet-close');
      return {
        title: dialog.querySelector('.lg-modal-bar .lg-sheet-title')?.textContent || '',
        releaseDialog: dialog.classList.contains('release-notes-dialog'),
        legacyHeaderDisplay: legacyHeader ? getComputedStyle(legacyHeader).display : 'missing',
        bodyPaddingTop: body ? getComputedStyle(body).paddingTop : '',
        markdown: body?.textContent || '',
        link: body?.querySelector('a[href="https://github.com/PainterFlow/Anytype-BlobUI/releases"]')?.textContent || '',
        closeVisible: close?.getClientRects().length > 0,
      };
    });
    assert.equal(guide.title, 'Blob-Pages installation', 'The Glisse modal keeps the installation guide title.');
    assert.equal(guide.releaseDialog, true, 'The guide uses the wide Markdown dialog layout.');
    assert.equal(guide.legacyHeaderDisplay, 'none', 'The legacy dialog header stays hidden under the native Glisse title bar.');
    assert.equal(guide.bodyPaddingTop, '68px', 'The Markdown body starts below the native Glisse title bar.');
    assert.ok(guide.markdown.includes('Blob Pages is not available on the chrome extension store'), 'The Markdown guide body rendered.');
    assert.equal(guide.link, 'Download the newest version of Blob Pages from our GitHub');
    assert.equal(guide.markdown.includes('Show Chromium extension folder'), false, 'The former custom Chromium action is removed.');
    assert.equal(guide.markdown.includes('Temporary Firefox add-ons are removed when Firefox restarts.'), false, 'The former custom Firefox copy is removed.');
    assert.equal(guide.closeVisible, true, 'The native Glisse close control remains visible.');

    await page.locator('#blob-pages-guide-dialog .lg-modal-bar .lg-sheet-close').click();
    await page.waitForFunction(() => !document.getElementById('blob-pages-guide-dialog').open);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
