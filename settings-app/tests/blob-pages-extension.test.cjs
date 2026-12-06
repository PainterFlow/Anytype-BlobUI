const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const workspace = path.resolve(__dirname, '..', '..');
const source = fs.readFileSync(path.join(workspace, 'browser-extension/src/content.js'), 'utf8');
const fixture = fs.readFileSync(path.join(workspace, 'browser-extension/tests/fixtures/anytype-public-page.html'), 'utf8');

function settingsResponse(themeMode = 'dark') {
  return {
    ok: true,
    enabled: true,
    overrides: { themeMode: null, fontFamily: null },
    effective: { themeMode, fontFamily: 'Inter', codeFontFamily: 'Consolas' },
    themeCss: 'html.themeDark { --color-bg-primary: #191918; --color-text-primary: #eeeeee; }',
  };
}

function installChrome(window, responder) {
  const messages = [];
  window.chrome = {
    storage: {
      local: {
        get(_key, callback) { callback({}); },
        set(_value, callback) { if (callback) callback(); },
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
  return messages;
}

async function flush(times = 8) {
  for (let index = 0; index < times; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

test('Blob-Pages activates on the public Anytype markup fingerprint', async () => {
  const dom = new JSDOM(fixture, {
    url: 'https://any.coop/A9drcF6fXs9QvXiR114HjF7Lx5ZzrysS1PLZcWFRYYW9Jiob/Blob-Pages',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const messages = installChrome(dom.window, message => settingsResponse());
  dom.window.window = dom.window;
  dom.window.eval(source);
  await flush();

  assert.equal(messages[0]?.type, 'get-settings');
  const button = dom.window.document.querySelector('.header .side.right .blob-pages-button');
  assert.ok(button, 'the gray Blob-Pages button is inserted into the Anytype header');
  assert.equal(dom.window.document.documentElement.classList.contains('themeDark'), true);
  assert.equal(dom.window.document.documentElement.style.getPropertyValue('--blob-pages-font-family').includes('Inter'), true);

  const cells = Array.from(dom.window.document.querySelectorAll('.blockFeatured .wrap > .cell'));
  const visible = cells.filter(cell => !cell.classList.contains('blob-pages-empty-property'));
  assert.ok(cells.some(cell => cell.classList.contains('isEmpty') && cell.classList.contains('blob-pages-empty-property')));
  assert.ok(visible.at(-1).classList.contains('blob-pages-hide-bullet'));
  assert.ok(visible.slice(0, -1).every(cell => !cell.classList.contains('blob-pages-hide-bullet')));

  button.click();
  await flush();
  const modal = dom.window.document.querySelector('.blob-pages-popover');
  assert.ok(modal, 'clicking the button opens the modal');
  assert.equal(modal.hidden, false);

  modal.querySelector('.blob-pages-theme-switch').click();
  await flush();
  const save = messages.find(message => message.type === 'save-overrides');
  assert.equal(save?.overrides?.themeMode, 'light');
});

test('Blob-Pages ignores ordinary websites even on broad URL matches', async () => {
  const dom = new JSDOM('<!doctype html><html><head><title>Example</title></head><body><main>Not Anytype</main></body></html>', {
    url: 'https://example.invalid/',
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const messages = installChrome(dom.window, () => settingsResponse());
  dom.window.window = dom.window;
  dom.window.eval(source);
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded', { bubbles: true }));
  await flush();
  assert.equal(messages.length, 0);
  assert.equal(dom.window.document.querySelector('.blob-pages-button'), null);
});

test('Blob-Pages extension manifests use stable browser identities', () => {
  const chromium = JSON.parse(fs.readFileSync(path.join(workspace, 'browser-extension/src/manifest.chromium.json'), 'utf8'));
  const firefox = JSON.parse(fs.readFileSync(path.join(workspace, 'browser-extension/src/manifest.firefox.json'), 'utf8'));
  assert.equal(typeof chromium.key, 'string');
  assert.ok(chromium.key.length > 300);
  assert.equal(firefox.browser_specific_settings.gecko.id, 'blob-pages@blobui');
  assert.deepEqual(chromium.content_scripts[0].matches, ['https://*/*']);
  assert.equal(chromium.content_scripts[0].run_at, 'document_start');
});
