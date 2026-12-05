const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

test('mounted screens retain accessible controls, ordering and initial state', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('blobui.experimentRollouts.v1', JSON.stringify({ version: 1, experiments: { background: 1100, fullscreen: 1100, liquidGlass: 1500 } }));
      window.__TAURI__ = { core: { invoke: async command => {
        if (command === 'get_app_state') return { ready: true, onboardingComplete: true, theme: 'dark', settings: { developerMode: true } };
        if (command === 'load_kanban_formulas') return { configuration: { version: 2, display: 'balanced', definitions: [] } };
        if (command === 'load_calendar_rules') return { version: 1, types: [] };
        if (command === 'get_calendar_api_availability') return 'missing';
        return null;
      } } };
    });
    await loadSettings(page);
    await page.waitForFunction(() => window.appReady);
    await page.locator('#preference-tab-1').click();
    await page.locator('#font-family').fill('Draft');
    const result = await page.evaluate(() => {
      const get = id => document.getElementById(id);
      const before = (a, b) => Boolean(get(a).compareDocumentPosition(get(b)) & Node.DOCUMENT_POSITION_FOLLOWING);
      const ids = [...document.querySelectorAll('[id]')].map(node => node.id);
      const switches = ['enable-custom-themes', 'include-selections', 'native-accent', 'collapsed-categories', 'calendar-colors-enabled', 'reduced-motion', 'tab-hover-effect', 'link-hover-effect', 'object-mention-hover-effect', 'start-on-login', 'automatic-updates-enabled', 'automatic-checks-enabled'];
      const fields = ['connection-key', 'connection-port', 'advanced-api-key', 'advanced-api-ip', 'advanced-api-port'];
      const problems = [];
      for (const node of document.querySelectorAll('[aria-controls], [aria-labelledby], [aria-describedby]')) {
        for (const attr of ['aria-controls', 'aria-labelledby', 'aria-describedby']) {
          for (const id of (node.getAttribute(attr) || '').split(/\s+/).filter(Boolean)) if (!get(id)) problems.push(id);
        }
      }
      const first = get('font-family');
      first.setSelectionRange(1, 3);
      get('accessibility-nav').click();
      get('preferences-nav').click();
      const preferencePanels = [0, 1, 2].map(index => get(`preference-panel-${index}`));
      const customThemesHeading = get('custom-themes-heading');
      const spacePreviewImage = get('space-preview-image');
      return {
        uniqueIds: ids.length === new Set(ids).size, problems,
        preferencePanels: preferencePanels.length === 3
          && preferencePanels[0].contains(customThemesHeading)
          && !preferencePanels[1].contains(customThemesHeading)
          && !preferencePanels[2].contains(customThemesHeading)
          && preferencePanels[1].contains(first)
          && preferencePanels[2].contains(spacePreviewImage),
        mounted: !document.querySelector('template[data-ui-mount]'),
        switches: switches.every(id => get(id)?.type === 'checkbox' && get(id).getAttribute('role') === 'switch' && get(id).labels.length > 0),
        customThemesDefaultOff: !get('enable-custom-themes').checked && get('based-theme-select').querySelector('button').disabled && get('custom-theme-select').querySelector('button').disabled && get('theme-color-value').disabled,
        visibility: fields.every(id => get(id).labels.length > 0 && get(id).parentElement.id === id + '-field' && get(id).nextElementSibling.id === id + '-visibility' && get(id + '-visibility').hasAttribute('aria-pressed')),
        ordering: before('preferences-nav', 'accessibility-nav') && before('accessibility-nav', 'calendar-events-nav') && before('calendar-events-nav', 'kanban-views-nav') && before('kanban-views-nav', 'advanced-nav') && before('enable-custom-themes', 'based-theme-select') && get('advanced-app-panel').contains(get('start-on-login')) && get('advanced-experiments-panel').contains(get('background-experiment')) && get('window-background').hidden && before('updates-heading', 'backup-heading') && before('backup-heading', 'installation-heading') && before('help-whats-new', 'help-dev-guide') && before('help-dev-guide', 'help-keybinds') && before('help-keybinds', 'help-credits') && get('advanced-experiments-panel').contains(get('background-experiment')) && get('advanced-app-panel').contains(get('developer-mode')),
        numeric: get('connection-port').inputMode === 'numeric' && get('advanced-api-port').inputMode === 'numeric' && get('advanced-api-ip').inputMode === 'decimal',
        folder: get('install-directory').readOnly && get('install-directory').getAttribute('aria-haspopup') === 'dialog',
        calendar: get('calendar-colors-enabled').checked && get('calendar-colors-enabled').disabled,
        hidden: get('advanced-app-panel').hidden && get('release-notes-current-tag').hidden && get('release-notes-latest-tag').hidden,
        modals: ['blob-import', 'api-key-removal', 'discard-confirmation', 'restart-confirmation', 'help-error'].every(id => get(id + '-dialog').getAttribute('role') === 'alertdialog' && get(id + '-dialog').getAttribute('aria-modal') === 'true'),
        undo: get('api-key-removal-undo').textContent === 'Undo' && get('discard-confirmation-undo').textContent === 'Undo' && !get('api-key-removal-dismiss') && !get('api-key-removal-cancel'),
        preview: Boolean(document.querySelector('.space-sidebar-preview[inert][role="img"]')) && ['image/png', 'image/jpeg', 'image/webp'].every(type => get('banner-image-input').accept.includes(type)),
        stable: first === get('font-family') && first.value === 'Draft' && first.selectionStart === 1 && first.selectionEnd === 3,
      };
    });
    assert.deepEqual(result.problems, [], 'ARIA references must resolve in the mounted DOM');
    for (const [name, value] of Object.entries(result)) if (name !== 'problems') assert.equal(value, true, name);

    await page.locator('#advanced-nav').click();
    await page.locator('#advanced-app-tab').click();
    await page.waitForFunction(() => !document.getElementById('advanced-app-panel').hidden);
    const folderVisibility = await page.locator('#install-directory').evaluate(input => {
      const style = getComputedStyle(input);
      const rect = input.getBoundingClientRect();
      return { opacity: style.opacity, position: style.position, width: rect.width, height: rect.height };
    });
    assert.notEqual(folderVisibility.opacity, '0', 'Anytype Folder input must not use hidden switch styling');
    assert.notEqual(folderVisibility.position, 'absolute', 'Anytype Folder input must stay in the row layout');
    assert.ok(folderVisibility.width > 200, `Anytype Folder input width was ${folderVisibility.width}`);
    assert.ok(folderVisibility.height >= 48, `Anytype Folder input height was ${folderVisibility.height}`);
  } finally { await browser.close(); }
});
