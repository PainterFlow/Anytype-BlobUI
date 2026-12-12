const test = require('node:test');
const assert = require('node:assert/strict');
const { createLogStore, isConnectionFailure } = require('../ui/state/log-store.js');

test('log store groups a burst of connection failures and reports later retries', () => {
  let now = 0;
  const store = createLogStore({ now: () => now });
  const message = "Could not reach Anytype's Local API. Confirm that Anytype is open and Local API is enabled.";

  const firstError = new Error(message);
  const secondError = new Error(message);
  assert.equal(store.add(message, 'error', firstError, '10:00:00'), true);
  assert.equal(store.add(message, 'info', firstError, '10:00:01'), false);
  assert.equal(store.entries().length, 1);
  assert.equal(store.entries()[0].level, 'warning');
  assert.equal(store.severity(), 'warning');

  assert.equal(store.add(message, 'info', secondError, '10:00:02'), false,
    'Parallel requests reported the same failure.');
  assert.equal(store.add('Anyblob is disconnected. ' + message, 'warning'), false);
  now = 5000;
  assert.equal(store.add(message, 'warning'), true);
  assert.equal(store.add("The request to Anytype's Local API timed out. Confirm that Anytype is open and Local API is enabled.", 'info', new Error('timeout'), '10:00:03'), true,
    'A different connection error message is also logged.');
  assert.equal(store.entries().length, 3);
  assert.equal(isConnectionFailure(message), true);
  assert.equal(isConnectionFailure('Enter an Anytype API key.'), false);
});

test('log store logs one row per thrown error and clear resets rows and severity', () => {
  const store = createLogStore();
  const thrown = new Error('Settings could not be saved.');
  assert.equal(store.add('Settings could not be saved.', 'info', thrown, '10:00:00'), true);
  assert.equal(store.add('Settings could not be saved.', 'error', thrown, '10:00:01'), true);
  assert.equal(store.entries().length, 1);
  assert.equal(store.entries()[0].level, 'error');
  assert.equal(store.severity(), 'error');

  store.clear();
  assert.equal(store.entries().length, 0);
  assert.equal(store.severity(), 'info');
  assert.equal(store.add('Settings could not be saved.', 'error', thrown, '10:00:02'), true);
});
