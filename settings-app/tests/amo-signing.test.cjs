const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { before, test } = require('node:test');

const workspace = path.resolve(__dirname, '..', '..');
const testRoot = path.join(workspace, 'settings-app', '.test-run', 'amo-signing-tests');
let signing;

before(async () => {
  signing = await import(pathToFileURL(path.join(workspace, 'browser-extension', 'sign-amo.mjs')));
});

const crcTable = new Uint32Array(256);
for (let index = 0; index < crcTable.length; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  crcTable[index] = value >>> 0;
}
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(0, 30);
    central.writeUInt32LE(0, 34);
    central.writeUInt32LE(offset, 42);
    localParts.push(local, nameBytes, data);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralOffset = offset;
  const centralSize = centralParts.reduce((size, part) => size + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

function unsignedZipBytes(version = '1.1.5', addonId = 'blob-pages@blobui') {
  const manifest = {
    manifest_version: 3,
    version,
    browser_specific_settings: { gecko: { id: addonId } },
  };
  return createZip([
    ['manifest.json', `${JSON.stringify(manifest, null, 2)}\n`],
    ['background.js', 'console.log("background");\n'],
    ['content.js', 'console.log("content");\n'],
    ['content.css', 'body { color: inherit; }\n'],
    ['icons/icon.png', Buffer.from([1, 2, 3, 4])],
  ]);
}

function signedZipBytes(unsignedBytes, changeContent = false) {
  const entries = [...signing.parseZipEntries(unsignedBytes).values()]
    .filter(entry => !entry.directory)
    .map(entry => [entry.name, changeContent && entry.name === 'content.js' ? Buffer.from('changed\n') : entry.data]);
  entries.push(
    ['META-INF/manifest.mf', 'Manifest-Version: 1.0\n'],
    ['META-INF/mozilla.sf', 'Signature-Version: 1.0\n'],
    ['META-INF/mozilla.rsa', Buffer.from([5, 6, 7, 8])],
  );
  return createZip(entries);
}

function response(status, body = {}, headers = {}) {
  const normalizedHeaders = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  return {
    status,
    headers: { get: name => normalizedHeaders[String(name).toLowerCase()] ?? null },
    text: async () => Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : JSON.stringify(body),
    arrayBuffer: async () => {
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

function approvedStatus(signedBytes, overrides = {}) {
  return {
    guid: 'blob-pages@blobui',
    active: true,
    automated_signing: true,
    files: [{
      download_url: 'https://addons.mozilla.org/api/v4/file/123/blob-pages-firefox.xpi',
      hash: `sha256:${sha256(signedBytes)}`,
      signed: true,
    }],
    passed_review: true,
    pk: '0123456789abcdef0123456789abcdef',
    processed: true,
    reviewed: true,
    valid: true,
    validation_results: {},
    validation_url: 'https://addons.mozilla.org/en-US/developers/upload/0123456789abcdef0123456789abcdef',
    version: '1.1.5',
    ...overrides,
  };
}

function successfulFetch(signedBytes) {
  const state = { putSeen: false, apiDownloadAuthorization: undefined, mirrorAuthorization: 'not-requested' };
  const fetchImpl = async (url, options = {}) => {
    const textUrl = String(url);
    if ((options.method || 'GET') === 'PUT' && textUrl.includes('/versions/')) {
      state.putSeen = true;
      return response(202, approvedStatus(signedBytes, {
        active: false,
        files: [],
        passed_review: false,
        processed: false,
        reviewed: false,
      }));
    }
    if ((options.method || 'GET') === 'GET' && textUrl.includes('/api/v4/file/')) {
      state.apiDownloadAuthorization = options.headers?.Authorization;
      return response(302, '', {
        location: 'https://addons.mozilla.org/media/blob-pages-firefox.xpi',
        'x-target-digest': `sha256:${sha256(signedBytes)}`,
      });
    }
    if ((options.method || 'GET') === 'GET' && textUrl === 'https://addons.mozilla.org/media/blob-pages-firefox.xpi') {
      state.mirrorAuthorization = options.headers?.Authorization;
      return response(200, signedBytes);
    }
    if ((options.method || 'GET') === 'GET' && textUrl.includes('/versions/')) {
      if (!state.putSeen) return response(404, { error: 'not found' });
      return response(200, approvedStatus(signedBytes));
    }
    throw new Error(`Unexpected mock request: ${options.method || 'GET'} ${textUrl}`);
  };
  return { fetchImpl, state };
}

function fixture(name) {
  const directory = path.join(testRoot, name);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const input = path.join(directory, 'blob-pages-firefox.zip');
  const unsignedBytes = unsignedZipBytes();
  fs.writeFileSync(input, unsignedBytes);
  return {
    directory,
    input,
    unsignedBytes,
    output: path.join(directory, 'blob-pages-firefox.xpi'),
    reportPrefix: path.join(directory, 'blob-pages-firefox-signing'),
  };
}

function baseOptions(paths, fetchImpl) {
  return {
    inputPath: paths.input,
    outputPath: paths.output,
    reportPrefix: paths.reportPrefix,
    expectedVersion: '1.1.5',
    expectedAddonId: 'blob-pages@blobui',
    apiKey: 'test-key',
    apiSecret: 'test-secret',
    pollIntervalMs: 1,
    pollTimeoutMs: 30,
    fetchImpl,
  };
}

async function failure(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('expected the signing operation to fail');
}

test('AMO signing dry run validates the unsigned package without credentials, network, or an XPI', async () => {
  const paths = fixture('dry-run');
  let networkAttempts = 0;
  const result = await signing.signBlobPages({
    inputPath: paths.input,
    outputPath: paths.output,
    expectedVersion: '1.1.5',
    expectedAddonId: 'blob-pages@blobui',
    apiKey: 'unused-test-key',
    apiSecret: 'unused-test-secret',
    fetchImpl: async () => {
      networkAttempts += 1;
      throw new Error('network must not be used');
    },
    dryRun: true,
  });
  assert.equal(networkAttempts, 0);
  assert.equal(result.report.state, 'dry-run-validated');
  assert.equal(result.report.dryRun, true);
  assert.equal(result.report.signed, false);
  assert.equal(fs.existsSync(paths.output), false);
  const reports = signing.writeSigningReports(result.report, paths.reportPrefix);
  assert.match(fs.readFileSync(reports.markdownPath, 'utf8'), /No Mozilla signing request was attempted/);
});

test('mock AMO unlisted signing resumes polling, validates content and hash, and downloads without forwarding credentials', async () => {
  const paths = fixture('success');
  const signedBytes = signedZipBytes(paths.unsignedBytes);
  const mock = successfulFetch(signedBytes);
  const result = await signing.signBlobPages(baseOptions(paths, mock.fetchImpl));
  assert.equal(result.report.signed, true);
  assert.equal(result.report.state, 'signed');
  assert.equal(result.report.submission, 'created-version');
  assert.equal(result.report.review.automatedSigning, true);
  assert.equal(result.report.output.sha256, sha256(signedBytes));
  assert.deepEqual(fs.readFileSync(paths.output), signedBytes);
  assert.match(mock.state.apiDownloadAuthorization, /^JWT /);
  assert.equal(mock.state.mirrorAuthorization, undefined);
  const reports = signing.writeSigningReports(result.report, paths.reportPrefix);
  const reportText = `${fs.readFileSync(reports.jsonPath, 'utf8')}\n${fs.readFileSync(reports.markdownPath, 'utf8')}`;
  assert.equal(reportText.includes('test-secret'), false);
});

test('a 409 version conflict resumes the existing unlisted submission instead of overwriting it', async () => {
  const paths = fixture('conflict-resume');
  const signedBytes = signedZipBytes(paths.unsignedBytes);
  let putSeen = false;
  const fetchImpl = async (url, options = {}) => {
    const textUrl = String(url);
    if ((options.method || 'GET') === 'PUT') {
      putSeen = true;
      return response(409, { error: 'Version already exists.' });
    }
    if (textUrl.includes('/api/v4/file/')) return response(200, signedBytes);
    if (textUrl.includes('/versions/')) {
      if (!putSeen) return response(404, { error: 'not found' });
      return response(200, approvedStatus(signedBytes));
    }
    throw new Error(`Unexpected mock request: ${textUrl}`);
  };
  const result = await signing.signBlobPages(baseOptions(paths, fetchImpl));
  assert.equal(result.report.submission, 'existing-version');
  assert.equal(result.report.signed, true);
});

test('pending Mozilla review times out without claiming that a signed XPI exists', async () => {
  const paths = fixture('review-pending');
  const signedBytes = signedZipBytes(paths.unsignedBytes);
  let putSeen = false;
  const pending = approvedStatus(signedBytes, {
    active: false,
    files: [],
    passed_review: false,
    reviewed: false,
  });
  const fetchImpl = async (url, options = {}) => {
    const textUrl = String(url);
    if ((options.method || 'GET') === 'PUT') {
      putSeen = true;
      return response(202, pending);
    }
    if (textUrl.includes('/versions/')) return response(putSeen ? 200 : 404, putSeen ? pending : { error: 'not found' });
    throw new Error(`Unexpected mock request: ${textUrl}`);
  };
  const error = await failure(signing.signBlobPages(baseOptions(paths, fetchImpl)));
  assert.equal(error.code, 'REVIEW_PENDING_TIMEOUT');
  assert.equal(error.report.signed, false);
  assert.equal(error.report.state, 'review-pending');
  assert.match(error.report.error.message, /No signed XPI was produced/);
  assert.match(error.report.error.message, /do not publish or claim signing succeeded/i);
  assert.equal(fs.existsSync(paths.output), false);
});

test('an existing listed or store-review version is not treated as unlisted signing', async () => {
  const paths = fixture('listed-pending');
  const signedBytes = signedZipBytes(paths.unsignedBytes);
  let putSeen = false;
  const listedPending = approvedStatus(signedBytes, {
    active: false,
    automated_signing: false,
    files: [],
    passed_review: false,
    reviewed: false,
  });
  const fetchImpl = async (url, options = {}) => {
    const textUrl = String(url);
    if ((options.method || 'GET') === 'PUT') {
      putSeen = true;
      return response(202, listedPending);
    }
    if (textUrl.includes('/versions/')) return response(putSeen ? 200 : 404, putSeen ? listedPending : { error: 'not found' });
    throw new Error(`Unexpected mock request: ${textUrl}`);
  };
  const error = await failure(signing.signBlobPages(baseOptions(paths, fetchImpl)));
  assert.equal(error.code, 'EXISTING_VERSION_NOT_UNLISTED');
  assert.equal(error.report.signed, false);
  assert.match(error.report.error.message, /listed\/store submission/);
  assert.equal(fs.existsSync(paths.output), false);
});

test('missing AMO credentials stop before any network request or XPI output', async () => {
  const paths = fixture('missing-credentials');
  let networkAttempts = 0;
  const fetchImpl = async () => {
    networkAttempts += 1;
    throw new Error('network must not be used');
  };
  const error = await failure(signing.signBlobPages({
    ...baseOptions(paths, fetchImpl),
    apiKey: '',
    apiSecret: '',
  }));
  assert.equal(error.code, 'AMO_CREDENTIALS_MISSING');
  assert.equal(networkAttempts, 0);
  assert.equal(error.report.signed, false);
  assert.equal(error.report.submission, 'not-started');
  assert.equal(fs.existsSync(paths.output), false);
});

test('Mozilla API error details redact both credential values from errors and reports', async () => {
  const paths = fixture('credential-redaction');
  let putSeen = false;
  const fetchImpl = async (url, options = {}) => {
    const textUrl = String(url);
    if ((options.method || 'GET') === 'PUT') {
      putSeen = true;
      return response(400, { error: 'rejected test-key with test-secret' });
    }
    if (textUrl.includes('/versions/')) return response(putSeen ? 500 : 404, { error: 'not found' });
    throw new Error(`Unexpected mock request: ${textUrl}`);
  };
  const error = await failure(signing.signBlobPages(baseOptions(paths, fetchImpl)));
  assert.equal(error.code, 'AMO_HTTP_400');
  assert.equal(error.message.includes('test-key'), false);
  assert.equal(error.message.includes('test-secret'), false);
  assert.equal(error.report.error.message.includes('test-key'), false);
  assert.equal(error.report.error.message.includes('test-secret'), false);
  assert.match(error.report.error.message, /\[redacted\]/);
  const reports = signing.writeSigningReports(error.report, paths.reportPrefix);
  const reportText = `${fs.readFileSync(reports.jsonPath, 'utf8')}\n${fs.readFileSync(reports.markdownPath, 'utf8')}`;
  assert.equal(reportText.includes('test-key'), false);
  assert.equal(reportText.includes('test-secret'), false);
});

test('a signed XPI whose extension content differs from the unsigned release package is rejected', async () => {
  const paths = fixture('content-mismatch');
  const signedBytes = signedZipBytes(paths.unsignedBytes, true);
  const mock = successfulFetch(signedBytes);
  const error = await failure(signing.signBlobPages(baseOptions(paths, mock.fetchImpl)));
  assert.equal(error.code, 'SIGNED_CONTENT_MISMATCH');
  assert.equal(error.report.signed, false);
  assert.equal(error.report.state, 'failed');
  assert.equal(fs.existsSync(paths.output), false);
});

test('an existing different output XPI is never overwritten', async () => {
  const paths = fixture('output-exists');
  const signedBytes = signedZipBytes(paths.unsignedBytes);
  fs.writeFileSync(paths.output, 'preexisting output');
  const mock = successfulFetch(signedBytes);
  const error = await failure(signing.signBlobPages(baseOptions(paths, mock.fetchImpl)));
  assert.equal(error.code, 'OUTPUT_EXISTS');
  assert.equal(fs.readFileSync(paths.output, 'utf8'), 'preexisting output');
  assert.equal(error.report.signed, false);
});

// These publishing tests inject the entire HTTP transport. They never use live credentials or AMO.
async function listedFixture(overrides = {}) {
  const { publishListed } = await import(pathToFileURL(path.join(workspace, 'browser-extension', 'publish-amo.mjs')));
  const bytes = unsignedZipBytes('1.1.6');
  const uuid = '11111111-2222-4333-8444-555555555555';
  const existing = { version: '1.1.5', channel: 'listed', file: { status: 'public' } };
  const upload = { uuid, version: '1.1.6', channel: 'listed', processed: true, valid: true, submitted: false };
  const replies = overrides.replies ?? [
    { results: [existing], next: null }, { uuid }, { processed: false }, upload,
    { version: '1.1.6', channel: 'listed' },
  ];
  const calls = [];
  const run = () => publishListed({
    bytes, expectedHash: overrides.expectedHash ?? sha256(bytes), version: '1.1.6',
    apiKey: 'fixture-key', apiSecret: 'fixture-secret', sleep: async () => {},
    fetchImpl: async (url, options) => {
      assert.equal(url.origin, 'https://addons.mozilla.org');
      assert.equal(options.redirect, 'error');
      assert.match(options.headers.Authorization, /^JWT /);
      const data = replies[calls.length];
      assert.ok(data, 'Unexpected Mozilla request');
      calls.push({ url, options });
      return { ok: true, json: async () => data };
    },
  });
  return { run, calls, bytes, upload, existing };
}

test('Firefox store: uploads the verified ZIP as listed and submits only after validation', async () => {
  const { run, calls, bytes } = await listedFixture();
  assert.equal(await run(), 'submitted');
  assert.deepEqual(calls.map(call => call.options.method), ['GET', 'POST', 'GET', 'GET', 'POST']);
  assert.equal(calls[0].url.searchParams.get('filter'), 'all_with_unlisted');
  assert.equal(calls[1].options.body.get('channel'), 'listed');
  assert.deepEqual(Buffer.from(await calls[1].options.body.get('upload').arrayBuffer()), bytes);
  assert.equal(calls[2].url.searchParams.get('addon'), 'blob-pages@blobui');
  assert.deepEqual(JSON.parse(calls[4].options.body).compatibility, ['firefox']);
});

test('Firefox store: skips a listed version and rejects an unlisted collision without uploading', async () => {
  for (const channel of ['listed', 'unlisted']) {
    const { run, calls } = await listedFixture({ replies: [{ results: [{ channel, version: '1.1.6' }], next: null }] });
    if (channel === 'listed') assert.equal(await run(), 'already-listed');
    else await assert.rejects(run, /already used outside the listed channel/);
    assert.deepEqual(calls.map(call => call.options.method), ['GET']);
  }
});

test('Firefox store: rejects a wrong hash or missing first listing before any upload', async () => {
  const invalid = await listedFixture({ expectedHash: '0'.repeat(64) });
  await assert.rejects(invalid.run, /SHA-256/);
  assert.equal(invalid.calls.length, 0);
  const missing = await listedFixture({ replies: [{ results: [], next: null }] });
  await assert.rejects(missing.run, /first public Blob-Pages listing/);
  assert.deepEqual(missing.calls.map(call => call.options.method), ['GET']);
});

test('Firefox store: validation failure cannot create a listed version', async () => {
  const base = await listedFixture();
  const { run, calls } = await listedFixture({ replies: [
    { results: [base.existing], next: null }, { uuid: base.upload.uuid }, { ...base.upload, valid: false },
  ] });
  await assert.rejects(run, /No version was submitted/);
  assert.deepEqual(calls.map(call => call.options.method), ['GET', 'POST', 'GET']);
});
