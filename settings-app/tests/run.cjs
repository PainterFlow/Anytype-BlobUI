const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function existingFile(candidate) {
  if (!candidate) return null;
  try {
    return fs.statSync(candidate).isFile() ? candidate : null;
  } catch {
    return null;
  }
}

function playwrightChromium() {
  try {
    const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
    return existingFile(chromium.executablePath());
  } catch {
    return null;
  }
}

function discoverChrome() {
  const programFiles = process.env.PROGRAMFILES || 'C:/Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)';
  const candidates = [
    process.env.CHROME_PATH,
    playwrightChromium(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.join(process.env.HOME || '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    path.join(programFiles, 'Google/Chrome/Application/chrome.exe'),
    path.join(programFilesX86, 'Google/Chrome/Application/chrome.exe'),
  ];
  return candidates.map(existingFile).find(Boolean) || null;
}

const chrome = discoverChrome();
if (!chrome) {
  console.error('Chrome or Chromium is required; set CHROME_PATH or install Playwright Chromium.');
  process.exit(1);
}
process.env.CHROME_PATH = chrome;

const testsDirectory = __dirname;
const tests = fs.readdirSync(testsDirectory)
  .filter(name => name.endsWith('.test.cjs'))
  .sort()
  .map(name => path.join(testsDirectory, name));
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=2', ...tests], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(result.status ?? 1);
