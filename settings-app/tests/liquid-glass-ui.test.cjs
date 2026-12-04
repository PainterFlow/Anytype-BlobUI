const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSettings } = require('./frontend-fixture.cjs');

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('Liquid Glass experiment uses the Glisse shell, navigation, controls and overlays', {
  skip: !require('node:fs').existsSync(chromePath) && 'Google Chrome is required for the isolated Liquid Glass check.',
  timeout: 60000,
}, async () => {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.spaces = [{ id: 'one', name: 'Private' }, { id: 'two', name: 'Own Game' }];
      window.__TAURI__ = { core: { invoke: async (name, args) => {
        if (name === 'get_app_state') return {
          ready: true, onboardingComplete: true, theme: 'dark', previewTheme: 'dark', themeCss: '', hasSavedApiKey: true,
          themeDirectory: 'Settings/themes/built-in-themes',
          customThemes: [{ id: 'dark-mode-plus.css', name: 'Dark Mode+', author: 'PainterFlow11', mainColor: '#191918' }],
          settings: {
            fontFamily: 'Inter', codeFontFamily: 'Consolas', accentColor: '#DE50DE', enableCustomThemes: true,
            accentMode: 'custom', basedTheme: 'dark', themePreset: '', themeColor: '#191918', includeSelections: true,
            reducedMotion: false, tabHoverEffect: false, linkHoverEffect: false, objectMentionHoverEffect: false,
            kanbanViewStyle: 'balanced', collapsedCategories: false, calendarColorsEnabled: true, sidebarResizeMode: 'off',
            liquidGlassExperiment: 'enable-liquid-glass-ui', fullscreenExperiment: 'enable-full-screen', developerMode: true, alwaysStartFullscreen: false,
            codexIntegration: { spaces: {} },
          },
        };
        if (name === 'get_updater_state') return { automaticChecksEnabled: false };
        if (name === 'get_anytype_theme') return 'dark';
        if (name === 'get_anytype_version') return 'Fixture';
        if (name === 'load_kanban_formulas') return { configuration: { version: 2, display: 'balanced', definitions: [] } };
        if (name === 'discover_kanban_views') return { views: [] };
        if (name === 'load_calendar_rules') return { version: 1, types: [] };
        if (name === 'get_calendar_api_availability') return 'available';
        if (name === 'discover_codex_spaces') return window.spaces;
        if (name === 'discover_anyblob_types') return { types: [], errors: [] };
        if (name === 'anyblob_status') return { enabled: true, agentsGuide: true };
        if (name === 'anyblob_integration_status') return {
          installed: true, enabled: true, version: '0.3.15', latestVersion: '1.4.0', updateAvailable: true,
          connection: 'connected', errors: [],
        };
        if (name === 'save_settings') { window.saved = args.settings; return {}; }
        return null;
      } } };
    });

    await loadSettings(page);
    await page.waitForFunction(() => window.appReady && document.documentElement.dataset.liquidGlass === 'enabled');
    await page.waitForSelector('.liquid-settings-shell .lg-sidebar');

    const shell = await page.evaluate(() => ({
      sidebar: document.querySelector('.liquid-settings-shell > .lg-sidebar') != null,
      toolbar: document.querySelector('.liquid-settings-toolbar[role="toolbar"]') != null,
      location: document.querySelector('.liquid-settings-toolbar .liquid-toolbar-location')?.textContent,
      legacyTitlebar: document.querySelector('.window-titlebar') != null,
      windowControls: document.getElementById('window-minimize') != null && document.getElementById('window-close') != null,
      transparentToolbar: getComputedStyle(document.querySelector('.liquid-settings-toolbar')).backgroundColor,
      menu: document.querySelector('.liquid-settings-toolbar .lg-menu') != null,
      legacySidebarActions: document.querySelector('.sidebar-actions') != null,
      visibleTabBars: [...document.querySelectorAll('.advanced-tabs')].filter(element => element.getClientRects().length).length,
      checkbox: document.getElementById('onboarding-option-interface')?.classList.contains('lg-checkbox') === true,
    }));
    assert.deepEqual(shell, {
      sidebar: true, toolbar: true, location: 'Preferences • Colors', legacyTitlebar: false, windowControls: true,
      transparentToolbar: 'rgba(0, 0, 0, 0)', menu: true, legacySidebarActions: false, visibleTabBars: 0, checkbox: true,
    });
    const toolbarSurfaceHeights = await page.locator('.liquid-settings-toolbar .lg-toolbar-group:not(:empty), .liquid-settings-toolbar .lg-menu > .lg-button')
      .evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
    assert.ok(toolbarSurfaceHeights.length > 0 && toolbarSurfaceHeights.every(height => height === 36),
      `Toolbar groups and standalone controls share the same 36px height: ${JSON.stringify(toolbarSurfaceHeights)}`);
    assert.equal(await page.locator('html').getAttribute('data-fullscreen-experiment'), 'enable-full-screen',
      'The Liquid Glass fixture runs with the Full screen experiment enabled.');
    const toolbarGeometry = await page.evaluate(() => {
      const controls = ['#log-button', '#help-button', '#window-minimize', '#window-fullscreen', '#window-close']
        .map(selector => {
          const button = document.querySelector(selector);
          const bounds = button.getBoundingClientRect();
          const icon = button.querySelector('svg')?.getBoundingClientRect();
          return {
            width: bounds.width,
            height: bounds.height,
            radius: getComputedStyle(button).borderRadius,
            iconWidth: icon?.width,
            iconHeight: icon?.height,
            iconCenterDx: icon ? (icon.x + icon.width / 2) - (bounds.x + bounds.width / 2) : null,
            iconCenterDy: icon ? (icon.y + icon.height / 2) - (bounds.y + bounds.height / 2) : null,
          };
        });
      const singleGroups = [...document.querySelectorAll('.liquid-settings-toolbar .lg-toolbar-group')]
        .filter(group => group.querySelectorAll(':scope > .lg-toolbar-item').length === 1)
        .map(group => {
          const bounds = group.getBoundingClientRect();
          return { width: bounds.width, height: bounds.height, radius: getComputedStyle(group).borderRadius };
        });
      const sidebar = document.querySelector('.liquid-settings-shell .lg-sidebar-panel');
      return { controls, singleGroups, sidebarTop: sidebar.getBoundingClientRect().top };
    });
    assert.ok(toolbarGeometry.controls.every(control => control.width === 36 && [28, 36].includes(control.height) && ['14px', '18px'].includes(control.radius)),
      'Warning, info, minimize, fullscreen and close toolbar controls are aligned native Glisse toolbar controls.');
    assert.ok(toolbarGeometry.controls.every(control => control.iconWidth === 20 && control.iconHeight === 20),
      'Toolbar icons use the standard 20px toolbar icon size.');
    assert.ok(toolbarGeometry.controls.every((control, index) => control.iconCenterDx === 0 && control.iconCenterDy === (index === 0 ? -0.75 : 0)),
      'Toolbar SVG boxes are centered in their buttons, with an optical correction for the warning glyph.');
    assert.ok(toolbarGeometry.singleGroups.every(group => group.width === 36 && group.height === 36 && group.radius === '18px'),
      'Single-action Glisse toolbar groups are native 36px toolbar pills.');
    assert.equal(toolbarGeometry.sidebarTop, 12, 'The Glisse sidebar panel has a 12px top inset.');

    const mainScroll = await page.evaluate(() => {
      const area = document.querySelector('.liquid-settings-scroll');
      const view = document.getElementById('liquid-settings-scroll-view');
      const scroller = area?.querySelector(':scope > .lg-scroller');
      const toolbarBottom = document.querySelector('.liquid-settings-toolbar').getBoundingClientRect().bottom;
      const scrollerBounds = scroller?.getBoundingClientRect();
      const heading = document.getElementById('accent-heading');
      const customThemesHeading = document.getElementById('custom-themes-heading');
      return {
        glisseArea: area?.classList.contains('lg-scroll-area') === true,
        outerOverflow: getComputedStyle(area).overflowY,
        viewScrolls: view?.classList.contains('lg-scroll-view') === true && view.scrollHeight > view.clientHeight,
        softened: area?.dataset.soften,
        scrollerTopDelta: scrollerBounds ? Math.abs(scrollerBounds.top - toolbarBottom) : null,
        scrollerOpacity: scroller ? Number(getComputedStyle(scroller).opacity) : null,
        scrollerStandardWidth: scroller ? getComputedStyle(scroller).scrollbarWidth : '',
        scrollerStandardColor: scroller ? getComputedStyle(scroller).scrollbarColor : '',
        headingVisible: heading ? getComputedStyle(heading).display !== 'none' && heading.getBoundingClientRect().height > 10 : false,
        inlineHelp: customThemesHeading?.parentElement?.querySelector('[aria-label="Custom Themes help"]') != null,
        toolbarHelp: document.querySelector('.liquid-settings-toolbar [aria-label="Custom Themes help"]') != null,
      };
    });
    assert.deepEqual(mainScroll, {
      glisseArea: true,
      outerOverflow: 'hidden',
      viewScrolls: true,
      softened: 'filter',
      scrollerTopDelta: 0,
      scrollerOpacity: 0,
      scrollerStandardWidth: 'auto',
      scrollerStandardColor: 'auto',
      headingVisible: true,
      inlineHelp: true,
      toolbarHelp: false,
    }, 'The main Glisse ScrollArea starts its fading custom scroller below the transparent toolbar and keeps section help inline.');
    await page.evaluate(() => { document.getElementById('liquid-settings-scroll-view').scrollTop = 80; });
    await page.waitForFunction(() => {
      const scroller = document.querySelector('.liquid-settings-scroll > .lg-scroller');
      return scroller?.classList.contains('is-scrolling') && Number(getComputedStyle(scroller).opacity) > 0;
    });
    await page.waitForFunction(() => {
      const scroller = document.querySelector('.liquid-settings-scroll > .lg-scroller');
      return !scroller?.classList.contains('is-scrolling') && Number(getComputedStyle(scroller).opacity) === 0;
    }, null, { timeout: 2500 });

    const logIcon = await page.locator('#log-button > svg').evaluate(svg => {
      const bounds = svg.getBBox();
      const translateY = Number.parseFloat(getComputedStyle(svg).translate.split(' ')[1]);
      return { severity: svg.parentElement.dataset.severity, paintedCenterY: bounds.y + bounds.height / 2 + translateY };
    });
    assert.equal(logIcon.severity, 'error', 'The fixture exercises the warning/error Logs icon.');
    assert.equal(logIcon.paintedCenterY, 10, 'The error glyph is optically centered inside its icon box.');
    const minimizeGlyph = await page.locator('#window-minimize path').evaluate(path => path.getBBox().y);
    assert.equal(minimizeGlyph, 10, 'The Minimize glyph is centered on the 20px SVG viewBox.');

    await page.locator('#kanban-views-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button').filter({ hasText: 'Kanban Calculations' }).click();
    await page.locator('#formula-search').waitFor({ state: 'visible' });
    const listToolbar = await page.evaluate(() => {
      const search = document.querySelector('#formula-search');
      const searchSurface = search?.closest('.liquid-glass-search');
      const reload = document.querySelector('#formula-reload');
      const icon = reload?.querySelector('svg');
      const listSlot = document.querySelector('#liquid-toolbar-list-slot');
      const follows = selector => {
        const element = document.querySelector(selector);
        return Boolean(element && listSlot && (listSlot.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
      };
      const bounds = element => {
        const rect = element.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      };
      const horizontal = element => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, center: rect.left + rect.width / 2 };
      };
      const toolbar = document.querySelector('.liquid-settings-toolbar');
      const title = document.querySelector('.liquid-toolbar-location');
      return {
        isGlisseSearch: searchSurface?.classList.contains('lg-glass') && searchSurface?.classList.contains('lg-input'),
        searchBackground: searchSurface && getComputedStyle(searchSurface).backgroundColor,
        search: bounds(searchSurface),
        filterPosition: horizontal(document.querySelector('#formula-filter')),
        reloadPosition: horizontal(reload),
        searchPosition: horizontal(searchSurface),
        titlePosition: horizontal(title),
        toolbarPosition: horizontal(toolbar),
        logsPosition: horizontal(document.querySelector('#log-button')),
        reload: bounds(reload),
        reloadIcon: bounds(icon),
        listBeforeLogs: follows('#log-button'),
        listBeforeHelp: follows('#help-button'),
        listBeforeMinimize: follows('#window-minimize'),
        listBeforeFullscreen: follows('#window-fullscreen'),
        listBeforeClose: follows('#window-close'),
      };
    });
    assert.equal(listToolbar.isGlisseSearch, true, 'Relocated search remains a Glisse glass input.');
    assert.notEqual(listToolbar.searchBackground, 'rgba(0, 0, 0, 0)', 'The Glisse search surface keeps its visible fill.');
    assert.deepEqual(listToolbar.search, { width: 220, height: 36 }, 'The search pill matches toolbar control height at a wider Glisse width.');
    assert.ok(listToolbar.filterPosition.left < listToolbar.reloadPosition.left && listToolbar.reloadPosition.left < listToolbar.searchPosition.left,
      'Filter and reload precede the list search on the left side.');
    assert.ok(Math.abs(listToolbar.titlePosition.center - listToolbar.toolbarPosition.center) <= 1,
      'The title stays centered in the toolbar independently of its controls.');
    assert.ok(listToolbar.searchPosition.right < listToolbar.titlePosition.left && listToolbar.titlePosition.right < listToolbar.logsPosition.left,
      'The title separates left list actions from the normal right-side controls.');
    assert.deepEqual(listToolbar.reload, { width: 36, height: 36 }, 'Reload matches the other toolbar buttons.');
    assert.deepEqual(listToolbar.reloadIcon, { width: 20, height: 20 }, 'Reload uses the standard 20px toolbar icon size.');
    assert.equal(listToolbar.listBeforeLogs, true, 'List controls precede Logs and update actions.');
    assert.equal(listToolbar.listBeforeHelp, true, 'List controls precede the standard toolbar actions.');
    assert.equal(listToolbar.listBeforeMinimize, true, 'List controls precede the window toolbar controls.');
    assert.equal(listToolbar.listBeforeFullscreen, true, 'List controls precede the full screen control.');
    assert.equal(listToolbar.listBeforeClose, true, 'The close control remains at the trailing edge.');
    await page.locator('#preferences-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button').filter({ hasText: 'Colors' }).click();
    await page.locator('#preference-panel-0').waitFor({ state: 'visible' });

    const sliders = await page.evaluate(() => [...document.querySelectorAll('.hue-slider.lg-slider')].map(root => ({
      gradient: getComputedStyle(root.querySelector('.lg-slider-track')).backgroundImage,
      fill: getComputedStyle(root.querySelector('.lg-slider-fill')).backgroundImage,
    })));
    assert.ok(sliders.length >= 2, 'Both color editors use Glisse sliders.');
    assert.ok(sliders.every(slider => slider.gradient.includes('linear-gradient')), 'Every hue slider uses the RGB spectrum.');
    assert.ok(sliders.every(slider => slider.fill === 'none' || slider.fill === 'rgba(0, 0, 0, 0)'), 'Hue fills do not cover the spectrum.');

    const includeSelections = page.locator('#include-selections');
    assert.equal(await includeSelections.getAttribute('aria-checked'), 'true');
    await includeSelections.click();
    assert.equal(await includeSelections.getAttribute('aria-checked'), 'false', 'The Glisse switch toggles once.');
    await page.waitForTimeout(250);
    assert.equal(await page.locator('.liquid-settings-toolbar #save-button').isVisible(), true, 'Dirty settings expose Save in the toolbar.');
    assert.equal(await page.locator('.liquid-settings-toolbar #discard-button').isVisible(), true, 'Dirty settings expose Undo beside Save.');
    const dirtyToolbarHeights = await page.locator('.liquid-settings-toolbar .lg-toolbar-group:not(:empty), .liquid-settings-toolbar .lg-menu > .lg-button')
      .evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
    assert.ok(dirtyToolbarHeights.every(height => height === 36), 'Dirty-state toolbar groups keep the same height.');

    await page.locator('.lg-sidebar-menu-sub-button', { hasText: 'Space Banner' }).click();
    await page.waitForTimeout(350);
    assert.equal(await page.locator('#preference-panel-2').getAttribute('hidden'), null, 'Sidebar child rows select the matching section.');
    const banner = await page.evaluate(() => {
      const choose = document.getElementById('choose-banner-image');
      const input = document.getElementById('banner-image-input');
      input.click = () => { window.bannerInputClicked = true; };
      choose.click();
      return { glass: choose.classList.contains('lg-button'), clicked: window.bannerInputClicked === true };
    });
    assert.deepEqual(banner, { glass: true, clicked: true });

    await page.locator('.lg-sidebar-menu-sub-button', { hasText: 'Colors' }).click();
    const themePicker = await page.evaluate(() => ({
      select: document.getElementById('based-theme').closest('.lg-select') != null,
      combobox: document.getElementById('based-theme').closest('.lg-combobox') != null,
      readonly: document.getElementById('based-theme').readOnly,
      customMenu: document.getElementById('based-theme-options') != null,
    }));
    assert.deepEqual(themePicker, {
      select: false, combobox: true, readonly: true, customMenu: false,
    }, 'Basic selects use the read-only Glisse combobox so the popup is a real liquid menu.');
    await page.locator('#based-theme').click();
    await page.waitForSelector('.lg-combobox-option', { state: 'visible' });
    const themeOptions = await page.evaluate(() => [...document.querySelectorAll('.lg-combobox-option')].map(item => item.textContent.trim()));
    assert.deepEqual(themeOptions, ['Auto', 'Light Mode', 'Dark Mode', "Don't Override"], 'The liquid popup lists every theme option.');
    await page.keyboard.press('Escape');

    await page.locator('#advanced-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button', { hasText: 'App Settings' }).click();
    const actions = await page.evaluate(() => ({
      exportGlass: document.getElementById('create-blob-backup-button').classList.contains('lg-button'),
      uninstallGlass: document.getElementById('uninstall-button').classList.contains('lg-button'),
      uninstallDestructive: document.getElementById('uninstall-button').hasAttribute('data-destructive'),
    }));
    assert.deepEqual(actions, { exportGlass: true, uninstallGlass: true, uninstallDestructive: true });

    await page.locator('#help-button').click();
    await page.locator('.lg-menu-card').waitFor({ state: 'visible' });
    const menuMaterial = await page.evaluate(() => ({
      toolbarBackdrop: getComputedStyle(document.querySelector('.liquid-settings-toolbar')).backdropFilter,
      slotBackdrop: getComputedStyle(document.querySelector('.liquid-settings-toolbar .lg-toolbar-slot')).backdropFilter,
      surfaceBackdrop: getComputedStyle(document.querySelector('.lg-menu-surface')).backdropFilter,
    }));
    assert.equal(menuMaterial.toolbarBackdrop, 'none', 'The transparent toolbar does not create a backdrop root over menus.');
    assert.equal(menuMaterial.slotBackdrop, 'none', 'Toolbar slots do not block menu backdrop blur.');
    assert.ok(menuMaterial.surfaceBackdrop.includes('blur(12px)'), 'The Glisse menu keeps its blurred glass backdrop.');
    await page.locator('.lg-menu-card').getByText('Keybinds').click();
    await page.waitForSelector('#keybinds-dialog[open]');
    const keybinds = await page.evaluate(() => ({
      glisseDialog: document.getElementById('keybinds-dialog').classList.contains('lg-dialog'),
      glisseCard: document.querySelector('#keybinds-dialog .lg-dialog-card') != null,
    }));
    assert.deepEqual(keybinds, { glisseDialog: true, glisseCard: true });
    const keybindClose = page.locator('#keybinds-dialog .lg-sheet-close');
    await keybindClose.waitFor({ state: 'visible' });
    const keybindCloseHit = await keybindClose.evaluate(button => {
      const rect = button.getBoundingClientRect();
      const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const card = button.closest('.lg-modal-card, .lg-dialog-card').getBoundingClientRect();
      return {
        receivesPointer: top === button || button.contains(top),
        modalBarZIndex: getComputedStyle(button.closest('.lg-modal-bar')).zIndex,
        legacyHeadingDisplay: getComputedStyle(document.getElementById('keybinds-title')).display,
        radius: getComputedStyle(button).borderRadius,
        rightInset: card.right - rect.right,
      };
    });
    assert.equal(keybindCloseHit.receivesPointer, true, 'The native Glisse close button sits above the translucent title band.');
    assert.ok(Number(keybindCloseHit.modalBarZIndex) > 4, 'The native Glisse modal bar sits above custom title overlays.');
    assert.equal(keybindCloseHit.legacyHeadingDisplay, 'none', 'The legacy title does not cover the native modal bar.');
    assert.equal(keybindCloseHit.radius, '20px', 'The keyboard shortcuts Glisse X has the native 40px Glisse hit target.');
    assert.ok(keybindCloseHit.rightInset >= 0 && keybindCloseHit.rightInset <= 12, 'The keyboard shortcuts Glisse X sits at the far corner.');
    await keybindClose.click();
    await page.waitForTimeout(1200);
    assert.equal(await page.locator('#keybinds-dialog[open]').count(), 0, 'The Glisse modal close button closes through the compatibility controller.');

    await page.locator('#help-button').click();
    await page.locator('.lg-menu-card').getByText('Dev Guide').click();
    await page.waitForSelector('#documentation-dialog[open]');
    await page.waitForSelector('#documentation-article', { state: 'attached' });
    await page.waitForFunction(() => {
      const area = document.querySelector('#documentation-dialog .lg-modal-scroll');
      const scroller = area?.querySelector(':scope > .lg-scroller');
      return Boolean(area?.dataset.soften && scroller && getComputedStyle(scroller).display !== 'none');
    });
    const guideClose = page.locator('#documentation-dialog .lg-sheet-close');
    await guideClose.waitFor({ state: 'visible' });
    const guideCloseHit = await guideClose.evaluate(button => {
      const rect = button.getBoundingClientRect();
      const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return top === button || button.contains(top);
    });
    assert.equal(guideCloseHit, true, 'The Developer Guide native close button is not covered by its title band.');
    const guideScroll = await page.evaluate(() => {
      const dialog = document.getElementById('documentation-dialog');
      const bar = dialog.querySelector('.lg-modal-bar').getBoundingClientRect();
      const scroller = dialog.querySelector('.lg-modal-scroll > .lg-scroller');
      const bounds = scroller.getBoundingClientRect();
      return {
        topDelta: Math.abs(bounds.top - bar.bottom),
        opacity: Number(getComputedStyle(scroller).opacity),
        standardWidth: getComputedStyle(scroller).scrollbarWidth,
        standardColor: getComputedStyle(scroller).scrollbarColor,
      };
    });
    assert.deepEqual(guideScroll, {
      topDelta: 0,
      opacity: 0,
      standardWidth: 'auto',
      standardColor: 'auto',
    }, 'The modal Glisse scroller starts below the fixed header, fades at rest, and uses the custom WebKit scrollbar rather than standard arrow buttons.');
    await page.evaluate(() => { document.querySelector('#documentation-dialog .lg-modal-body').scrollTop = 300; });
    await page.waitForFunction(() => {
      const scroller = document.querySelector('#documentation-dialog .lg-modal-scroll > .lg-scroller');
      return scroller?.classList.contains('is-scrolling') && Number(getComputedStyle(scroller).opacity) > 0;
    });
    await guideClose.click();
    await page.waitForFunction(() => !document.getElementById('documentation-dialog').open);

    await page.locator('#advanced-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button', { hasText: 'Experiments' }).click();
    await page.evaluate(() => {
      const button = document.querySelector('[aria-label="Liquid Glass Glisse UI help"]');
      const row = button.closest('.settings-row');
      window.__liquidHintPropagation = { click: 0, pointerdown: 0 };
      row.addEventListener('click', () => window.__liquidHintPropagation.click += 1);
      row.addEventListener('pointerdown', () => window.__liquidHintPropagation.pointerdown += 1);
    });
    await page.getByRole('button', { name: 'Liquid Glass Glisse UI help' }).click();
    await page.waitForSelector('.lg-sheet[open]');
    const hintActivation = await page.evaluate(() => ({
      propagation: window.__liquidHintPropagation,
      selectExpanded: document.getElementById('liquid-glass-experiment').getAttribute('aria-expanded'),
    }));
    assert.deepEqual(hintActivation, {
      propagation: { click: 0, pointerdown: 0 },
      selectExpanded: 'false',
    }, 'Clicking an attached Liquid Glass hint does not propagate into or activate its control.');
    await page.waitForFunction(() => {
      const button = document.querySelector('[aria-label="Liquid Glass Glisse UI help"]');
      const icon = button?.querySelector('svg');
      if (!button || !icon || button.hasAttribute('data-pressed')) return false;
      const layoutWidth = Number.parseFloat(getComputedStyle(icon).width);
      return Math.abs(icon.getBoundingClientRect().width - layoutWidth) <= 0.05;
    });
    const hintSheet = await page.evaluate(() => {
      const text = document.querySelector('.lg-sheet[open] .liquid-hint-text');
      const button = document.querySelector('[aria-label="Liquid Glass Glisse UI help"]');
      const buttonBounds = button?.getBoundingClientRect();
      const iconBounds = button?.querySelector('svg')?.getBoundingClientRect();
      return {
        title: document.querySelector('.lg-sheet[open] .lg-sheet-title')?.textContent,
        align: text ? getComputedStyle(text).textAlign : '',
        text: text?.textContent || '',
        closeVisible: document.querySelector('.lg-sheet[open] .lg-sheet-close')?.getClientRects().length > 0,
        iconWidth: iconBounds?.width,
        iconCentered: buttonBounds && iconBounds ? Math.abs((iconBounds.x + iconBounds.width / 2) - (buttonBounds.x + buttonBounds.width / 2)) : null,
      };
    });
    assert.equal(hintSheet.title, 'Liquid Glass Glisse UI', 'Hover help is titled by its setting in the Glisse sheet.');
    assert.equal(hintSheet.align, 'center', 'Glisse help sheet copy is centered.');
    assert.ok(hintSheet.text.includes('experimental Liquid Glass UI'), 'The Glisse sheet contains the former hover tooltip text.');
    assert.equal(hintSheet.closeVisible, true, 'The Glisse sheet exposes its native close button.');
    assert.ok(Math.abs(hintSheet.iconWidth - 20) <= 0.3, 'Liquid help glyphs use the larger icon size.');
    assert.ok(Math.abs(hintSheet.iconCentered) <= 0.3, 'Liquid help glyphs remain centered rather than flickering sideways.');
    await page.locator('.lg-sheet[open] .lg-sheet-close').click();
    await page.waitForFunction(() => !document.querySelector('.lg-sheet[open]'));

    await page.locator('#codex-nav').click();
    await page.waitForSelector('[aria-label="Enable AGENTS.md page help"]');
    await page.waitForFunction(() => document.getElementById('enable-agents-guide')?.getAttribute('aria-checked') === 'true');
    await page.waitForFunction(() => document.querySelector('.integration-status-connected') != null);
    const liquidIntegration = await page.evaluate(() => {
      const row = document.querySelector('.integration-status-check');
      return {
        classes: row?.className || '',
        text: row?.textContent || '',
        display: row ? getComputedStyle(row).display : '',
      };
    });
    assert.equal(liquidIntegration.classes, 'settings-row integration-status-check', 'Liquid Glass leaves the reusable integration status row unchanged.');
    assert.match(liquidIntegration.text, /0\.3\.15 → 1\.4\.0·Connected/);
    assert.equal(liquidIntegration.display, 'flex');
    const attachedSwitchBefore = await page.evaluate(() => {
      const hint = document.querySelector('[aria-label="Enable AGENTS.md page help"]');
      const control = document.getElementById('enable-agents-guide');
      return {
        labelWrapper: hint.closest('label')?.tagName || null,
        compactWrapper: hint.closest('.compact-switch-row') != null,
        checked: control.getAttribute('aria-checked'),
      };
    });
    assert.equal(attachedSwitchBefore.labelWrapper, null, 'Liquid Glass switches do not nest hint buttons inside a label activation target.');
    assert.equal(attachedSwitchBefore.compactWrapper, false, 'Attached hint buttons are outside the switch activation row.');
    await page.getByRole('button', { name: 'Enable AGENTS.md page help' }).click();
    await page.waitForSelector('.lg-sheet[open]');
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(() => document.getElementById('enable-agents-guide').getAttribute('aria-checked')), attachedSwitchBefore.checked,
      'Clicking the attached AGENTS.md hint does not toggle its switch.');
    await page.locator('.lg-sheet[open] .lg-sheet-close').click();
    await page.waitForFunction(() => !document.querySelector('.lg-sheet[open]'));
    await page.locator('#enable-agents-guide').click();
    await page.waitForFunction(() => document.getElementById('enable-agents-guide').getAttribute('aria-checked') === 'false');
    await page.locator('#enable-agents-guide').click();
    await page.waitForFunction(() => document.getElementById('enable-agents-guide').getAttribute('aria-checked') === 'true');

    await page.locator('#advanced-nav').click();
    await page.locator('.lg-sidebar-menu-sub-button', { hasText: 'Experiments' }).click();
    await page.locator('#liquid-glass-experiment').click();
    await page.locator('.lg-combobox-option').filter({ hasText: 'Disabled' }).click();
    const toolbarRestart = page.locator('.liquid-settings-toolbar #restart-button');
    await toolbarRestart.waitFor({ state: 'visible' });
    const restartToolbarGeometry = await toolbarRestart.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      const icon = button.querySelector('svg').getBoundingClientRect();
      return {
        width: bounds.width,
        height: bounds.height,
        radius: getComputedStyle(button).borderRadius,
        iconWidth: icon.width,
        iconHeight: icon.height,
        iconCenterDx: icon.x + icon.width / 2 - (bounds.x + bounds.width / 2),
        iconCenterDy: icon.y + icon.height / 2 - (bounds.y + bounds.height / 2),
      };
    });
    assert.deepEqual(restartToolbarGeometry, {
      width: 36, height: 36, radius: '18px', iconWidth: 20, iconHeight: 20, iconCenterDx: 0, iconCenterDy: 0,
    }, 'The Restart control is a native centered Glisse toolbar button.');
    await toolbarRestart.click();
    await page.waitForSelector('#restart-confirmation-dialog[open]');
    const restartClose = page.locator('#restart-confirmation-dialog .lg-sheet-close');
    await restartClose.waitFor({ state: 'visible' });
    const restartCloseHit = await restartClose.evaluate(button => {
      const rect = button.getBoundingClientRect();
      const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const card = button.closest('.lg-modal-card, .lg-dialog-card').getBoundingClientRect();
      return {
        receivesPointer: top === button || button.contains(top),
        rightInset: card.right - rect.right,
        legacyCloseDisplay: getComputedStyle(document.getElementById('restart-confirmation-close')).display,
        legacyTitleDisplay: getComputedStyle(document.getElementById('restart-confirmation-title')).display,
        radius: getComputedStyle(button).borderRadius,
      };
    });
    assert.equal(restartCloseHit.receivesPointer, true, 'Restart confirmation uses a clickable native Glisse Modal X.');
    assert.ok(restartCloseHit.rightInset >= 0 && restartCloseHit.rightInset <= 12, 'Restart confirmation X sits at the modal far corner.');
    assert.equal(restartCloseHit.legacyCloseDisplay, 'none', 'The legacy left-side X is hidden in the experiment.');
    assert.equal(restartCloseHit.legacyTitleDisplay, 'none', 'The legacy body heading does not duplicate the Glisse Modal title.');
    assert.equal(restartCloseHit.radius, '20px', 'Restart confirmation X uses the native 40px Glisse shape.');
    await restartClose.click();
    await page.waitForFunction(() => document.getElementById('restart-confirmation-backdrop').hidden);

    assert.deepEqual(errors.filter(error => !error.includes('Permissions policy violation')), []);
  } finally {
    await browser.close();
  }
});
