const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadSettings, openFormulas } = require('./frontend-fixture.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = path.resolve(__dirname, '../..');
const root = path.join(workspace, '.test-run/kanban-live');
const executablePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('calculator modal, fraction editing, view filters, persistence, and recovery', async () => {
  fs.mkdirSync(path.join(root, 'temp'), { recursive: true });
  process.env.TEMP = process.env.TMP = path.join(root, 'temp');
  const browser = await chromium.launch({ executablePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  const page = await browser.newPage({ viewport: { width: 1050, height: 1000 }, colorScheme: 'dark' });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const configuration = () => JSON.parse(sessionStorage.getItem('kanban-config') || '{"version":2,"display":"balanced","definitions":[]}');
    const target = viewId => ({ spaceId: viewId === 'view-b' ? 'spc002' : 'spc001', objectId: 'object-a', blockId: 'board', viewId });
    window.__calls = []; window.__saves = [];
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      window.__calls.push(command);
      if (command === 'get_app_state') return { ready: true, theme: document.documentElement.dataset.theme || 'dark', onboardingComplete: true, settings: {}, hasSavedApiKey: true };
      if (command === 'reload_custom_themes') return { cssRebuilt: true, state: {
        theme: 'dark', themeCss: '', previewTheme: 'dark', themeDiagnostics: [], customThemes: [], themeDirectory: 'Settings/themes/built-in-themes',
      } };
      if (command === 'load_kanban_formulas') return { configuration: configuration(), calculatedAt: sessionStorage.getItem('calculated-at') };
      if (command === 'discover_kanban_views') {
        return { views: ['view-a', 'view-b'].filter(id => !window.__hideView || id !== 'view-a').map(viewId => ({
          target: target(viewId), name: 'Board', space: 'Work', source: viewId === 'view-b' ? 'Tasks' : 'Launch plan',
          sourceSignature: viewId === 'view-b' ? 'source-signature-b' : 'source-signature-a',
          kind: viewId === 'view-b' ? 'Query' : 'Collection',
          properties: window.__hideProperty ? [] : window.__propertyList && viewId === 'view-a' ? window.__propertyList : viewId === 'view-b'
            ? [{ key: 'notes', name: 'Notes', format: 'text' }, { key: 'due-date', name: 'Due date', format: 'date' }]
            : [
              { key: 'estimate', name: 'Estimate', format: 'number' },
              { key: 'notes', name: 'Notes', format: 'text' },
              { key: 'due-date', name: 'Due date', format: 'date' },
            ], unsupported: window.__unsupportedView && viewId === 'view-a' ? 'Multi-select grouping is not supported.' : null,
        })).flatMap(view=>view.target.viewId === "view-a" ? [view,{...view,target:{...view.target,blockId:"inline-copy"},kind:"Inline / type view"}] : [view]), warning: null };
      }
      if (command === 'evaluate_kanban_formula') throw Error('Calculator edits must not evaluate on every key.');
      if (command === 'save_kanban_formulas') {
        if (window.__failSave) throw Error('The board is unavailable.');
        window.__saves.push(args.configuration); sessionStorage.setItem('kanban-config', JSON.stringify(args.configuration));
        sessionStorage.setItem('calculated-at', '2026-10-23T12:00:00Z');
        return { calculatedAt: '2026-10-23T12:00:00Z', categories: 4, info: ['Date comparison also matches objects without a due date.', 'The default stored view was applied.', 'A transparent container was lifted.'] };
      }
      if (command === 'get_calendar_api_availability') return 'available';
      if (command === 'save_settings') return { calendarStatus: 'disabled' };
      return null;
    } } };
  });
  const modal=page.locator('#formula-calculator-dialog');
  const key=name=>modal.getByRole('button',{name,exact:true});
  const open=async()=>{await page.locator('.formula-view-row').filter({hasText:'Launch plan'}).click();await modal.waitFor({state:'visible'});};
  const close=async()=>{await key('Save calculation').click();await modal.waitFor({state:'hidden'});};
  const read=()=>page.evaluate(()=>window.BlobUI.FormulaPage.read());
  try {
    await loadSettings(page);
    await page.waitForFunction(()=>window.appReady);
    await page.waitForFunction(()=>document.querySelector('#status-message').textContent.includes('Settings loaded from this device.'));
    await page.waitForFunction(()=>window.__calls.includes('discover_kanban_views'));
    await page.locator('.formula-view-row').first().waitFor({state:'attached'});
    assert.equal(await page.locator('#kanban-views-panel-1').isVisible(),false,'Startup discovery runs before opening the calculation tab.');
    const initialDiscoveries=await page.evaluate(()=>window.__calls.filter(c=>c==='discover_kanban_views').length);
    await page.evaluate(()=>{
      window.BlobUI.FormulaPage.setLocked(true,false);
      window.BlobUI.FormulaPage.reload();
      queueMicrotask(()=>window.BlobUI.FormulaPage.setLocked(false,false));
    });
    await page.waitForFunction(n=>window.__calls.filter(c=>c==='discover_kanban_views').length>n,initialDiscoveries);
    await page.waitForFunction(()=>!document.getElementById('formula-reload').disabled);
    assert.equal(await page.evaluate(()=>window.__calls.filter(c=>c==='discover_kanban_views').length),initialDiscoveries+1,'A reload queued while locked flushes once when an immediate unlock happens.');
    assert.equal(await page.locator('#kanban-views-panel-1').isVisible(),false,'Unlock retries queued discovery while the calculation tab is hidden.');
    await openFormulas(page);await page.locator('.formula-view-row').first().waitFor();
    const guideTrigger=page.getByRole('button',{name:'Kanban calculations help',exact:true});
    assert.equal(await guideTrigger.getAttribute('aria-haspopup'),'dialog');
    assert.equal(await guideTrigger.getAttribute('aria-controls'),'kanban-calc-guide-dialog');
    await guideTrigger.click();
    const guideDialog=page.locator('#kanban-calc-guide-dialog');
    await guideDialog.waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('#kanban-calc-guide-dialog .markdown-content')?.textContent.includes('Create a calculation'));
    const guideText=await guideDialog.locator('.markdown-content').textContent();
    for (const expected of ['\\property{"Estimate"}{"sum"}','\\sqrt[degree]{body}','$configure-kanban-calculations']) {
      assert.ok(guideText.includes(expected),`The Kanban calculation guide includes ${expected}.`);
    }
    assert.equal(await guideDialog.locator('a[href="https://katex.org/docs/supported.html"]').count(),1);
    const guideTable=await page.evaluate(()=>{
      const dialog=document.getElementById('kanban-calc-guide-dialog');
      const content=dialog.querySelector('.markdown-content');
      const table=content.querySelector('table');
      const longest=[...table.querySelectorAll('td code')].reduce((a,b)=>b.textContent.length>a.textContent.length?b:a);
      return {dialogOverflow:dialog.scrollWidth-dialog.clientWidth,contentOverflow:content.scrollWidth-content.clientWidth,
        tableRightOverflow:table.getBoundingClientRect().right-content.getBoundingClientRect().right,
        wrappedLines:longest.getClientRects().length};
    });
    assert.ok(guideTable.dialogOverflow<=1,'The guide dialog has no horizontal overflow.');
    assert.ok(guideTable.contentOverflow<=1,'The markdown content does not overflow horizontally.');
    assert.ok(guideTable.tableRightOverflow<=1,'The markdown table stays inside the content width.');
    assert.ok(guideTable.wrappedLines>1,'Long table code wraps across lines instead of widening the table.');
    assert.equal(await page.evaluate(()=>document.getElementById('settings-shell').inert),true);
    await page.keyboard.press('Escape');
    await guideDialog.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>document.getElementById('settings-shell').inert),false);
    assert.equal(await page.locator('.formula-intro,#formula-calculated-at').count(),0);
    assert.equal(await page.locator('.formula-view-row').count(),2);
    const rows=await page.locator('.formula-view-row').evaluateAll(nodes=>nodes.map(n=>({font:getComputedStyle(n.querySelector('.formula-view-name')).fontSize,radius:getComputedStyle(n).borderRadius})));
    assert.equal(rows[0].font,rows[1].font);assert.notEqual(rows[0].radius,'0px');
    assert.equal(await page.locator('.formula-view').first().evaluate(n=>getComputedStyle(n).borderTopWidth),'0px');
    await page.locator('#formula-filter').click();
    await page.locator('#formula-filter-options [data-value="query"]').click();
    assert.equal(await page.locator('#formula-filter').getAttribute('aria-expanded'),'true');
    
    
    assert.equal(await page.locator('.formula-view-row:visible').count(),1);
    await page.locator('#formula-filter-options [data-value="query"]').click();
    await page.keyboard.press('Escape');
    await page.locator('#formula-search-toggle').click();await page.locator('#formula-search').fill('Launch');
    assert.equal(await page.locator('.formula-view-row:visible').count(),1);
    assert.equal(await page.locator('#formula-search').evaluate(n=>getComputedStyle(n).borderTopWidth),'0px');
    await page.locator('#formula-search').fill('');await page.locator('#page-title').click();
    await open();
    assert.equal(await key('Remove calculation').count(),0);
    const source=modal.getByRole('textbox',{name:'LaTeX source'});
    const styles=()=>key('1').evaluate(n=>{const s=getComputedStyle(n);return [s.opacity,s.color,s.backgroundColor,s.cursor,s.borderRadius];});
    const renderedStyles=await styles();
    assert.equal(await modal.locator('.formula-display').getAttribute('aria-readonly'),'true');
    for (const keyName of ['ArrowDown','ArrowUp','Enter',' ']) {
      await key('Insert property').dispatchEvent('keydown',{key:keyName});
      assert.equal(await key('Insert property').getAttribute('aria-expanded'),'false','Rendered keyboard shortcuts keep the property menu closed.');
    }
    await key('1').click();await key('Card count').click();await key('Clear calculation').click();
    await modal.locator('.formula-display').focus();await page.keyboard.type('123+4');await page.keyboard.press('Backspace');
    assert.equal((await read()).definitions.length,0,'Rendered controls and keyboard never mutate the formula.');
    assert.equal(await modal.locator('.formula-display').evaluate(n=>getComputedStyle(n).cursor),'default');
    assert.equal(await modal.locator('.formula-display .formula-caret:visible').count(),0);
    const renderedBox=await modal.locator('.formula-display-slot').boundingBox();
    await key('Show LaTeX').click();
    assert.deepEqual(await styles(),renderedStyles,'Keypad appearance stays identical in either mode.');
    const sourceBox=await modal.locator('.formula-display-slot').boundingBox();
    assert.ok(Math.abs(sourceBox.height-renderedBox.height)<0.5);
    assert.equal(await key('Math').getAttribute('aria-pressed'),'true');
    await source.fill('true ? 10 : 0');await source.evaluate(n=>n.setSelectionRange(7,9));
    await key('Logic').click();
    assert.equal(await key('Logic').getAttribute('aria-pressed'),'true');
    assert.deepEqual(await source.evaluate(n=>[n.selectionStart,n.selectionEnd]),[7,9]);
    await key('False').click();assert.equal(await source.inputValue(),'true ? false : 0');
    await source.fill('1 < 2 && !false ? true : false');await key('Show rendered').click();
    assert.match(await modal.locator('.formula-display').innerText(),/True/);
    const booleanDraft=await read();await key('True').click();assert.deepEqual(await read(),booleanDraft);
    await page.screenshot({path:path.join(root,'calculator-logic-dark.png')});
    await page.setViewportSize({width:480,height:700});
    await page.screenshot({path:path.join(root,'calculator-logic-dark-narrow.png')});
    assert.ok(await modal.evaluate(n=>n.getBoundingClientRect().bottom <= innerHeight));
    await page.setViewportSize({width:1050,height:1000});
    await page.evaluate(()=>document.documentElement.dataset.theme='dark');
    await key('Show LaTeX').click();await key('Math').click();
    await source.fill('12');await source.evaluate(n=>n.setSelectionRange(1,2));await key('3').click();
    assert.equal(await source.inputValue(),'13');
    await source.fill('\\frac{1}{'.replaceAll('\\\\','\\'));
    await source.evaluate(n=>n.setSelectionRange(0,0));await key('2').click();
    assert.equal(await source.inputValue(),'2\\frac{1}{'.replaceAll('\\\\','\\'),'Keypad preserves incomplete source.');
    await key('Clear calculation').click();assert.equal(await source.inputValue(),'');assert.equal((await read()).definitions.length,0);
    await key('Insert property').click();
    assert.deepEqual(await page.locator('#formula-property-options [role="option"] .kanban-option-label').allTextContents(),['Estimate']);
    await page.getByRole('option',{name:'Estimate',exact:true}).click();
    assert.equal(await source.inputValue(),'','A property requires an explicit aggregation choice.');
    await page.getByRole('option',{name:'Average',exact:true}).click();
    assert.equal(await source.inputValue(),'\\property{"Estimate"}{"average"}'.replaceAll('\\\\','\\'));
    assert.equal((await read()).definitions[0].tokens[0].operation,'average');
    await source.fill('12');await source.evaluate(n=>n.setSelectionRange(1,1));await key('Card count').click();
    assert.equal(await source.inputValue(),'1*\\count*2'.replaceAll('\\\\','\\'));
    await source.fill('\\frac{8}{2}+{3}^{2}'.replaceAll('\\\\','\\'));
    const valid=await read();await key('Show rendered').click();
    assert.ok(await modal.locator('mfrac').count()>0);assert.ok(await modal.locator('msup').count()>0);
    for (const name of ['1','Backspace','Clear calculation','Card count','Square root','Nth root','Fraction','Change sign']) await key(name).click();
    await key('Insert property').click();
    await page.waitForFunction(() => document.querySelector('.formula-property-picker .kanban-select-trigger')?.getAttribute('aria-expanded') === 'true');
    await page.keyboard.press('Escape');await key('Show rendered').click();
    await modal.locator('.formula-display').focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('Delete');
    await modal.locator('.formula-display').dispatchEvent('paste');
    assert.deepEqual(await read(),valid,'Every rendered mutation path leaves the draft unchanged.');
    await key('Show LaTeX').click();assert.equal(await source.inputValue(),'\\frac{8}{2}+{3}^{2}'.replaceAll('\\\\','\\'));
    await source.fill('\\frac{1}{'.replaceAll('\\\\','\\'));
    await key('Show rendered').click();await key('Clear calculation').click();await key('Show LaTeX').click();
    assert.equal(await source.inputValue(),'\\frac{1}{'.replaceAll('\\\\','\\'),'Rendered C preserves invalid source.');
    await key('Clear calculation').click();assert.equal(await source.inputValue(),'');
    await source.fill('4');await close();assert.equal(await page.evaluate(()=>window.__saves.length),0);
    await page.locator('#save-button').click();await page.waitForFunction(()=>window.__saves.length===1);
    await open();await source.fill('4+2');await close();
    await page.evaluate(()=>window.__failSave=true);await page.locator('#save-button').click();
    await page.locator('#formula-storage-message').filter({hasText:/pending edits/}).waitFor();
    assert.equal(await page.evaluate(()=>window.__saves.length),1);
    await page.evaluate(()=>window.__failSave=false);await page.locator('#save-button').click();await page.waitForFunction(()=>window.__saves.length===2);
    await open();await source.fill('99');await close();await page.evaluate(()=>window.BlobUI.discardChanges());
    assert.equal((await read()).definitions[0].tokens[0].value,'4');
    assert.equal(await page.evaluate(()=>window.__calls.includes('evaluate_kanban_formula')),false);
    await open();await key('Show LaTeX').click();await source.fill('\\sqrt[3]{8}'.replaceAll('\\\\','\\'));await key('Show rendered').click();
    await page.screenshot({path:path.join(root,'calculator-modal-dark.png')});
    for(const size of [{width:800,height:740},{width:640,height:600}]){
      await page.setViewportSize(size);const bounds=await modal.boundingBox();assert.ok(bounds.y>=0&&bounds.y+bounds.height<=size.height);
      assert.equal(await modal.evaluate(n=>n.scrollHeight<=n.clientHeight),true);
    }
    await page.screenshot({path:path.join(root,'calculator-modal-dark-narrow.png')});
    await close();
    await page.setViewportSize({width:1050,height:1000});
    await page.locator('.formula-view-row').filter({hasText:'Tasks'}).click();await modal.waitFor({state:'visible'});
    await key('Show LaTeX').click();await key('Insert property').click();
    assert.equal(await page.locator('#formula-property-options [role="option"]').count(),0);
    assert.equal(await page.locator('#formula-property-options [role="status"]').innerText(),'No number or boolean properties in this view');
    await close();
    await page.evaluate(()=>{window.__propertyList=[{key:'dup-a',name:'Estimate',format:'checkbox'},{key:'dup-z',name:'Estimate',format:'number'},{key:'done',name:'Done',format:'boolean'}];});
    const beforeProperties=await page.evaluate(()=>window.__calls.filter(c=>c==='discover_kanban_views').length);
    await page.locator('#formula-reload').click();await page.waitForFunction(n=>window.__calls.filter(c=>c==='discover_kanban_views').length>n,beforeProperties);
    await open();await key('Show LaTeX').click();await key('Clear calculation').click();await key('Insert property').click();
    assert.deepEqual(await page.locator('#formula-property-options [role="option"] .kanban-option-label').allTextContents(),['Estimate #1','Estimate #2','Done']);
    assert.equal(await page.locator('#formula-property-options .kanban-select-option-description').count(),0);
    await page.locator('#formula-property-options [role="option"]').nth(1).click();await page.getByRole('option',{name:'Median',exact:true}).click();
    const duplicateToken=(await read()).definitions[0].tokens[0];assert.equal(duplicateToken.property,'dup-z');assert.equal(duplicateToken.operation,'median');
    const perCardPrefix='\\property{"Estimate"}#2{"sum"}{';
    await source.fill(perCardPrefix+'}');
    await source.evaluate((node,position)=>node.setSelectionRange(position,position),perCardPrefix.length);
    await key('Insert property').click();await page.getByRole('option',{name:'Done',exact:true}).click();
    assert.equal(await source.inputValue(),perCardPrefix+'\\property{"Done"}}','An empty per-card expression inserts a bare property without aggregation.');
    assert.equal(await key('Insert property').getAttribute('aria-expanded'),'false');
    assert.deepEqual((await read()).definitions[0].tokens[0].calculation,[{kind:'property',property:'done'}]);
    const nested=perCardPrefix+'\\property{"Estimate"}#2 * \\property{"Done"} + \\property{"Estimate"}#1{"maximum"}}';
    await source.fill(nested);
    const nestedState=await read();
    await key('Show rendered').click();await key('1').click();await key('Clear calculation').click();await key('Card count').click();
    assert.deepEqual(await read(),nestedState,'A rendered per-card formula remains read only.');
    assert.ok(await modal.locator('math').count()>0);
    await key('Show LaTeX').click();assert.equal(await source.inputValue(),nested);
    await close();await open();assert.equal(await source.inputValue(),nested,'Closing and reopening retains the custom source.');
    await close();
    await page.locator('#save-button').click();await page.waitForFunction(()=>window.__saves.length===3);
    assert.deepEqual(await page.evaluate(()=>window.__saves.at(-1).definitions[0].tokens),nestedState.definitions[0].tokens);
    await open();
    await source.fill(perCardPrefix+'1+');
    await key('Insert property').click();await page.getByRole('option',{name:'Done',exact:true}).click();
    assert.equal(await source.inputValue(),perCardPrefix+'1+\\property{"Done"}','Incomplete per-card source retains its text and scope.');
    await source.fill(nested);
    const replacementStart=nested.indexOf('\\property{"Done"}');
    await source.evaluate((node,range)=>node.setSelectionRange(...range),[replacementStart,replacementStart+'\\property{"Done"}'.length]);
    await key('Insert property').click();await page.locator('#formula-property-options [role="option"]').nth(0).click();
    assert.equal(await source.inputValue(),nested.replace('\\property{"Done"}','\\property{"Estimate"}#1'),'A selected nested property is replaced without changing the surrounding calculation.');
    await close();
    await page.evaluate(()=>{window.__propertyList=[{key:'price',name:'Price {net}',format:'number'},{key:'quantity',name:'Quantity',format:'number'}];});
    await page.locator('#formula-reload').click();
    await page.waitForFunction(()=>document.querySelector('#formula-reload').disabled===false);
    await open();
    assert.match(await modal.locator('#formula-calculator-status').innerText(),/unavailable/);
    const quotedPrefix='\\property{"Price {net}"}{"sum"}{\\property{"Price {net}"}';
    await source.fill(quotedPrefix+'}');
    await source.evaluate((node,position)=>node.setSelectionRange(position,position),quotedPrefix.length);
    await key('Insert property').click();await page.getByRole('option',{name:'Quantity',exact:true}).click();
    assert.equal(await source.inputValue(),quotedPrefix+'*\\property{"Quantity"}}','Quoted braces do not hide a nested property boundary or its per-card scope.');
    await close();
    await open();
    assert.equal(await key('Math').getAttribute('aria-pressed'),'true','Reopening resets keypad mode.');
    await source.fill('true ? 1 < 2 : false');
    await close();
    const savedCount=await page.evaluate(()=>window.__saves.length);
    await page.evaluate(()=>window.__failSave=true);await page.locator('#save-button').click();
    await page.locator('#formula-storage-message').filter({hasText:/pending edits/}).waitFor();
    assert.equal(await page.evaluate(()=>window.__saves.length),savedCount);
    await page.evaluate(()=>window.__failSave=false);await page.locator('#save-button').click();
    await page.waitForFunction(count=>window.__saves.length===count+1,savedCount);
    assert.equal(await page.locator('#log-entries .log-entry.info').filter({hasText:'Anytype API. Date comparison'}).count() > 0, true, 'Nonblocking API notices are logged at info level after successful publication.');
    assert.equal(await page.locator('#log-entries .log-entry.warning').filter({hasText:'Date comparison'}).count(), 0);
    for (const notice of ['The default stored view was applied.', 'A transparent container was lifted.']) {
      assert.equal(await page.locator('#log-entries .log-entry.info').filter({hasText:notice}).count() > 0, true);
      assert.equal(await page.locator('#log-entries .log-entry.warning, #log-entries .log-entry.error').filter({hasText:notice}).count(), 0);
    }
    assert.equal(await page.evaluate(()=>window.__saves.at(-1).definitions[0].tokens[0].value),true);
    await open();assert.equal(await source.inputValue(),'true ? 1 < 2 : false');await close();
    const baseline = await read();
    await page.evaluate(() => { window.__unsupportedView = true; });
    await page.locator('#formula-reload').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#log-entries .log-entry.info')].some(row => row.textContent.includes('Skipped Kanban view') && row.textContent.includes('Multi-select grouping')));
    await page.waitForFunction(() => !document.getElementById('formula-reload').disabled);
    assert.equal(await page.locator('.formula-view-row').filter({hasText:'Launch plan'}).count(), 0);
    assert.equal(await page.locator('.formula-view-warning').count(), 0);
    assert.equal(await page.locator('.formula-view-row').filter({hasText:'Unavailable view'}).count(), 0, 'Hidden saved views must not reappear as unavailable rows.');
    assert.deepEqual(await read(), baseline, 'Filtering unsupported views preserves saved calculations.');
    assert.equal(await page.locator('#log-entries .log-entry.warning').filter({hasText:'Skipped Kanban view'}).count(), 0);
    await page.evaluate(() => { window.__unsupportedView = false; });
    await page.evaluate(() => { window.__hideView = true; });
    await page.locator('#formula-reload').click();
    const unavailable = page.locator('.formula-view-row').filter({ hasText: 'Unavailable view' });
    await unavailable.waitFor();
    await unavailable.click();
    const remove = key('Remove calculation');
    await remove.waitFor();
    await page.evaluate(() => window.BlobUI.FormulaPage.setLocked(true, false));
    await page.waitForFunction(() => document.querySelector('.formula-remove-calculation')?.disabled);
    await page.evaluate(() => window.BlobUI.FormulaPage.setLocked(false, false));
    await remove.click();
    await modal.waitFor({ state: 'hidden' });
    assert.equal((await read()).definitions.length, 0);
    assert.equal(await unavailable.count(), 0);
    assert.equal(await page.evaluate(() => window.BlobUI.FormulaPage.isPersisted()), false);
    await page.evaluate(value => window.BlobUI.FormulaPage.restore(value), baseline);
    await unavailable.click();
    await remove.click();
    await page.locator('#save-button').click();
    await page.waitForFunction(() => window.__saves.at(-1).definitions.length === 0);
    assert.equal(await page.evaluate(() => window.BlobUI.FormulaPage.isPersisted()), true);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

test('saved calculations are not marked unavailable before a successful view discovery', async () => {
  fs.mkdirSync(path.join(root, 'temp'), { recursive: true });
  process.env.TEMP = process.env.TMP = path.join(root, 'temp');
  const browser = await chromium.launch({ executablePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  const page = await browser.newPage({ viewport: { width: 900, height: 800 }, colorScheme: 'dark' });
  await page.addInitScript(() => {
    const target = { spaceId: 'saved-space', objectId: 'saved-object', blockId: 'saved-board', viewId: 'saved-view' };
    const configuration = { version: 2, display: 'balanced', definitions: [{ target, tokens: [{ kind: 'number', value: 7 }] }] };
    window.__savedTarget = target;
    window.__TAURI__ = { core: { invoke: async command => {
      if (command === 'get_app_state') return { ready: true, theme: 'dark', onboardingComplete: true, hasSavedApiKey: false, settings: {} };
      if (command === 'load_kanban_formulas') return { configuration };
      if (command === 'discover_kanban_views') return new Promise((resolve, reject) => { window.__pendingDiscovery = { resolve, reject }; });
      if (command === 'load_calendar_rules') return { version: 1, types: [] };
      if (command === 'get_calendar_api_availability') return 'missing';
      return null;
    } } };
  });
  try {
    await loadSettings(page);
    await page.waitForFunction(() => window.__pendingDiscovery);
    await openFormulas(page);
    const unavailable = page.locator('.formula-view-row').filter({ hasText: 'Unavailable view' });
    assert.equal(await unavailable.count(), 0, 'Pending discovery must not label a saved calculation unavailable.');
    assert.match(await page.locator('.formula-empty-message').textContent(), /Loading Kanban views/);
    await page.evaluate(() => {
      const pending = window.__pendingDiscovery;
      window.__pendingDiscovery = null;
      pending.reject(new Error('Fixture connection unavailable'));
    });
    await page.waitForFunction(() => document.querySelector('#formula-storage-message').textContent.includes('Fixture connection unavailable'));
    assert.equal(await unavailable.count(), 0, 'A failed discovery cannot confirm that the saved view is missing.');
    assert.deepEqual(await page.evaluate(() => window.BlobUI.FormulaPage.read().definitions[0].target), await page.evaluate(() => window.__savedTarget));
  } finally { await browser.close(); }
});

test('native-generated CSS scopes exact view/category IDs and wraps results on narrow headers', async () => {
  const browser = await chromium.launch({ executablePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
  const page = await browser.newPage();
  // Reduced from captured standalone and inline Anytype markup. The root ID
  // belongs to the view drop target inside the block, beside the board content.
  const board = (object, block = 'board', view = 'view-a', inline = false) => `<div class="pageMain"><div id="block-${block}" class="block blockDataview ${inline ? 'isInline' : ''}">${inline ? '<div class="dropTarget" data-root-id="'+object+'">' : ''}<div class="dataviewHead"><div id="views" style="display:none"><div class="dropTarget" data-root-id="${object}"><div id="view-item-${block}-${view}" class="viewItem active"></div></div></div></div><div class="viewContent viewBoard"><div id="columns">${['option-a', 'empty', 'other'].map(id => `<div id="column-${id}" class="column"><div class="head"><div class="sides"><div class="side left"><span>Category</span></div><div class="side right"><button class="more">More</button></div></div></div></div>`).join('')}</div></div>${inline ? '</div>' : ''}</div></div>`;

  try {
    for (const inline of [false, true]) for (const mode of ['balanced', 'spacious']) {
      await page.setContent(`<style>:root{--color-bg-primary:#202020;--color-text-primary:#eee;--color-shape-secondary:#555}body{font:14px sans-serif;color:#eee;background:#171717}.head{width:400px;margin:20px}.sides{display:flex;height:28px}.side.left{flex:1;overflow:hidden}.side.left>span{width:100%}.side.right{display:none}.column:hover .side.right{display:flex}#correct .column{--blobui-kanban-result-opacity:0;--blobui-kanban-motion:60ms}#correct .column:hover>.head{--blobui-kanban-result-opacity:.7}</style><section id="correct">${board('object-a', 'board', 'view-a', inline)}</section><section id="wrong-object">${board('object-b', 'board', 'view-a', inline)}</section><section id="wrong-block">${board('object-a', 'other-board', 'view-a', inline)}</section><section id="wrong-view">${board('object-a', 'board', 'view-b', inline)}</section>`);
      await page.addStyleTag({ content: fs.readFileSync(path.join(root, `${mode}.css`), 'utf8') });
      const correct = page.locator('#correct #column-option-a');
      assert.equal(await correct.locator('.side.right').evaluate(el => getComputedStyle(el).display), 'flex');
      const pseudo = selector => page.locator(selector).evaluate(el => getComputedStyle(el, '::after').content);
      assert.match(await correct.locator('.side.left').evaluate(el => getComputedStyle(el, '::after').content), /12/);
      assert.equal(await correct.locator('.side.left').evaluate(el => getComputedStyle(el, '::before').content), 'none');
      assert.equal(await correct.locator('.side.right').evaluate(el => getComputedStyle(el, '::after').content), 'none');
      for (const scope of ['wrong-object', 'wrong-block', 'wrong-view']) {
        assert.equal(await pseudo('#' + scope + ' #column-option-a .side.left'), 'none');
      }
      assert.equal(await pseudo('#correct #column-other .side.left'), 'none');
      assert.match(await pseudo('#correct #column-empty .side.left'), /No value/);
      if (mode === 'balanced') assert.equal(await correct.locator('.head > .sides').evaluate(el => el.getBoundingClientRect().height), 28);
      await correct.locator('.head').evaluate(el => el.style.width = '80px');
      await page.waitForFunction(() => document.querySelector('#correct #column-option-a .head > .sides').getBoundingClientRect().height > 28);
      const hiddenOpacity = await correct.locator('.side.left').evaluate(el => getComputedStyle(el, '::after').opacity);
      assert.equal(hiddenOpacity, '0');
      await correct.locator('.head').hover();
      await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#correct #column-option-a .side.left'), '::after').opacity) > 0.65);
      await page.mouse.move(1200, 700);
      await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#correct #column-option-a .side.left'), '::after').opacity) < 0.05);
      await page.locator('#correct .viewItem').evaluate(el => el.classList.remove('active'));
      assert.equal(await pseudo('#correct #column-option-a .side.left'), 'none');
    }
  } finally { await browser.close(); }
});
