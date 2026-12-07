const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const workspace = path.resolve(__dirname, '..', '..');
const source = fs.readFileSync(path.join(workspace, 'browser-extension/src/content.js'), 'utf8');
const fixture = fs.readFileSync(path.join(workspace, 'browser-extension/tests/fixtures/anytype-public-page.html'), 'utf8');

function settingsResponse(themeMode = 'dark', syncSettings = false) {
  return {
    ok: true,
    enabled: true,
    syncSettings,
    preferences: { themeMode: null, fontFamily: null },
    effective: { themeMode, fontFamily: syncSettings ? 'Inter' : null, codeFontFamily: syncSettings ? 'Consolas' : null },
    themeCss: 'html.themeDark { --color-bg-primary: #191918; --color-text-primary: #eeeeee; --color-control-accent: #de50de; }',
  };
}

function installChrome(window, responder) {
  const messages = [];
  const storageListeners = [];
  window.chrome = {
    storage: {
      local: {
        get(_key, callback) { callback({}); },
        set(_value, callback) { if (callback) callback(); },
      },
      onChanged: {
        addListener(listener) { storageListeners.push(listener); },
      },
    },
    runtime: {
      lastError: null,
      sendMessage(message, callback) {
        messages.push(message);
        callback(responder(message));
      },
    },
  };
  return { messages, storageListeners };
}

async function flush(times = 10) {
  for (let index = 0; index < times; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

test('Blob-Pages activates immediately on any.coop publications and edits apply live', async () => {
  const dom = new JSDOM(fixture, {
    url: 'https://any.coop/A9drcF6fXs9QvXiR114HjF7Lx5ZzrysS1PLZcWFRYYW9Jiob/Blob-Pages',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const { messages } = installChrome(dom.window, message => {
    if (message.type === 'save-preferences') {
      return {
        ...settingsResponse(message.preferences.themeMode || 'dark', false),
        preferences: message.preferences,
        effective: {
          themeMode: message.preferences.themeMode || 'dark',
          fontFamily: message.preferences.fontFamily,
          codeFontFamily: null,
        },
      };
    }
    return settingsResponse('dark', false);
  });
  dom.window.window = dom.window;
  dom.window.eval(source);
  await flush();

  assert.equal(messages[0]?.type, 'get-settings');
  const button = dom.window.document.querySelector('.header .side.right .blob-pages-button');
  assert.ok(button, 'the gray Blob-Pages button is inserted into the Anytype header');
  assert.equal(dom.window.document.documentElement.classList.contains('themeDark'), true);
  assert.equal(dom.window.document.documentElement.classList.contains('blob-pages-synced'), false);
  const themeStyle = dom.window.document.getElementById('blob-pages-theme-css');
  assert.match(themeStyle.textContent, /--color-control-accent:\s*#de50de !important/);

  const cells = Array.from(dom.window.document.querySelectorAll('.blockFeatured .wrap > .cell'));
  const visible = cells.filter(cell => !cell.classList.contains('blob-pages-empty-property'));
  assert.ok(cells.some(cell => cell.classList.contains('isEmpty') && cell.classList.contains('blob-pages-empty-property')));
  assert.ok(visible.at(-1).classList.contains('blob-pages-hide-bullet'));
  assert.ok(visible.slice(0, -1).every(cell => !cell.classList.contains('blob-pages-hide-bullet')));

  button.click();
  await flush();
  const wrap = dom.window.document.querySelector('#menu-blob-pages');
  const menu = dom.window.document.querySelector('.blob-pages-menu');
  assert.ok(menu, 'clicking the button opens the Anytype-style menu');
  assert.equal(wrap.style.display, 'block');
  assert.equal(wrap.classList.contains('show'), true);
  assert.equal(button.classList.contains('hover'), true);
  assert.equal(menu.querySelector('.blob-pages-theme-input').disabled, false);

  menu.querySelector('.blob-pages-theme-input').click();
  await flush(2);
  assert.equal(dom.window.document.documentElement.classList.contains('themeDark'), false, 'theme changes before the native reply');
  assert.equal(dom.window.document.documentElement.classList.contains('blob-pages-light'), true);
  await flush();
  const save = messages.find(message => message.type === 'save-preferences');
  assert.equal(save?.preferences?.themeMode, 'light');

  const font = menu.querySelector('.blob-pages-font-input');
  font.value = 'Arial';
  font.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(dom.window.document.documentElement.style.getPropertyValue('--blob-pages-font-family').includes('Arial'), true, 'font changes while typing');
  font.dispatchEvent(new dom.window.Event('blur'));
  await flush();
  const fontSave = messages.filter(message => message.type === 'save-preferences').at(-1);
  assert.equal(fontSave?.preferences?.fontFamily, 'Arial');
});

test('Blob-Pages menu controls remain editable while app syncing is enabled', async () => {
  const dom = new JSDOM(fixture, {
    url: 'https://any.coop/A9drcF6fXs9QvXiR114HjF7Lx5ZzrysS1PLZcWFRYYW9Jiob/Blob-Pages',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  installChrome(dom.window, () => settingsResponse('light', true));
  dom.window.window = dom.window;
  dom.window.eval(source);
  await flush();
  dom.window.document.querySelector('.blob-pages-button').click();
  await flush();
  const menu = dom.window.document.querySelector('.blob-pages-menu');
  assert.equal(menu.querySelector('.blob-pages-theme-input').disabled, false);
  assert.equal(menu.querySelector('.blob-pages-font-input').disabled, false);
  assert.equal(menu.querySelector('.blob-pages-menu-note').textContent, 'Synced from BlobUI');
});

test('Blob-Pages ignores ordinary websites and removes itself from any.coop error documents', async () => {
  const ordinary = new JSDOM('<!doctype html><html><head><title>Example</title></head><body><main>Not Anytype</main></body></html>', {
    url: 'https://example.invalid/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const ordinaryMessages = installChrome(ordinary.window, () => settingsResponse()).messages;
  ordinary.window.window = ordinary.window;
  ordinary.window.eval(source);
  ordinary.window.document.dispatchEvent(new ordinary.window.Event('DOMContentLoaded', { bubbles: true }));
  await flush();
  assert.equal(ordinaryMessages.length, 0);

  const error = new JSDOM('<!doctype html><html><head><title>404</title></head><body>404 page not found</body></html>', {
    url: 'https://any.coop/not-a-real-page/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  installChrome(error.window, () => settingsResponse());
  error.window.window = error.window;
  error.window.eval(source);
  error.window.document.dispatchEvent(new error.window.Event('DOMContentLoaded', { bubbles: true }));
  await flush();
  assert.equal(error.window.document.querySelector('.blob-pages-button'), null);
  assert.equal(error.window.document.documentElement.classList.contains('blob-pages-theme'), false);
});

test('Blob-Pages extension manifests use stable browser identities and any.coop matches', () => {
  const chromium = JSON.parse(fs.readFileSync(path.join(workspace, 'browser-extension/src/manifest.chromium.json'), 'utf8'));
  const firefox = JSON.parse(fs.readFileSync(path.join(workspace, 'browser-extension/src/manifest.firefox.json'), 'utf8'));
  assert.equal(typeof chromium.key, 'string');
  assert.ok(chromium.key.length > 300);
  assert.equal(firefox.browser_specific_settings.gecko.id, 'blob-pages@blobui');
  assert.deepEqual(chromium.content_scripts[0].matches, ['https://any.coop/*']);
  assert.deepEqual(firefox.content_scripts[0].matches, ['https://any.coop/*']);
  assert.equal(chromium.content_scripts[0].run_at, 'document_start');
});
