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
  const html = `<!DOCTYPE html><html><body><div class="blocks"><div class="block blockBookmark${withContent ? ' withContent' : ''}">
    <div class="wrapContent"><div class="focusable">
      <a href="${url}" class="inner"${withDataHref ? ` data-href="${url}"` : ''}>
        <div class="side left">
          <div class="link"><img class="fav" alt="" />github.com/anyproto/anytype-ts</div>
          <div class="name">Native title</div>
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
    assert.ok(matched.some(row => row.selector.includes('.descr')), 'body excerpt rules must match');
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
