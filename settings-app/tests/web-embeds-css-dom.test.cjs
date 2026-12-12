const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const postcss = require('postcss');
const { JSDOM } = require('jsdom');

const fixturePath = path.join(__dirname, 'fixtures', 'web-embeds-github.css');
const ISSUE_URL = 'https://github.com/anyproto/anytype-ts/issues/123';
const COMMENT_URL = 'https://github.com/anyproto/anytype-ts/issues/123#issuecomment-9';

// Anytype's inline bookmark block markup (upstream anytype-ts block bookmark):
// the destination URL is exposed exactly on the anchor's href and data-href.
function bookmarkDom(url, { withDataHref = true, withContent = true } = {}) {
  const html = `<!DOCTYPE html><html class="themeDark"><body><div class="blocks"><div class="block blockBookmark${withContent ? ' withContent' : ''}">
    <div class="wrapContent"><div class="focusable" tabindex="0">
      <a href="${url}" class="inner"${withDataHref ? ` data-href="${url}"` : ''}>
        <div class="side left">
          <div class="link"><img class="fav" alt="" />github.com/anyproto/anytype-ts</div>
          <div class="name"><span>Native title</span></div>
          <div class="descr">Native description</div>
        </div>
        <div class="side right"><img class="img" alt="" /></div>
      </a>
    </div></div>
  </div></div></body></html>`;
  return new JSDOM(html);
}

function embedSelectors() {
  assert.ok(fs.existsSync(fixturePath), 'Run `cargo test web_embeds` first to export the CSS fixture.');
  const root = postcss.parse(fs.readFileSync(fixturePath, 'utf8'));
  const selectors = [];
  root.walkRules(rule => {
    if (!rule.selector.includes('.blockBookmark')) return;
    for (const selector of rule.selector.split(',')) selectors.push(selector.trim());
  });
  assert.ok(selectors.length > 10, 'the fixture must contain anchored embed selectors');
  return selectors;
}

// element.matches cannot evaluate pseudo-elements; the structural part of the
// selector is what proves matching. Pseudo-classes like :has are kept.
function structural(selector) {
  return selector.replace(/::?(?:before|after)\b/g, '').trim();
}

function matchesFor(url, options) {
  const dom = bookmarkDom(url, options);
  const matched = [];
  for (const raw of embedSelectors()) {
    const selector = structural(raw);
    if (!selector) continue;
    let found = [];
    try { found = [...dom.window.document.querySelectorAll(selector)]; } catch { continue; }
    if (found.length) matched.push({ selector, count: found.length });
  }
  return matched;
}

test('generated selectors match Anytype inline bookmark markup for every discovered URL variant', () => {
  for (const url of [ISSUE_URL, COMMENT_URL]) {
    const matched = matchesFor(url);
    assert.ok(matched.length > 5, `expected several rules to match the bookmark for ${url}, got ${matched.length}`);
    assert.ok(matched.some(row => row.selector.includes('.side.left')), 'card layout rules must match');
    assert.ok(matched.some(row => row.selector.includes('.side.right')), 'info-region rules must match');
    assert.ok(matched.some(row => row.selector.endsWith('.side.left')), 'the excerpt must work without a native description');
  }
});

test('a missing card region or a shortened object-page URL keeps the native renderer', () => {
  const dom = bookmarkDom(ISSUE_URL);
  const document = dom.window.document;
  document.querySelector('.side.right').remove();
  document.body.insertAdjacentHTML('beforeend', '<div class="editorWrapper isBookmark"><div class="bookmarkLink"><div class="url">github.com/anyproto/anytype-ts</div></div></div>');
  for (const selector of embedSelectors()) {
    assert.equal(document.querySelector(structural(selector)), null);
  }
});

test('no selector matches a different or extended issue URL', () => {
  for (const url of [
    'https://github.com/anyproto/anytype-ts/issues/124',
    'https://github.com/anyproto/anytype-ts/issues/1234',
    'https://github.com/anyproto/anytype-ts/issues/123/extra',
    'https://github.com/anyproto/anytype-ts/issues/123?tracking=1',
    'https://github.com/anyproto/anytype-ts/pull/123',
  ]) {
    assert.equal(matchesFor(url).length, 0, `no embed rule may match ${url}`);
  }
});

test('nothing matches when the anchor loses data-href or withContent (fail closed)', () => {
  assert.equal(matchesFor(ISSUE_URL, { withDataHref: false }).length, 0);
  assert.equal(matchesFor(ISSUE_URL, { withContent: false }).length, 0);
});

test('selectors require exact href equality, not substring matching', () => {
  const selectors = embedSelectors().join('\n');
  assert.ok(!selectors.includes('href*='), 'substring attribute matching is forbidden');
  assert.ok(!selectors.includes('href^='), 'prefix attribute matching is forbidden');
  assert.ok(!selectors.includes('data-href*='), 'substring attribute matching is forbidden');
});

test('generated CSS keeps the original link interactive and never rewrites it', () => {
  const css = fs.readFileSync(fixturePath, 'utf8');
  assert.ok(!/a\.inner\s*[{,]/.test(css), 'the anchor itself must not be restyled into a different link');
  assert.ok(!css.includes('pointer-events: none !important'), 'the card link must stay clickable');
  const dom = bookmarkDom(ISSUE_URL);
  const anchor = dom.window.document.querySelector('a.inner');
  assert.equal(anchor.getAttribute('href'), ISSUE_URL);
});

test('dark bookmark keeps link focus, centers wrapped headlines and fades only the info popup', async t => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const executablePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  if (!fs.existsSync(executablePath) && !fs.existsSync(chromium.executablePath())) return t.skip('Chromium unavailable');
  const browser = await chromium.launch({
    executablePath: fs.existsSync(executablePath) ? executablePath : undefined,
    headless: true, ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  const dom = bookmarkDom(ISSUE_URL);
  dom.window.document.querySelector('.descr').remove();
  await page.setContent(dom.serialize());
  await page.addStyleTag({ content: `
    :root { --color-text-primary: #ededeb; --color-text-secondary: #aaa; --color-text-tertiary: #888; }
    body { font-family: Georgia; color: #eee; background: #171717; }
    .inner { display: flex; width: 680px; background: #242424; border-radius: 8px; overflow: hidden; text-decoration: none; }
    .inner.isVertical { flex-direction: column; width: 320px; }
    .blockBookmark .link { font-size: 15px !important; line-height: 24px !important; }
    .inner .side.right { display: none; overflow: hidden; }
    ${fs.readFileSync(fixturePath, 'utf8')}
  ` });
  const anchor = page.locator('a.inner');
  const title = page.locator('.name');
  const info = page.locator('.side.right');
  // Only the padding, provider, author and title margin precede the headline.
  const titleOffset = (await title.boundingBox()).y - (await anchor.boundingBox()).y;
  assert.equal(titleOffset, 12 + 18 + 20 + 4);
  const popup = property => info.evaluate((node, key) => getComputedStyle(node, '::after')[key], property);
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('.focusable').evaluate(node => node.matches(':focus')));
  await page.keyboard.press('Tab');
  assert.ok(await anchor.evaluate(node => node.matches(':focus')));
  assert.ok(await page.locator('.side.left').evaluate(node => getComputedStyle(node, '::after').content.includes('Line one')));
  await title.hover();
  assert.equal(await popup('visibility'), 'hidden');
  assert.equal(await popup('pointerEvents'), 'none');
  assert.equal(await popup('transitionDuration'), '0.12s, 0s');
  const svg = Buffer.from((await popup('backgroundImage')).split('base64,')[1].split('"')[0], 'base64').toString();
  assert.match(svg, /font-family='&quot;Georgia&quot;,/);
  await info.hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.side.right'), '::after').opacity === '1');
  const button = await info.boundingBox();
  await page.mouse.move(button.x - 100, button.y + 1);
  assert.equal(await popup('pointerEvents'), 'auto');
  await page.mouse.move(button.x + 10, button.y + button.height + 30, { steps: 50 });
  await page.mouse.move(button.x - 100, button.y + button.height + 30);
  assert.equal(await popup('pointerEvents'), 'auto');
  assert.equal(await popup('opacity'), '1');
  await page.mouse.move(1, 1);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.side.right'), '::after').visibility === 'hidden');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await popup('transitionDuration'), '0s');
  for (const vertical of [false, true]) {
    await anchor.evaluate((node, narrow) => node.classList.toggle('isVertical', narrow), vertical);
    const layout = await title.evaluate(node => ({
      align: getComputedStyle(node).alignItems,
      icon: getComputedStyle(node, '::before').height,
      headline: parseFloat(getComputedStyle(node, '::after').height),
      font: getComputedStyle(node, '::after').fontFamily,
    }));
    assert.equal(layout.align, 'center');
    assert.equal(layout.icon, '17px');
    assert.equal(layout.font, 'Georgia');
    assert.equal(layout.headline > 24, vertical);
    // Measure the actual painted glyphs. Centering two boxes alone missed the
    // original baseline drift with a custom font and a two-line title.
    const png = await title.screenshot();
    const delta = await page.evaluate(async data => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const icon = [], text = [];
      for (let i = 0; i < pixels.length; i += 4) {
        const y = Math.floor(i / 4 / canvas.width);
        if (pixels[i + 1] > pixels[i] + 60) icon.push(y);
        if (pixels[i] > 170 && pixels[i + 2] > 170) text.push(y);
      }
      const center = rows => (rows[0] + rows.at(-1)) / 2;
      return Math.abs(center(icon) - center(text));
    }, png.toString('base64'));
    assert.ok(delta <= 2.5, `status and headline centers differ by ${delta}px`);
    assert.equal(await anchor.getAttribute('href'), ISSUE_URL);
  }
});
