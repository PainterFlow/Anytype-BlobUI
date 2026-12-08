const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const workspace = path.resolve(__dirname, '..', '..');
const source = fs.readFileSync(path.join(workspace, 'browser-extension/src/background.js'), 'utf8');

function harness({ tree = [], hostResponses = {} } = {}) {
  const bookmarkCalls = [];
  const nativeMessages = [];
  const storage = {};
  const bookmarkApi = {
    getTree(callback) { callback(JSON.parse(JSON.stringify(tree))); },
    create(details, callback) { bookmarkCalls.push({ method: 'create', details }); callback({ id: 'created-id', ...details }); },
    update(id, details, callback) { bookmarkCalls.push({ method: 'update', id, details }); callback({ id, ...details }); },
    remove(id, callback) { bookmarkCalls.push({ method: 'remove', id }); callback(); },
    onCreated: { addListener() {} },
    onChanged: { addListener() {} },
    onRemoved: { addListener() {} },
    onMoved: { addListener() {} },
    onImportEnded: { addListener() {} },
  };
  const chrome = {
    bookmarks: bookmarkApi,
    alarms: { create() {}, onAlarm: { addListener() {} } },
    storage: {
      local: {
        get(key, callback) { callback({ [key]: storage[key] }); },
        set(value, callback) { Object.assign(storage, value); if (callback) callback(); },
      },
    },
    runtime: {
      lastError: null,
      getManifest: () => ({ version: '1.1.4' }),
      onStartup: { addListener() {} },
      onMessage: { addListener() {} },
      sendNativeMessage(host, message, callback) {
        nativeMessages.push(message);
        const responder = hostResponses[message.command];
        callback(typeof responder === 'function' ? responder(message) : { ok: true });
      },
    },
  };
  const context = {
    chrome,
    navigator: { userAgent: 'Mozilla/5.0 Chrome/120' },
    crypto: require('node:crypto').webcrypto,
    URL,
    Set,
    JSON,
    String,
    Array,
    Object,
    Promise,
    Uint8Array,
    Error,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { bookmarkCalls, nativeMessages, storage };
}

async function flush(times = 15) {
  for (let index = 0; index < times; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

function createMutationHost(url, title = 'Anytype copy') {
  return {
    sync_bookmarks: () => ({
      ok: true,
      spaceId: 'space',
      linkedBrowserIds: [],
      browserChanges: [{ key: 'mutation-1', operation: 'create', browserId: null, title, url }],
    }),
    complete_bookmark_sync: () => ({ ok: true }),
  };
}

test('browser creation does not adopt a bookmark whose only difference is meaningful query parameters', async () => {
  const { bookmarkCalls } = harness({
    tree: [{ id: 'root', children: [{ id: 'b1', title: 'Mine', url: 'https://example.test/item?id=100' }] }],
    hostResponses: createMutationHost('https://example.test/item?id=200'),
  });
  await flush();
  const updates = bookmarkCalls.filter(call => call.method === 'update');
  const creates = bookmarkCalls.filter(call => call.method === 'create');
  assert.equal(updates.length, 0, 'a different ?id= page must never overwrite the existing browser bookmark');
  assert.equal(creates.length, 1, 'the distinct page must be created as a new bookmark');
  assert.equal(creates[0].details.url, 'https://example.test/item?id=200');
});

test('browser creation still adopts a unique unlinked copy differing only by tracking parameters', async () => {
  const { bookmarkCalls } = harness({
    tree: [{ id: 'root', children: [{ id: 'b1', title: 'Mine', url: 'https://example.test/item?id=200&utm_source=feed' }] }],
    hostResponses: createMutationHost('https://example.test/item?id=200'),
  });
  await flush();
  const creates = bookmarkCalls.filter(call => call.method === 'create');
  const updates = bookmarkCalls.filter(call => call.method === 'update');
  assert.equal(creates.length, 0, 'tracking-only variants of the same page must not duplicate the bookmark');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'b1');
});
