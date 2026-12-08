import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const sourceRoot = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(sourceRoot, "..");
const amoOrigin = "https://addons.mozilla.org";
const amoApiBase = `${amoOrigin}/api/v4`;
const defaultPollTimeoutMs = 20 * 60 * 1000;
const defaultPollIntervalMs = 30 * 1000;
const signaturePrefix = "META-INF/";
const requiredSignatureEntries = ["META-INF/manifest.mf", "META-INF/mozilla.sf", "META-INF/mozilla.rsa"];

const crcTable = new Uint32Array(256);
for (let index = 0; index < crcTable.length; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  }
  crcTable[index] = value >>> 0;
}

export class AmoSigningError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "AmoSigningError";
    this.code = code;
    this.status = options.status;
    this.state = options.state;
    this.report = options.report;
  }
}

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function base64url(input) {
  return Buffer.from(input).toString("base64url");
}

export function createAmoJwt(apiKey, apiSecret, now = Date.now()) {
  const issuedAt = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({
    iss: apiKey,
    jti: crypto.randomUUID(),
    iat: issuedAt,
    exp: issuedAt + 240,
  }));
  const unsigned = `${header}.${payload}`;
  const signature = crypto.createHmac("sha256", apiSecret).update(unsigned).digest("base64url");
  return `${unsigned}.${signature}`;
}

function sanitizeText(value, secrets = []) {
  let text = String(value ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) {
      text = text.replaceAll(secret, "[redacted]");
    }
  }
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").slice(0, 1600);
}

function assertInsideWorkspace(file) {
  const resolved = path.resolve(file);
  const relative = path.relative(workspaceRoot, resolved);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new AmoSigningError("UNSAFE_PATH", `Refusing to access a path outside the workspace: ${file}`);
  }
  return resolved;
}

function displayPath(file) {
  return path.relative(workspaceRoot, file).replaceAll(path.sep, "/");
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function readProjectExpectations() {
  const versionMetadata = readJson(path.join(sourceRoot, "version.json"));
  const firefoxManifest = readJson(path.join(sourceRoot, "src", "manifest.firefox.json"));
  const version = versionMetadata?.version;
  const addonId = firefoxManifest?.browser_specific_settings?.gecko?.id;
  if (versionMetadata?.formatVersion !== 1 || !/^\d+\.\d+\.\d+$/.test(String(version || ""))) {
    throw new AmoSigningError("INVALID_PROJECT_VERSION", "browser-extension/version.json must contain formatVersion 1 and an X.Y.Z version.");
  }
  if (typeof addonId !== "string" || addonId.length === 0) {
    throw new AmoSigningError("INVALID_PROJECT_GECKO_ID", "The Firefox manifest does not declare a stable Gecko ID.");
  }
  return { version, addonId };
}

function validZipEntryName(name) {
  if (!name || name.includes("\\") || name.includes("\0") || name.startsWith("/") || /^[a-zA-Z]:/.test(name)) return false;
  const parts = name.split("/");
  const meaningfulParts = name.endsWith("/") ? parts.slice(0, -1) : parts;
  return meaningfulParts.length > 0 && meaningfulParts.every(part => part !== "" && part !== "." && part !== "..");
}

export function parseZipEntries(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length < 22) throw new AmoSigningError("INVALID_ZIP", "The package is too small to be a ZIP archive.");
  const scanStart = Math.max(0, bytes.length - 22 - 65535);
  let eocdOffset = -1;
  for (let offset = bytes.length - 22; offset >= scanStart; offset -= 1) {
    if (bytes.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) throw new AmoSigningError("INVALID_ZIP", "The package does not contain a ZIP end-of-central-directory record.");
  const commentLength = bytes.readUInt16LE(eocdOffset + 20);
  if (eocdOffset + 22 + commentLength !== bytes.length) {
    throw new AmoSigningError("INVALID_ZIP", "The ZIP archive has unexpected trailing data.");
  }
  const entryCount = bytes.readUInt16LE(eocdOffset + 10);
  const centralSize = bytes.readUInt32LE(eocdOffset + 12);
  const centralOffset = bytes.readUInt32LE(eocdOffset + 16);
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new AmoSigningError("UNSUPPORTED_ZIP", "ZIP64 archives are not supported by the signing validator.");
  }
  if (centralOffset + centralSize > eocdOffset) {
    throw new AmoSigningError("INVALID_ZIP", "The ZIP central directory is outside the archive bounds.");
  }

  const entries = new Map();
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) {
      throw new AmoSigningError("INVALID_ZIP", "The ZIP central directory is malformed.");
    }
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const expectedCrc = bytes.readUInt32LE(offset + 16);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const uncompressedSize = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const entryCommentLength = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new AmoSigningError("UNSUPPORTED_ZIP", "ZIP64 entries are not supported by the signing validator.");
    }
    if ((flags & 1) !== 0) throw new AmoSigningError("UNSUPPORTED_ZIP", "Encrypted ZIP entries are not supported.");
    if (method !== 0 && method !== 8) throw new AmoSigningError("UNSUPPORTED_ZIP", `Unsupported ZIP compression method ${method}.`);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    const centralEnd = nameEnd + extraLength + entryCommentLength;
    if (centralEnd > bytes.length) throw new AmoSigningError("INVALID_ZIP", "A ZIP central directory entry is truncated.");
    const name = bytes.toString("utf8", nameStart, nameEnd);
    if (!validZipEntryName(name)) throw new AmoSigningError("INVALID_ZIP", `Unsafe ZIP entry name: ${name || "(empty)"}`);
    if (entries.has(name)) throw new AmoSigningError("INVALID_ZIP", `Duplicate ZIP entry: ${name}`);
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new AmoSigningError("INVALID_ZIP", `The local ZIP header for ${name} is malformed.`);
    }
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) throw new AmoSigningError("INVALID_ZIP", `The compressed data for ${name} is truncated.`);
    const compressed = bytes.subarray(dataStart, dataEnd);
    let data;
    try {
      data = method === 0 ? Buffer.from(compressed) : Buffer.from(zlib.inflateRawSync(compressed));
    } catch (error) {
      throw new AmoSigningError("INVALID_ZIP", `Could not decompress ZIP entry ${name}: ${error.message}`);
    }
    if (data.length !== uncompressedSize || crc32(data) !== expectedCrc) {
      throw new AmoSigningError("INVALID_ZIP", `The checksum or size of ZIP entry ${name} does not match its central directory.`);
    }
    entries.set(name, { name, data, directory: name.endsWith("/") });
    offset = centralEnd;
  }
  if (offset !== centralOffset + centralSize) {
    throw new AmoSigningError("INVALID_ZIP", "The ZIP central directory size does not match its entries.");
  }
  return entries;
}

function nonDirectoryEntries(entries) {
  return [...entries.values()].filter(entry => !entry.directory);
}

function readPackageManifest(entries, packageDescription) {
  const manifestEntry = entries.get("manifest.json");
  if (!manifestEntry || manifestEntry.directory) {
    throw new AmoSigningError("INVALID_EXTENSION_PACKAGE", `${packageDescription} does not contain manifest.json.`);
  }
  try {
    return JSON.parse(manifestEntry.data.toString("utf8"));
  } catch (error) {
    throw new AmoSigningError("INVALID_EXTENSION_PACKAGE", `${packageDescription} has invalid manifest.json JSON: ${error.message}`);
  }
}

function validateManifest(manifest, expected, packageDescription) {
  if (manifest?.manifest_version !== 3) {
    throw new AmoSigningError("INVALID_EXTENSION_PACKAGE", `${packageDescription} must use Manifest V3.`);
  }
  if (manifest.version !== expected.version) {
    throw new AmoSigningError("VERSION_MISMATCH", `${packageDescription} version ${manifest.version || "(missing)"} does not match expected version ${expected.version}.`);
  }
  if (manifest?.browser_specific_settings?.gecko?.id !== expected.addonId) {
    throw new AmoSigningError("GECKO_ID_MISMATCH", `${packageDescription} does not use the expected stable Gecko ID ${expected.addonId}.`);
  }
}

function validateUnsignedPackage(entries, expected) {
  for (const name of entries.keys()) {
    if (name.startsWith(signaturePrefix)) {
      throw new AmoSigningError("INVALID_EXTENSION_PACKAGE", `The unsigned package unexpectedly contains signature entry ${name}.`);
    }
  }
  const manifest = readPackageManifest(entries, "The unsigned Firefox package");
  validateManifest(manifest, expected, "The unsigned Firefox package");
  return manifest;
}

function validateSignedPackage(unsignedEntries, signedEntries, expected) {
  for (const signatureEntry of requiredSignatureEntries) {
    const entry = signedEntries.get(signatureEntry);
    if (!entry || entry.directory || entry.data.length === 0) {
      throw new AmoSigningError("SIGNATURE_MISSING", `The downloaded XPI does not contain required Mozilla signature entry ${signatureEntry}.`);
    }
  }
  for (const unsignedEntry of nonDirectoryEntries(unsignedEntries)) {
    const signedEntry = signedEntries.get(unsignedEntry.name);
    if (!signedEntry) {
      throw new AmoSigningError("SIGNED_CONTENT_MISMATCH", `The signed XPI is missing unsigned package file ${unsignedEntry.name}.`);
    }
    if (!signedEntry.data.equals(unsignedEntry.data)) {
      throw new AmoSigningError("SIGNED_CONTENT_MISMATCH", `The signed XPI content differs for ${unsignedEntry.name}.`);
    }
  }
  for (const signedEntry of nonDirectoryEntries(signedEntries)) {
    if (!unsignedEntries.has(signedEntry.name) && !signedEntry.name.startsWith(signaturePrefix)) {
      throw new AmoSigningError("SIGNED_CONTENT_MISMATCH", `The signed XPI contains unexpected non-signature file ${signedEntry.name}.`);
    }
  }
  const manifest = readPackageManifest(signedEntries, "The signed XPI");
  validateManifest(manifest, expected, "The signed XPI");
  return manifest;
}

function normalizeSha256Hash(value) {
  const text = String(value || "").trim();
  const match = text.match(/^(?:sha256:)?([0-9a-f]{64})$/i);
  return match ? match[1].toLowerCase() : null;
}

function validationMessageSummary(validationResults) {
  const messages = Array.isArray(validationResults?.messages) ? validationResults.messages : [];
  return messages.slice(0, 4).map(message => {
    const id = Array.isArray(message.id) ? message.id.join(".") : String(message.id || "validation");
    const text = String(message.message || message.description || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text ? `${id}: ${text}` : id;
  }).filter(Boolean).join("; ");
}

function responseDetail(json, text) {
  const detail = json?.error || json?.detail || json?.message || text || "no response detail";
  return String(detail).replace(/\s+/g, " ").trim().slice(0, 500);
}

async function readResponse(response) {
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { text, json };
}

async function amoRequest({ method, requestPath, body, expectedStatuses, apiKey, apiSecret, fetchImpl }) {
  const url = `${amoApiBase}${requestPath}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `JWT ${createAmoJwt(apiKey, apiSecret)}`,
      },
      body,
      redirect: "manual",
    });
  } catch (error) {
    throw new AmoSigningError("AMO_NETWORK", `The Mozilla AMO request could not be completed: ${error.message}`);
  }
  const payload = await readResponse(response);
  if (!expectedStatuses.includes(response.status)) {
    const detail = responseDetail(payload.json, payload.text);
    throw new AmoSigningError(`AMO_HTTP_${response.status}`, `Mozilla AMO returned HTTP ${response.status}: ${detail}`, { status: response.status });
  }
  return { response, ...payload };
}

function uploadStatusPath(addonId, version, uploadPk = null) {
  const base = `/addons/${encodeURIComponent(addonId)}/versions/${encodeURIComponent(version)}/`;
  return uploadPk ? `${base}uploads/${encodeURIComponent(uploadPk)}/` : base;
}

async function getUploadStatus(context, uploadPk = null) {
  const result = await amoRequest({
    method: "GET",
    requestPath: uploadStatusPath(context.expected.addonId, context.expected.version, uploadPk),
    expectedStatuses: [200, 404],
    ...context,
  });
  if (result.response.status === 404) return null;
  if (!result.json || typeof result.json !== "object") {
    throw new AmoSigningError("AMO_INVALID_RESPONSE", "Mozilla AMO returned a signing status response that was not JSON.");
  }
  return result.json;
}

async function submitOrResume(unsignedBytes, inputName, context) {
  const existing = await getUploadStatus(context);
  if (existing) return { submission: "existing-version", statusBody: existing };

  const form = new FormData();
  form.append("channel", "unlisted");
  form.append("upload", new Blob([unsignedBytes], { type: "application/x-xpinstall" }), inputName.replace(/\.zip$/i, ".xpi"));
  try {
    const result = await amoRequest({
      method: "PUT",
      requestPath: uploadStatusPath(context.expected.addonId, context.expected.version),
      body: form,
      expectedStatuses: [201, 202],
      ...context,
    });
    if (!result.json || typeof result.json !== "object") {
      throw new AmoSigningError("AMO_INVALID_RESPONSE", "Mozilla AMO returned a submission response that was not JSON.");
    }
    return { submission: result.response.status === 201 ? "created-add-on" : "created-version", statusBody: result.json };
  } catch (error) {
    if (error instanceof AmoSigningError && error.status === 409) {
      if (/deleted/i.test(error.message)) {
        throw new AmoSigningError(
          "VERSION_DELETED",
          `Mozilla AMO says version ${context.expected.version} was previously uploaded and deleted. AMO versions cannot be reused; bump browser-extension/version.json.`,
        );
      }
      const afterConflict = await getUploadStatus(context);
      if (afterConflict) return { submission: "existing-version", statusBody: afterConflict };
      throw new AmoSigningError(
        "VERSION_CONFLICT",
        `Mozilla AMO says version ${context.expected.version} already exists, but its signing status could not be read. Refusing to overwrite or guess; inspect AMO and bump the version if necessary.`,
      );
    }
    if (error instanceof AmoSigningError && (error.code === "AMO_NETWORK" || (typeof error.status === "number" && error.status >= 500))) {
      const afterUncertainSubmit = await getUploadStatus(context).catch(() => null);
      if (afterUncertainSubmit) return { submission: "existing-after-uncertain-submit", statusBody: afterUncertainSubmit };
    }
    throw error;
  }
}

function applyStatusToReport(report, statusBody) {
  report.review = {
    automatedSigning: statusBody.automated_signing === true,
    processed: statusBody.processed === true,
    valid: statusBody.valid === true,
    reviewed: statusBody.reviewed === true,
    passedReview: statusBody.passed_review === true,
    active: statusBody.active === true,
    validationUrl: typeof statusBody.validation_url === "string" ? statusBody.validation_url : null,
  };
}

function evaluateUploadStatus(statusBody, expected) {
  if (statusBody.version && statusBody.version !== expected.version) {
    return {
      terminal: true,
      state: "version-mismatch",
      code: "AMO_VERSION_MISMATCH",
      message: `Mozilla AMO returned status for version ${statusBody.version}, not expected version ${expected.version}.`,
    };
  }
  if (statusBody.automated_signing !== true) {
    return {
      terminal: true,
      state: "non-unlisted-version",
      code: "EXISTING_VERSION_NOT_UNLISTED",
      message: `The existing AMO version ${expected.version} was not uploaded for unlisted automated signing (automated_signing=false). It may be a listed/store submission or a manually submitted version. No unlisted signed XPI will be produced or claimed for this version; bump browser-extension/version.json or submit a distinct unlisted version.`,
    };
  }
  if (statusBody.processed !== true) {
    return { terminal: false, state: "validation-pending", message: "Mozilla validation is still pending." };
  }
  if (statusBody.valid !== true) {
    const summary = validationMessageSummary(statusBody.validation_results);
    return {
      terminal: true,
      state: "validation-failed",
      code: "AMO_VALIDATION_FAILED",
      message: `Mozilla validation failed for Blob-Pages ${expected.version}.${summary ? ` ${summary}` : ""}${statusBody.validation_url ? ` Validation details: ${statusBody.validation_url}` : ""}`,
    };
  }
  if (statusBody.reviewed !== true) {
    return { terminal: false, state: "review-pending", message: "Mozilla review or signing approval is still pending." };
  }
  if (statusBody.passed_review !== true || statusBody.active !== true) {
    return {
      terminal: true,
      state: "review-not-passed",
      code: "AMO_REVIEW_NOT_PASSED",
      message: `Mozilla review did not produce an active approved Blob-Pages ${expected.version}; no signed XPI is available.`,
    };
  }
  const signedFile = Array.isArray(statusBody.files)
    ? statusBody.files.find(file => file && file.signed === true && typeof file.download_url === "string" && typeof file.hash === "string")
    : null;
  if (!signedFile) {
    return { terminal: false, state: "signing-pending", message: "Mozilla review passed, but the signed file is not available yet." };
  }
  return { terminal: false, ready: true, state: "signed", signedFile };
}

async function waitForSignedStatus(initialStatus, context) {
  let statusBody = initialStatus;
  const startedAt = Date.now();
  const deadline = startedAt + context.pollTimeoutMs;
  for (;;) {
    const evaluation = evaluateUploadStatus(statusBody, context.expected);
    applyStatusToReport(context.report, statusBody);
    context.report.state = evaluation.state;
    if (evaluation.ready) return { statusBody, signedFile: evaluation.signedFile };
    if (evaluation.terminal) {
      throw new AmoSigningError(evaluation.code, evaluation.message, { state: evaluation.state });
    }
    if (Date.now() >= deadline) {
      const codeByState = {
        "validation-pending": "VALIDATION_PENDING_TIMEOUT",
        "review-pending": "REVIEW_PENDING_TIMEOUT",
        "signing-pending": "SIGNING_PENDING_TIMEOUT",
      };
      const code = codeByState[evaluation.state] || "SIGNING_TIMEOUT";
      throw new AmoSigningError(
        code,
        `Mozilla did not complete ${evaluation.state.replaceAll("-", " ")} within ${Math.round(context.pollTimeoutMs / 60000)} minutes. No signed XPI was produced; do not publish or claim signing succeeded. Re-run the same tag workflow after Mozilla completes review/signing.`,
        { state: evaluation.state },
      );
    }
    await delay(context.pollIntervalMs);
    statusBody = await getUploadStatus(context, typeof statusBody.pk === "string" ? statusBody.pk : null);
    if (!statusBody) {
      throw new AmoSigningError("SIGNING_STATUS_DISAPPEARED", "Mozilla AMO no longer returns the signing status for this upload; refusing to guess its state.");
    }
  }
}

function assertDownloadUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AmoSigningError("AMO_INVALID_DOWNLOAD_URL", "Mozilla AMO returned an invalid signed-file download URL.");
  }
  if (url.origin !== amoOrigin || !url.pathname.startsWith("/api/v4/")) {
    throw new AmoSigningError("AMO_UNSAFE_DOWNLOAD_URL", "Mozilla AMO returned a signed-file URL outside the expected AMO API origin; refusing to send credentials there.");
  }
  return url;
}

async function downloadSignedFile(signedFile, context) {
  const expectedHash = normalizeSha256Hash(signedFile.hash);
  if (!expectedHash) {
    throw new AmoSigningError("AMO_INVALID_FILE_HASH", "Mozilla AMO did not provide a valid SHA-256 hash for the signed file.");
  }
  let url = assertDownloadUrl(signedFile.download_url);
  let authenticate = true;
  let redirectDigest = null;
  for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
    const headers = authenticate ? { Authorization: `JWT ${createAmoJwt(context.apiKey, context.apiSecret)}` } : {};
    let response;
    try {
      response = await context.fetchImpl(url, { method: "GET", headers, redirect: "manual" });
    } catch (error) {
      throw new AmoSigningError("AMO_DOWNLOAD_NETWORK", `The signed XPI download could not be completed: ${error.message}`);
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new AmoSigningError("AMO_INVALID_REDIRECT", "The signed XPI download redirected without a Location header.");
      redirectDigest = normalizeSha256Hash(response.headers.get("x-target-digest")) || redirectDigest;
      url = new URL(location, url);
      if (url.protocol !== "https:") {
        throw new AmoSigningError("AMO_UNSAFE_REDIRECT", "The signed XPI download redirected to a non-HTTPS URL.");
      }
      authenticate = false;
      continue;
    }
    if (response.status !== 200) {
      throw new AmoSigningError(`AMO_DOWNLOAD_HTTP_${response.status}`, `The signed XPI download returned HTTP ${response.status}.`, { status: response.status });
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const actualHash = sha256(bytes);
    if (actualHash !== expectedHash) {
      throw new AmoSigningError("SIGNED_HASH_MISMATCH", "The downloaded XPI SHA-256 hash does not match the hash reported by Mozilla AMO.");
    }
    if (redirectDigest && redirectDigest !== actualHash) {
      throw new AmoSigningError("SIGNED_REDIRECT_HASH_MISMATCH", "The downloaded XPI SHA-256 hash does not match the redirect digest reported by Mozilla AMO.");
    }
    return bytes;
  }
  throw new AmoSigningError("AMO_TOO_MANY_REDIRECTS", "The signed XPI download used too many redirects.");
}

function writeOutputAtomically(outputPath, bytes) {
  const existing = fs.existsSync(outputPath) ? fs.lstatSync(outputPath) : null;
  if (existing?.isSymbolicLink()) {
    throw new AmoSigningError("UNSAFE_OUTPUT", `Refusing to replace a symbolic link: ${outputPath}`);
  }
  const temporaryPath = `${outputPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(temporaryPath, bytes, { flag: "wx" });
  try {
    if (existing) {
      const existingBytes = fs.readFileSync(outputPath);
      if (existingBytes.equals(bytes)) {
        fs.unlinkSync(temporaryPath);
        return "unchanged";
      }
      throw new AmoSigningError(
        "OUTPUT_EXISTS",
        `Refusing to overwrite existing different XPI output ${displayPath(outputPath)}. Delete it intentionally if regeneration is required.`,
      );
    }
    fs.renameSync(temporaryPath, outputPath);
    return "written";
  } catch (error) {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    throw error;
  }
}

function readInputFile(inputPath) {
  const stat = fs.lstatSync(inputPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AmoSigningError("UNSAFE_INPUT", `The unsigned Firefox package is not a regular file: ${displayPath(inputPath)}`);
  }
  return fs.readFileSync(inputPath);
}

function initialReport(expected, inputPath, inputBytes, dryRun) {
  return {
    formatVersion: 1,
    generatedAt: new Date().toISOString(),
    addonId: expected.addonId,
    version: expected.version,
    channel: "unlisted",
    dryRun,
    signed: false,
    state: dryRun ? "dry-run-validated" : "validated",
    submission: dryRun ? "not-attempted" : "not-started",
    input: {
      path: displayPath(inputPath),
      sha256: sha256(inputBytes),
    },
    output: null,
    review: {
      automatedSigning: null,
      processed: null,
      valid: null,
      reviewed: null,
      passedReview: null,
      active: null,
      validationUrl: null,
    },
    error: null,
  };
}

export async function signBlobPages(options) {
  const inputPath = assertInsideWorkspace(options.inputPath);
  const outputPath = assertInsideWorkspace(options.outputPath);
  const expected = {
    version: options.expectedVersion,
    addonId: options.expectedAddonId,
  };
  if (!expected.version || !expected.addonId) {
    const project = readProjectExpectations();
    expected.version ||= project.version;
    expected.addonId ||= project.addonId;
  }
  if (!/^\d+\.\d+\.\d+$/.test(expected.version)) {
    throw new AmoSigningError("INVALID_VERSION", `Blob-Pages version ${expected.version} is not in X.Y.Z format.`);
  }
  const unsignedBytes = readInputFile(inputPath);
  const report = initialReport(expected, inputPath, unsignedBytes, options.dryRun === true);
  const secrets = [options.apiKey, options.apiSecret].filter(Boolean);
  try {
    const unsignedEntries = parseZipEntries(unsignedBytes);
    validateUnsignedPackage(unsignedEntries, expected);
    if (options.dryRun === true) {
      return { report, outputPath: null, signedBytes: null };
    }

    const apiKey = String(options.apiKey || "");
    const apiSecret = String(options.apiSecret || "");
    if (!apiKey || !apiSecret) {
      throw new AmoSigningError(
        "AMO_CREDENTIALS_MISSING",
        "AMO_API_KEY and AMO_API_SECRET must be supplied through GitHub Actions secrets. No signing request was attempted.",
      );
    }
    const context = {
      apiKey,
      apiSecret,
      expected,
      report,
      fetchImpl: options.fetchImpl || fetch,
      pollTimeoutMs: options.pollTimeoutMs ?? defaultPollTimeoutMs,
      pollIntervalMs: options.pollIntervalMs ?? defaultPollIntervalMs,
    };
    if (!Number.isFinite(context.pollTimeoutMs) || context.pollTimeoutMs < 0 || !Number.isFinite(context.pollIntervalMs) || context.pollIntervalMs < 1) {
      throw new AmoSigningError("INVALID_POLLING_CONFIGURATION", "The AMO polling timeout and interval are invalid.");
    }

    const submission = await submitOrResume(unsignedBytes, path.basename(inputPath), context);
    report.submission = submission.submission;
    const { signedFile } = await waitForSignedStatus(submission.statusBody, context);
    const signedBytes = await downloadSignedFile(signedFile, context);
    const signedEntries = parseZipEntries(signedBytes);
    validateSignedPackage(unsignedEntries, signedEntries, expected);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const writeState = writeOutputAtomically(outputPath, signedBytes);
    report.state = "signed";
    report.signed = true;
    report.output = {
      path: displayPath(outputPath),
      sha256: sha256(signedBytes),
      writeState,
    };
    return { report, outputPath, signedBytes };
  } catch (error) {
    const signingError = error instanceof AmoSigningError
      ? error
      : new AmoSigningError("SIGNING_FAILED", `Blob-Pages AMO signing failed: ${error.message}`);
    if (signingError.state) report.state = signingError.state;
    if (report.state === "validated" || report.state === "signed") report.state = "failed";
    report.signed = false;
    report.error = {
      code: signingError.code,
      message: sanitizeText(signingError.message, secrets),
    };
    signingError.report = report;
    signingError.message = sanitizeText(signingError.message, secrets);
    throw signingError;
  }
}

export function renderMarkdownReport(report) {
  const value = input => {
    const text = String(input ?? "none").replace(/\s+/g, " ").trim();
    return text || "none";
  };
  const result = report.signed
    ? "signed"
    : report.dryRun
      ? "dry run - no signing attempted"
      : "failed - no signed XPI was produced";
  const lines = [
    "# Blob-Pages AMO signing report",
    "",
    `- Result: **${result}**`,
    `- Add-on ID: \`${value(report.addonId)}\``,
    `- Version: \`${value(report.version)}\``,
    `- Channel: \`${value(report.channel)}\``,
    `- Submission: \`${value(report.submission)}\``,
    `- State: \`${value(report.state)}\``,
    `- Unsigned SHA-256: \`${value(report.input?.sha256)}\``,
    `- Signed XPI SHA-256: \`${value(report.output?.sha256)}\``,
    `- Mozilla validation URL: ${value(report.review?.validationUrl)}`,
    "",
    "## Review state",
    "",
    `- Automated unlisted signing: \`${value(report.review?.automatedSigning)}\``,
    `- Processed: \`${value(report.review?.processed)}\``,
    `- Valid: \`${value(report.review?.valid)}\``,
    `- Reviewed: \`${value(report.review?.reviewed)}\``,
    `- Passed review: \`${value(report.review?.passedReview)}\``,
    `- Active: \`${value(report.review?.active)}\``,
  ];
  if (report.error) {
    lines.push("", "## Failure", "", `- Code: \`${value(report.error.code)}\``, `- Detail: ${value(report.error.message)}`);
  }
  if (!report.signed && !report.dryRun) {
    lines.push("", "> No signed XPI was produced. Do not publish or claim that Mozilla signing succeeded from this run.");
  }
  if (report.dryRun) {
    lines.push("", "> This was a local validation dry run. No Mozilla signing request was attempted.");
  }
  return `${lines.join("\n")}\n`;
}

export function writeSigningReports(report, reportPrefix) {
  const resolvedPrefix = assertInsideWorkspace(reportPrefix);
  fs.mkdirSync(path.dirname(resolvedPrefix), { recursive: true });
  const jsonPath = `${resolvedPrefix}.json`;
  const markdownPath = `${resolvedPrefix}.md`;
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  fs.writeFileSync(markdownPath, renderMarkdownReport(report), "utf8");
  return { jsonPath, markdownPath };
}

function usage() {
  return [
    "Usage: node browser-extension/sign-amo.mjs --input <unsigned.zip> --output <signed.xpi> --report-prefix <report> [options]",
    "",
    "Options:",
    "  --expected-version <X.Y.Z>  Override browser-extension/version.json.",
    "  --expected-addon-id <id>    Override the Firefox manifest Gecko ID.",
    "  --poll-timeout-ms <ms>      Maximum time to wait for validation/review/signing.",
    "  --poll-interval-ms <ms>     Time between signing status checks.",
    "  --dry-run                   Validate the unsigned package without credentials or network access.",
    "",
    "Live signing requires AMO_API_KEY and AMO_API_SECRET in the environment. Values are never printed.",
  ].join("\n");
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const readValue = () => {
      index += 1;
      if (index >= argv.length || argv[index].startsWith("--")) throw new Error(`Missing value for ${argument}.`);
      return argv[index];
    };
    switch (argument) {
      case "--input": options.inputPath = readValue(); break;
      case "--output": options.outputPath = readValue(); break;
      case "--report-prefix": options.reportPrefix = readValue(); break;
      case "--expected-version": options.expectedVersion = readValue(); break;
      case "--expected-addon-id": options.expectedAddonId = readValue(); break;
      case "--poll-timeout-ms": options.pollTimeoutMs = Number(readValue()); break;
      case "--poll-interval-ms": options.pollIntervalMs = Number(readValue()); break;
      case "--dry-run": options.dryRun = true; break;
      case "--help": options.help = true; break;
      default: throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage());
    return;
  }
  if (!options.inputPath || !options.outputPath || !options.reportPrefix) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  options.apiKey = process.env.AMO_API_KEY;
  options.apiSecret = process.env.AMO_API_SECRET;
  try {
    const result = await signBlobPages(options);
    const reports = writeSigningReports(result.report, options.reportPrefix);
    if (result.report.dryRun) {
      console.log(`Blob-Pages ${result.report.version} unsigned Firefox package validation passed in dry-run mode.`);
    } else {
      console.log(`Blob-Pages ${result.report.version} signed XPI validated at ${result.report.output.path}.`);
    }
    console.log(`Signing reports written to ${displayPath(reports.jsonPath)} and ${displayPath(reports.markdownPath)}.`);
  } catch (error) {
    if (error instanceof AmoSigningError && error.report) {
      try {
        writeSigningReports(error.report, options.reportPrefix);
      } catch (reportError) {
        console.error(`Could not write the signing report: ${reportError.message}`);
      }
    }
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
