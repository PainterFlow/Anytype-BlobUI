import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createAmoJwt, parseZipEntries, readProjectExpectations } from "./sign-amo.mjs";

const origin = "https://addons.mozilla.org";
const addonId = "blob-pages@blobui";
const versionsPath = "/api/v5/addons/addon/" + encodeURIComponent(addonId) + "/versions/";
const uploadPath = "/api/v5/addons/upload/";
const stableVersion = /^\d+\.\d+\.\d+$/;
const uuidPattern = /^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i;
const maxZipBytes = 20 * 1024 * 1024;

export function verifyPackage(bytes, expectedHash, version) {
  if (!stableVersion.test(version)) throw new Error("Expected an X.Y.Z extension version.");
  if (!bytes.length || bytes.length > maxZipBytes || !/^[a-f0-9]{64}$/.test(expectedHash ?? "") ||
      createHash("sha256").update(bytes).digest("hex") !== expectedHash) {
    throw new Error("Firefox ZIP size or SHA-256 does not match the release build.");
  }
  const entries = parseZipEntries(bytes);
  const manifest = JSON.parse(entries.get("manifest.json").data.toString("utf8"));
  if (manifest.manifest_version !== 3 || manifest.version !== version ||
      manifest.browser_specific_settings?.gecko?.id !== addonId ||
      [...entries.keys()].some(name => name.toUpperCase().startsWith("META-INF/"))) {
    throw new Error("Expected the unsigned Blob-Pages Firefox package for this release.");
  }
}

function createRequest(apiKey, apiSecret, fetchImpl) {
  return async function request(operation, path, { method = "GET", ...options } = {}) {
    // All destinations are constructed here from fixed paths, integers or validated UUIDs.
    // Never use a response-provided status URL, or forward a token on a redirect.
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith("/api/v5/addons/")) {
      throw new Error("Unexpected Mozilla API destination.");
    }
    let response;
    try {
      response = await fetchImpl(url, {
        ...options,
        method,
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        headers: { ...options.headers, Authorization: "JWT " + createAmoJwt(apiKey, apiSecret) },
      });
    } catch {
      throw new Error("Mozilla " + operation + " failed or timed out; inspect Developer Hub before retrying.");
    }
    if (!response.ok) {
      // Do not echo remote response bodies or credentials into CI logs.
      throw new Error("Mozilla " + operation + " returned HTTP " + response.status + "; see Developer Hub.");
    }
    try {
      return await response.json();
    } catch {
      throw new Error("Mozilla " + operation + " did not return valid JSON.");
    }
  };
}

async function findExistingVersion(request, version) {
  let hasListedVersion = false;
  for (let page = 1; page <= 50; page += 1) {
    const data = await request("versions lookup", versionsPath + "?filter=all_with_unlisted&page_size=50&page=" + page);
    if (!Array.isArray(data?.results) || !Object.hasOwn(data, "next")) {
      throw new Error("Mozilla returned an unexpected versions list.");
    }
    for (const item of data.results) {
      if (item?.channel === "listed") hasListedVersion = true;
      if (item?.version !== version) continue;
      if (item.channel !== "listed") {
        throw new Error("Version " + version + " is already used outside the listed channel. Bump browser-extension/version.json.");
      }
      if (item.is_disabled === true || item.file?.status === "disabled") {
        throw new Error("Listed version " + version + " exists but is disabled. Inspect Developer Hub.");
      }
      return true;
    }
    if (data.next === null) {
      if (!hasListedVersion) throw new Error("Complete the first public Blob-Pages listing in Developer Hub before enabling CI.");
      return false;
    }
  }
  throw new Error("Mozilla version lookup exceeded its page limit; no upload was made.");
}

export async function publishListed({
  bytes, expectedHash, version, apiKey, apiSecret, fetchImpl = globalThis.fetch, sleep = delay,
}) {
  verifyPackage(bytes, expectedHash, version);
  if (!apiKey || !apiSecret) throw new Error("Configure fresh AMO credentials in the amo-publishing environment.");
  const request = createRequest(apiKey, apiSecret, fetchImpl);
  if (await findExistingVersion(request, version)) return "already-listed";

  const form = new FormData();
  form.set("channel", "listed");
  form.set("upload", new Blob([bytes], { type: "application/zip" }), "blob-pages-firefox.zip");
  const upload = await request("upload", uploadPath, { method: "POST", body: form });
  const uuid = upload?.uuid;
  if (typeof uuid !== "string" || !uuidPattern.test(uuid)) throw new Error("Mozilla returned an invalid upload ID.");

  // Poll validation only. The store's review and publication happen asynchronously.
  const statusPath = uploadPath + uuid + "/?full_check=true&addon=" + encodeURIComponent(addonId);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (attempt > 0) await sleep(5_000);
    const status = await request("upload validation", statusPath);
    if (status?.processed !== true) continue;
    if (status.valid !== true || status.channel !== "listed" || status.version !== version ||
        status.uuid !== uuid || status.submitted !== false) {
      throw new Error("Mozilla did not validate the expected listed upload; inspect Developer Hub. No version was submitted.");
    }
    const result = await request("listed version submission", versionsPath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        upload: uuid,
        compatibility: ["firefox"],
        approval_notes: "Blob-Pages connects to the BlobUI desktop native messaging host. See the project release and listing for setup instructions.",
      }),
    });
    if (result?.version !== version || result.channel !== "listed") {
      throw new Error("Mozilla did not confirm the expected version; inspect Developer Hub before retrying.");
    }
    return "submitted";
  }
  throw new Error("Mozilla upload validation timed out; no version was submitted.");
}

async function main() {
  const zipPath = "dist/blob-pages-firefox.zip";
  if ((await stat(zipPath)).size > maxZipBytes) throw new Error("Firefox ZIP exceeds the release size limit.");
  const { version } = readProjectExpectations();
  const outcome = await publishListed({
    bytes: await readFile(zipPath),
    expectedHash: process.env.FIREFOX_ZIP_SHA256,
    version,
    apiKey: process.env.AMO_API_KEY,
    apiSecret: process.env.AMO_API_SECRET,
  });
  const message = outcome === "submitted"
    ? "submitted to Mozilla; this does not confirm public availability."
    : "already exists on the listed channel; skipped submission.";
  console.log("Blob-Pages " + version + " " + message);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
