const test = require('node:test');
const assert = require('node:assert/strict');

test('real settings tabs keep their width and open panels at the top across height changes', async () => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const { loadSettings } = require('./frontend-fixture.cjs');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await page.addInitScript(() => {
      // A new browser with a mocked bridge cannot read or alter a native credential.
      window.__TAURI__ = { core: { invoke: async command => {
        if (command === 'get_app_state') return { ready: true, onboardingComplete: true, theme: 'dark', hasSavedApiKey: true, settings: { settingsV21Enabled: true, developerMode: true } };
        if (command === 'get_updater_state') return { automaticChecksEnabled: false, installDirectory: 'fixture' };
        if (command === 'get_calendar_api_availability') return 'available';
        if (command === 'configure_connection' || command === 'reveal_api_key') throw Error('Credential operations are forbidden in layout tests');
        return {};
      } } };
    });
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    await page.locator('#advanced-nav').click();
    const movement = await page.locator('#advanced-app-tab').evaluate(async tab => {
      const strip = tab.parentElement;
      const position = () => new DOMMatrixReadOnly(getComputedStyle(strip, '::after').transform).m41;
      const start = position();
      tab.click();
      return {
        start,
        target: tab.offsetLeft,
        transition: getComputedStyle(strip, "::after").transition,
      };
    });
    assert.ok(movement.target > movement.start, 'Selecting a later tab moves the indicator');
    assert.match(movement.transition, /transform 0\.2s/);
    await page.waitForFunction(target => {
      const strip = document.getElementById('advanced-tabs');
      const current = new DOMMatrixReadOnly(getComputedStyle(strip, '::after').transform).m41;
      return Math.abs(current - target) < 1;
    }, movement.target);
    for (const size of [{ width: 800, height: 650 }, { width: 920, height: 740 }, { width: 960, height: 740 }]) {
      await page.setViewportSize(size);
      for (const [nav, ids] of [
        ['preferences', ['preference-tab-0', 'preference-tab-1', 'preference-tab-2', 'preference-tab-0', 'preference-tab-2']],
        ['advanced', ['advanced-app-tab', 'advanced-api-tab', 'advanced-experiments-tab', 'advanced-app-tab', 'advanced-api-tab']],
      ]) {
        await page.locator(`#${nav}-nav`).click();
        const states = [];
        for (const id of ids) {
          await page.locator(`#${id}`).click();
          states.push(await page.locator(`#${id}`).evaluate(button => {
            const strip = button.parentElement;
            const scroller = document.querySelector('.page-content');
            return {
              stripWidth: strip.getBoundingClientRect().width,
              buttonWidths: [...strip.querySelectorAll('[role="tab"]')].map(tab => tab.getBoundingClientRect().width),
              clientWidth: scroller.clientWidth,
              reserved: scroller.offsetWidth - scroller.clientWidth,
              overflowing: scroller.scrollHeight > scroller.clientHeight,
            };
          }));
        }
        assert.ok(states.some(state => state.overflowing), `${nav} includes a tall panel`);
        assert.ok(states.some(state => !state.overflowing), `${nav} includes a short panel`);
        assert.ok(states.every(state => state.reserved === 12), 'The visible-scrollbar test reserves the 12px gutter on short and tall panels');
        for (const state of states) {
          assert.equal(state.stripWidth, states[0].stripWidth, `${nav} strip width stays fixed at ${size.width}px`);
          assert.equal(state.clientWidth, states[0].clientWidth);
          assert.deepEqual(state.buttonWidths, states[0].buttonWidths);
        }
      }
    }
    await page.setViewportSize({ width: 800, height: 650 });
    await page.evaluate(() => document.querySelectorAll('.settings-page > section').forEach(panel => { panel.style.minHeight = '1400px'; }));
    for (const [nav, ids] of [
      ['preferences', ['preference-tab-0', 'preference-tab-1', 'preference-tab-2']],
      ['advanced', ['advanced-api-tab', 'advanced-app-tab', 'advanced-experiments-tab']],
    ]) {
      await page.locator('#' + nav + '-nav').click();
      for (const from of ids) {
        for (const to of ids.filter(id => id !== from)) {
          await page.locator('#' + from).evaluate(button => button.click());
          await page.locator('.page-content').evaluate(scroller => { scroller.scrollTop = scroller.scrollHeight; });
          assert.ok(await page.locator('.page-content').evaluate(scroller => scroller.scrollTop > 0));
          await page.locator('#' + to).evaluate(button => button.click());
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await page.locator('.page-content').evaluate(scroller => scroller.scrollTop), 0, from + ' to ' + to + ' opens at the top');
          assert.equal(await page.locator('#' + to).getAttribute('aria-selected'), 'true');
        }
      }
    }
    // Delayed content growth must not anchor a newly selected tall panel to its bottom.
    await page.locator('#preferences-nav').click();
    await page.locator('#preference-tab-2').evaluate(button => button.click());
    await page.evaluate(() => {
      const content = document.createElement('div'); content.style.height = '400px';
      document.getElementById('preference-panel-2').prepend(content);
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.page-content').evaluate(scroller => scroller.scrollTop), 0);
    // Sidebar navigation shares the policy and must not scroll past the tab strip.
    await page.locator('#advanced-nav').click();
    await page.locator('#advanced-section-links').getByRole('button', { name: 'App Settings', exact: true }).click();
    assert.equal(await page.locator('.page-content').evaluate(scroller => scroller.scrollTop), 0);
  } finally { await browser.close(); }
});
