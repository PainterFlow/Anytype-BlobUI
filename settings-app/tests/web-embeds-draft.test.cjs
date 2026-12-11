const { test } = require('node:test');
const assert = require('node:assert/strict');

const savedIntegration = {
  providers: [
    { id: 'github-issues', enabled: true, options: { hoverPopup: true } },
  ],
};

async function fixture() {
  const { createWebEmbedsDraft } = await import('../ui/web-embeds-draft.js');
  const draft = createWebEmbedsDraft(), calls = [];
  draft.init({ onChange() {}, async invoke(command, args) {
    calls.push({ command, args });
    if (command === 'web_embeds_status') return JSON.parse(JSON.stringify(savedIntegration));
    if (command === 'configure_web_embeds') return { providers: args.settings.providers };
    return {};
  } });
  await draft.load();
  draft.setLocked(false);
  calls.length = 0;
  return { draft, calls };
}

test('provider edits stay drafts across reload and Undo restores saved values', async () => {
  const { draft, calls } = await fixture();
  draft.changeProvider('github-issues', { enabled: false });
  assert.equal(calls.length, 0);
  await draft.load();
  assert.equal(draft.provider('github-issues').enabled, false);
  assert.equal(draft.isDirty(), true);
  draft.discard();
  assert.equal(draft.provider('github-issues').enabled, true);
  assert.equal(draft.isDirty(), false);
});

test('options edits are tracked as dirty state', async () => {
  const { draft } = await fixture();
  assert.equal(draft.isDirty(), false);
  draft.changeProvider('github-issues', { options: { hoverPopup: false } });
  assert.equal(draft.isDirty(), true);
  assert.equal(draft.provider('github-issues').options.hoverPopup, false);
  draft.discard();
  assert.equal(draft.provider('github-issues').options.hoverPopup, true);
  assert.equal(draft.isDirty(), false);
});

test('save persists provider states and resets the baseline', async () => {
  const { draft, calls } = await fixture();
  draft.changeProvider('github-issues', { enabled: false, options: { hoverPopup: false } });
  await draft.save();
  assert.deepEqual(calls, [
    { command: 'configure_web_embeds', args: { settings: { providers: [
      { id: 'github-issues', enabled: false, options: { hoverPopup: false } },
    ] } } },
    { command: 'refresh_web_embeds', args: undefined },
  ]);
  assert.equal(draft.isDirty(), false);
});

test('edits are rejected while the settings are locked', async () => {
  const { draft } = await fixture();
  draft.setLocked(true);
  draft.changeProvider('github-issues', { enabled: false });
  assert.equal(draft.provider('github-issues').enabled, true);
  assert.equal(draft.isDirty(), false);
});

test('unknown providers ride along untouched for forward compatibility', async () => {
  const { createWebEmbedsDraft } = await import('../ui/web-embeds-draft.js');
  const draft = createWebEmbedsDraft(), calls = [];
  draft.init({ onChange() {}, async invoke(command, args) {
    calls.push({ command, args });
    if (command === 'web_embeds_status') return {
      providers: [
        { id: 'github-issues', enabled: true, options: { hoverPopup: true } },
        { id: 'future-provider', enabled: false, options: { future: true } },
      ],
    };
    if (command === 'configure_web_embeds') return { providers: args.settings.providers };
    return {};
  } });
  await draft.load();
  draft.setLocked(false);
  draft.changeProvider('github-issues', { enabled: false });
  await draft.save();
  const saved = calls.find(call => call.command === 'configure_web_embeds');
  const future = saved.args.settings.providers.find(provider => provider.id === 'future-provider');
  assert.deepEqual(future, { id: 'future-provider', enabled: false, options: { future: true } });
});
