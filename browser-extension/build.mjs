import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sourceRoot = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(sourceRoot, "..");
const outputRoot = path.resolve(process.argv[2] || path.join(workspaceRoot, "dist", "blob-pages"));
const versionPath = path.join(sourceRoot, "version.json");
const srcDirectory = path.join(sourceRoot, "src");
const versionMetadata = readJson(versionPath);
const version = versionMetadata?.version;

if (versionMetadata?.formatVersion !== 1 || !/^\d+\.\d+\.\d+$/.test(String(version || ""))) {
  throw new Error("browser-extension/version.json must contain formatVersion 1 and an X.Y.Z version.");
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function assertInsideWorkspace(file) {
  const relative = path.relative(workspaceRoot, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Refusing to write outside the workspace: ${file}`);
  }
}

function assertNoLinks(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Refusing to package a symbolic link: ${file}`);
    if (entry.isDirectory()) assertNoLinks(file);
  }
}

function copyFile(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function chromiumExtensionId(key) {
  const digest = crypto.createHash("sha256").update(Buffer.from(key, "base64")).digest();
  const alphabet = "abcdefghijklmnop";
  let id = "";
  for (const byte of digest.subarray(0, 16)) {
    id += alphabet[byte >> 4] + alphabet[byte & 15];
  }
  return id;
}

assertInsideWorkspace(outputRoot);
assertNoLinks(srcDirectory);

for (const target of ["chromium", "firefox"]) {
  const targetDirectory = path.join(outputRoot, "extension", target);
  fs.rmSync(targetDirectory, { recursive: true, force: true });
  fs.mkdirSync(targetDirectory, { recursive: true });

  const manifestTemplate = readJson(path.join(srcDirectory, `manifest.${target}.json`));
  const manifestText = JSON.stringify(manifestTemplate, null, 2).replaceAll("@BLOB_PAGES_VERSION@", version);
  const manifest = JSON.parse(manifestText);
  if (manifest.version !== version) throw new Error(`The ${target} manifest did not receive the Blob-Pages version.`);
  if (manifest.manifest_version !== 3) throw new Error(`The ${target} manifest must use Manifest V3.`);
  if (!Array.isArray(manifest.content_scripts) || manifest.content_scripts.length !== 1) {
    throw new Error(`The ${target} manifest must contain exactly one content script entry.`);
  }
  fs.writeFileSync(path.join(targetDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  for (const file of ["background.js", "content.js", "content.css"]) {
    copyFile(path.join(srcDirectory, file === "content.css" ? "content.css" : file), path.join(targetDirectory, file));
  }
  for (const size of [16, 32, 48, 96, 128]) {
    const icon = `icon-${size}.png`;
    copyFile(path.join(srcDirectory, "icons", icon), path.join(targetDirectory, "icons", icon));
  }
  if (target === "firefox") {
    for (const file of ["firefox-consent.html", "firefox-consent.js"]) {
      copyFile(path.join(srcDirectory, file), path.join(targetDirectory, file));
    }
  }
}

const chromiumManifest = readJson(path.join(outputRoot, "extension", "chromium", "manifest.json"));
const firefoxManifest = readJson(path.join(outputRoot, "extension", "firefox", "manifest.json"));
const metadata = {
  formatVersion: 1,
  version,
  nativeHostName: "com.blobui.blobpages",
  chromiumExtensionId: chromiumExtensionId(chromiumManifest.key),
  firefoxExtensionId: firefoxManifest.browser_specific_settings?.gecko?.id || "",
  hostExecutable: process.platform === "win32" ? "bin/blob-pages-host.exe" : "bin/blob-pages-host",
};
if (!/^[a-p]{32}$/.test(metadata.chromiumExtensionId)) throw new Error("The Chromium extension ID could not be derived from its manifest key.");
if (!metadata.firefoxExtensionId) throw new Error("The Firefox extension ID is missing.");
fs.writeFileSync(path.join(outputRoot, "install-metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
for (const target of ["chromium", "firefox"]) {
  fs.writeFileSync(path.join(outputRoot, "extension", target, "blob-pages-install-metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
}
console.log(`Blob-Pages ${version} built at ${outputRoot}`);
