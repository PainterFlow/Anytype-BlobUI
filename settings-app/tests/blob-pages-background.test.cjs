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

function firefoxHarness({ grants = [], session = {}, local = {}, requests = [], opens = [], desktopEnabled = true, respond } = {}) {
  let installed, started, added, removed, receive;
  const storageArea = data => ({
    get: async key => ({ [key]: data[key] }),
    set: async fields => Object.assign(data, fields),
  });
  const browser = {
    permissions: { getAll: async () => ({ data_collection: grants }), onAdded: { addListener: fn => { added = fn; } },
      onRemoved: { addListener: fn => { removed = fn; } } },
    storage: { local: storageArea(local), session: storageArea(session) },
    runtime: {
      getManifest: () => ({ version: "1.1.7", browser_specific_settings: { gecko: { data_collection_permissions: {} } } }),
      onInstalled: { addListener: fn => { installed = fn; } },
      onStartup: { addListener: fn => { started = fn; } },
      onMessage: { addListener: fn => { receive = fn; } },
      openOptionsPage: async () => { opens.push("consent"); },
      async sendNativeMessage(_host, request) {
        requests.push(JSON.parse(JSON.stringify(request)));
        return respond?.(request) || { ok: true, enabled: desktopEnabled };
      },
    },
  };
  vm.runInNewContext(source, { browser, navigator: { userAgent: "Firefox/150" }, crypto: require("node:crypto").webcrypto });
  return {
    install: reason => installed({ reason }), start: started, grant: category => { grants.push(category); added({ data_collection: [category] }); },
    revoke: category => { grants = grants.filter(grant => grant !== category); removed({ data_collection: [category] }); },
    send: (type, options = {}) => new Promise(resolve => receive({ blobPages: true, type, ...options }, {}, resolve)),
  };
}

test("Firefox opens consent setup at fresh install only if settings sharing was declined", async () => {
  const opens = [];
  const optedOut = firefoxHarness({ opens });
  optedOut.start(); optedOut.install("update"); optedOut.install("browser_update");
  await flush();
  assert.deepEqual(opens, []);
  optedOut.install("install");
  await flush();
  assert.deepEqual(opens, ["consent"]);
  firefoxHarness({ grants: ["technicalAndInteraction"], opens }).install("install");
  firefoxHarness({ grants: null, opens }).install("install");
  await flush();
  assert.deepEqual(opens, ["consent"], "missing bookmark permission or an unknown grant state is not a reason to open setup");
});

test("Firefox permission warnings deduplicate across Gecko background wakes and repeat on actual reload", async () => {
  const requests = [], session = {};
  const first = firefoxHarness({ requests, session });
  first.start();
  await first.send("get-settings");
  await flush();
  firefoxHarness({ requests, session });
  await flush();
  const warnings = () => requests.filter(request => request.command === "permission_warnings");
  assert.deepEqual(warnings(), [{ command: "permission_warnings", settingsSharingMissing: true, bookmarkSharingMissing: true }]);
  first.grant("technicalAndInteraction");
  first.revoke("technicalAndInteraction");
  await flush();
  assert.deepEqual(warnings().at(-1), { command: "permission_warnings", settingsSharingMissing: true, bookmarkSharingMissing: false });
  firefoxHarness({ requests, session: {} });
  await flush();
  assert.equal(warnings().length, 3);
  assert.equal(warnings().at(-1).bookmarkSharingMissing, true);
});

test("reload and browser startup report the manifest version only with settings consent", async () => {
  const requests = [];
  const browser = firefoxHarness({ grants: ["technicalAndInteraction"], requests });
  await flush();
  browser.start();
  await flush();
  assert.deepEqual(requests.filter(request => request.command === "ping").map(request => request.extensionVersion), ["1.1.7", "1.1.7"]);
  await browser.send("get-settings");
  assert.equal(requests.find(request => request.command === "get_settings").extensionVersion, "1.1.7");
  browser.revoke("technicalAndInteraction");
  await flush();
  assert.deepEqual(requests.filter(request => request.command === "ping").at(-1), { command: "ping" });
});

test("browser patch remains authoritative after a desktop error and is reapplied after Sync", async () => {
  const requests = [], local = {};
  let fail = true;
  const options = { requests, local, grants: ["technicalAndInteraction"], respond(request) {
    if (request.command === "save_preferences") return fail ? { ok: false, error: "Desktop unavailable" } : { ok: true, enabled: true };
    return { ok: true, enabled: true };
  } };
  const first = firefoxHarness(options);
  const one = await first.send("save-preferences", { preferences: { themeMode: "light" } });
  assert.equal(one.localOnly, true);
  assert.equal(one.browserPreferences.preferences.themeMode, "light");
  const second = firefoxHarness(options);
  const two = await second.send("save-preferences", { preferences: { fontFamily: null } });
  assert.deepEqual(JSON.parse(JSON.stringify(two.browserPreferences.preferences)), { themeMode: "light", fontFamily: null });
  fail = false;
  await second.send("sync-settings");
  const writes = requests.filter(request => ["sync_settings", "save_preferences"].includes(request.command));
  assert.deepEqual(writes.map(request => request.command), ["save_preferences", "save_preferences", "sync_settings", "save_preferences"]);
  assert.deepEqual(writes[1].preferences, { fontFamily: null }, "normal edits send just the field changed");
  assert.deepEqual(writes.at(-1).preferences, { themeMode: "light", fontFamily: null });
});
