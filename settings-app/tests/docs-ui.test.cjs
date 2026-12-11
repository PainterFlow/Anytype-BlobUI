const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadSettings } = require('./frontend-fixture.cjs');

const workspace = path.resolve(__dirname, '../..');

function loadChromium() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return require(candidate).chromium;
    } catch {}
  }
  return null;
}

const chromium = loadChromium();
const chromeCandidates = [
  process.env.CHROME_PATH,
  path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
  path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Google/Chrome/Application/chrome.exe'),
].filter(Boolean);
const chromePath = chromeCandidates.find(candidate => fs.existsSync(candidate));

test('React release notes render sanitized Markdown and stop video media when the dialog closes', {
  skip: (!chromium || !chromePath) && 'Playwright and Google Chrome are required; set PLAYWRIGHT_MODULE and CHROME_PATH when they are not on the default paths',
  timeout: 60000,
}, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.stack || error.message));
    const media = fs.readFileSync(path.join(workspace, 'settings-app/ui/cdn/anyblob-instillation.mp4')).toString('base64');
    await page.addInitScript((video) => {
      window.__videoFixture = video;
      window.__TAURI__ = { core: { invoke: async (command) => {
        if (command === 'get_app_state') return { ready: true, onboardingComplete: true, theme: 'dark', settings: { settingsV21Enabled: false }, hasSavedApiKey: false, apiIp: '127.0.0.1', apiPort: 31009 };
        if (command === 'get_updater_state') return { installDirectory: 'C:/fixture', currentVersion: 'Dev+fixture', automaticChecksEnabled: false, automaticUpdatesEnabled: false };
        if (command === 'get_release_notes') return null;
        if (command === 'get_latest_release_notes') return { version: 'Dev+fixture', markdown: '@demo\n\n<script>window.releaseXss = true</script>', imageManifest: 'images: []\nvideos:\n  - id: demo\n    src: assets/changelogs/demo.mp4\n    alt: Demo video\n' };
        if (command === 'get_release_note_video' || command === 'get_release_note_history_video') return `data:video/mp4;base64,${window.__videoFixture}`;
        if (command === 'get_calendar_api_availability') return 'available';
        return {};
      } } };
    }, media);
    await loadSettings(page);
    await page.waitForTimeout(1000);
    const startup = await page.evaluate(() => ({ ready: window.appReady, bridge: typeof window.__TAURI__?.core?.invoke,
      status: document.getElementById('status-message')?.textContent, html: document.getElementById('settings-react-root')?.innerText.slice(0, 300) }));
    if (!startup.ready) throw new Error(JSON.stringify({ startup, pageErrors }));
    await page.locator('#help-button').click();
    await page.locator('#help-whats-new').click();
    await page.locator('#release-notes-backdrop').waitFor({ state: 'visible' });
    const player = page.locator('#release-notes-content .markdown-video');
    await page.waitForTimeout(1200);
    const mediaState = await page.evaluate(() => ({ html: document.getElementById('release-notes-content')?.innerHTML, calls: window.__TAURI__?.core?.calls }));
    if (!(await player.count())) throw new Error(JSON.stringify({ mediaState, pageErrors }));
    await page.waitForFunction(() => document.querySelector('#release-notes-content video')?.readyState >= 1);
    await page.waitForFunction(() => document.querySelector('#release-notes-content video')?.currentTime > 0.1);
    assert.equal(await page.evaluate(() => window.releaseXss), undefined, 'Unsafe Markdown scripts must not run.');
    const revocations = await page.evaluate(() => {
      window.revokedMedia = [];
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.revokeObjectURL = value => { window.revokedMedia.push(value); revoke(value); };
      return true;
    });
    assert.equal(revocations, true);
    await page.keyboard.press('Escape');
    await page.locator('#release-notes-backdrop').waitFor({ state: 'hidden' });
    assert.equal(await player.locator('video').count(), 0, 'Closing release notes removes the video.');
    assert.equal(await page.evaluate(() => window.revokedMedia.length), 1, 'Closing release notes revokes the video URL.');
    assert.deepEqual(await page.evaluate(() => window.__TAURI__.core ? [] : ['bridge missing']), []);
  } finally {
    await browser.close();
  }
});

test('Changelogs reuse the centered onboarding navigation in both UI modes', {
  skip: (!chromium || !chromePath) && 'Playwright and Chrome are required',
  timeout: 60000,
}, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  try {
    for (const glass of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 1000, height: 760 }, colorScheme: 'dark', reducedMotion: 'reduce' });
      await page.addInitScript(glass => {
        const notes = version => ({
          version,
          markdown: '# BlobUI ' + version + '\n\n## What’s new\n\n- Updates to Settings and Anyblob.',
          imageManifest: 'images: []',
        });
        window.__TAURI__ = { core: { invoke: async (command, args) => {
          if (command === 'get_app_state') return {
            ready: true, onboardingComplete: true, theme: 'dark',
            settings: { liquidGlassExperiment: glass ? 'enable-liquid-glass-ui' : 'off' },
          };
          if (command === 'get_updater_state') return { currentVersion: 'v1.7.0', automaticChecksEnabled: false };
          if (command === 'get_latest_release_notes') return notes('v1.7.0');
          if (command === 'get_release_notes') return null;
          if (command === 'get_adjacent_release_notes') {
            if (args.version === 'v1.7.0') return notes('v1.6.1');
            if (args.version === 'v1.6.1') return notes('v1.6.0');
            return null;
          }
          return {};
        } } };
      }, glass);
      await loadSettings(page);
      await page.waitForFunction(() => window.appReady);
      if (glass) {
        await page.getByRole('button', { name: 'Help and information' }).click();
        await page.getByText('What’s New?', { exact: true }).click();
      } else {
        await page.locator('#help-button').click();
        await page.locator('#help-whats-new').click();
      }
      const earlier = page.getByRole('button', { name: 'Earlier release notes' });
      const newer = page.getByRole('button', { name: 'Newer release notes' });
      assert.ok(await newer.isVisible(), 'Both arrow buttons stay in place at the latest version.');
      assert.ok(await newer.isDisabled(), 'The forward button is disabled at the latest version.');
      await earlier.click();
      await page.waitForFunction(() => document.getElementById('release-notes-version').textContent.includes('v1.6.1'));
      await newer.waitFor({ state: 'visible' });
      assert.ok(await newer.isEnabled());
      for (const [arrow, onboardingId] of [[earlier, 'onboarding-back'], [newer, 'onboarding-forward']]) {
        const { actual, expected, icon } = await arrow.evaluate((button, onboardingId) => {
          const metrics = element => {
            const style = getComputedStyle(element);
            return {
              width: style.width, height: style.height, radius: style.borderTopLeftRadius,
              classes: element.className, path: element.querySelector('path').getAttribute('d'),
            };
          };
          const icon = button.querySelector('svg').getBoundingClientRect();
          return { actual: metrics(button), expected: metrics(document.getElementById(onboardingId)), icon: [icon.width, icon.height] };
        }, onboardingId);
        assert.deepEqual(actual, expected);
        assert.deepEqual([actual.width, actual.height], ['32px', '32px']);
        assert.deepEqual(icon, [20, 20]);
      }
      const left = await earlier.boundingBox();
      const right = await newer.boundingBox();
      const footer = await page.locator('.release-notes-navigation').boundingBox();
      assert.equal(right.x - left.x - left.width, 12, 'Buttons use the onboarding gap.');
      assert.ok(Math.abs((left.x + right.x + right.width) / 2 - (footer.x + footer.width / 2)) < 1, 'The pair is centered.');
      if (glass && process.env.GLISSE_ARROWS_SCREENSHOT) {
        await page.mouse.move(3, 3);
        await page.locator('#release-notes-dialog').screenshot({ path: process.env.GLISSE_ARROWS_SCREENSHOT });
      }
      await newer.click();
      await page.waitForFunction(() => document.getElementById('release-notes-version').textContent.includes('v1.7.0'));
      assert.ok(await newer.isDisabled(), 'Returning to latest disables the forward button again.');
      await page.close();
    }
  } finally { await browser.close(); }
});

test('Dev Guide opens in a popup offline in dark mode', {
  skip: (!chromium || !chromePath) && 'Playwright and Google Chrome are required; set PLAYWRIGHT_MODULE and CHROME_PATH when they are not on the default paths',
  timeout: 60000,
}, async () => {
  const testRoot = path.join(workspace, '.test-run', 'dev-guide-ui-integration');
  const screenshot = path.join(testRoot, 'dev-guide-preview.png');
  fs.mkdirSync(testRoot, { recursive: true });
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 760 }, colorScheme: 'dark' });
    const errors = [];
    const externalRequests = [];
    const oldDocumentationRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (!request.url().startsWith('http://blobui.test/') && !request.url().startsWith('blob:')) externalRequests.push(request.url());
    });
    await page.addInitScript(() => {
      window.__TAURI__ = { core: { invoke: async command => {
        if (command === 'get_app_state') return { ready: true, onboardingComplete: true, theme: 'dark', settings: { settingsV21Enabled: false }, hasSavedApiKey: false, apiIp: '127.0.0.1', apiPort: 31009 };
        if (command === 'get_updater_state') return { installDirectory: 'C:/fixture', currentVersion: 'Dev+fixture', automaticChecksEnabled: false, automaticUpdatesEnabled: false };
        if (command === 'get_release_notes' || command === 'get_latest_release_notes') return null;
        if (command === 'get_calendar_api_availability') return 'available';
        return {};
      } } };
    });
    await loadSettings(page);
    const guideMarkdown = await fs.promises.readFile(path.join(workspace, 'settings-app/markdowns/dev-guide.md'), 'utf8');
    await page.route('http://blobui.test/dev-guide.md', route => route.fulfill({
      contentType: 'text/markdown; charset=utf-8',
      body: guideMarkdown,
    }));
    await page.route('http://blobui.test/docs/**', route => {
      oldDocumentationRequests.push(route.request().url());
      return route.abort();
    });
    await page.waitForTimeout(1000);
    const startup = await page.evaluate(() => ({ ready: window.appReady, bridge: typeof window.__TAURI__?.core?.invoke,
      status: document.getElementById('status-message')?.textContent, html: document.getElementById('settings-react-root')?.innerText.slice(0, 300) }));
    if (!startup.ready) throw new Error(JSON.stringify({ startup, pageErrors: errors }));

    await page.locator('#help-button').click();
    await page.locator('#help-dev-guide').click();
    await page.locator('#documentation-backdrop').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('#documentation-article')?.textContent.includes('Required tools'));
    assert.equal(await page.locator('#documentation-title').evaluate(element => element.tagName), 'H1');
    assert.equal(await page.locator('#documentation-title').textContent(), 'Developer Guide');
    assert.equal(await page.locator('#documentation-dialog').getAttribute('role'), 'dialog');
    assert.equal(await page.locator('#documentation').count(), 0, 'The Dev Guide opens in a dialog instead of a full-page view.');
    assert.equal(await page.evaluate(() => document.getElementById('settings-shell').inert), true, 'The settings stay inert while the guide dialog is open.');
    const guideText = await page.locator('#documentation-article').textContent();
    for (const section of ['Required tools', 'Build BlobUI', 'GitHub Guidelines']) {
      assert.ok(guideText.includes(section), `The Dev Guide includes ${section}.`);
    }
    assert.equal(guideText.includes('Custom Themes'), false, 'Custom theme authoring stays in the Preferences guide.');
    assert.equal(await page.locator('#documentation-content').evaluate(node => node.scrollWidth <= node.clientWidth), true);
    const scrollbarGap = await page.evaluate(() => {
      const dialog = document.getElementById('documentation-dialog');
      const content = document.getElementById('documentation-content');
      const border = parseFloat(getComputedStyle(dialog).borderRightWidth) || 0;
      return dialog.getBoundingClientRect().right - border - content.getBoundingClientRect().right;
    });
    assert.ok(Math.abs(scrollbarGap) <= 1, `The Dev Guide scroll area reaches the dialog's right inner edge, got a ${scrollbarGap}px gap.`);
    await page.setViewportSize({ width: 800, height: 650 });
    const dialogBounds = await page.locator('#documentation-dialog').boundingBox();
    assert.ok(dialogBounds.width <= 800 && dialogBounds.height <= 650, 'The Dev Guide dialog fits the smallest supported Settings window.');
    assert.equal(await page.locator('#documentation-content').evaluate(node => node.scrollWidth <= node.clientWidth), true);
    const narrowScrollbarGap = await page.evaluate(() => {
      const dialog = document.getElementById('documentation-dialog');
      const content = document.getElementById('documentation-content');
      const border = parseFloat(getComputedStyle(dialog).borderRightWidth) || 0;
      return dialog.getBoundingClientRect().right - border - content.getBoundingClientRect().right;
    });
    assert.ok(Math.abs(narrowScrollbarGap) <= 1, `The Dev Guide scroll area keeps the right edge at narrow heights, got a ${narrowScrollbarGap}px gap.`);
    await page.setViewportSize({ width: 960, height: 760 });
    await page.locator('#documentation-content').evaluate(node => node.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForTimeout(500);
    await page.screenshot({ path: screenshot });

    await page.keyboard.press('Escape');
    await page.locator('#documentation-backdrop').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.getElementById('settings-shell').inert), false, 'Closing the guide restores the settings.');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'help-button', 'Closing the guide returns focus to Help.');

    await page.locator('#help-button').click();
    await page.locator('#help-dev-guide').click();
    await page.locator('#documentation-backdrop').waitFor({ state: 'visible' });
    await page.locator('#documentation-close').click();
    await page.locator('#documentation-backdrop').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'help-button', 'The close button also returns focus to Help.');

    await page.goto('http://blobui.test/?window=component-catalog');
    await page.getByRole('main', { name: 'Component catalog' }).waitFor();
    await page.getByRole('button', { name: 'About color rules' }).focus();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(testRoot, 'component-catalog-help-dark.png') });
    assert.deepEqual(oldDocumentationRequests, [], 'The app no longer requests the old documentation articles.');
    assert.deepEqual(externalRequests, [], 'The Dev Guide should not request external resources.');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
