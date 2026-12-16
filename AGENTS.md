# Agent guide

## Required rules

- Never modify files outside this workspace.
- Preserve existing changes. Check `git status` and the relevant diff before editing, and never revert work you did not create.
- Never terminate, restart, or automate the user's running Anytype instance.
- Do not run live app smoke tests without explicit permission. Use isolated workspace fixtures for validation.
- Keep previews and validation in dark mode. Never switch the user's apps or system to light mode.
- Anytype API v1 is banned. Use API v2 and the native bridge.
- Never modify files under `./settings-app/markdowns/*` unless explicitly requested in the prompt.
- Do not commit secrets, API keys, tokens, or personal Anytype data. Do not weaken signing, permission, release, or validation controls.
- Only use Liquid Glass Glisse UI and its skills when explicitly requested.
- Do not edit generated output directly, including `dist/`, `settings-app/frontend-dist/`, `settings-app/target/`, and `installer/target/`.

## Repository map

- `Dev/` contains the source CSS modules for the Anytype theme.
- `assets/` contains static theme assets such as space banners.
- `settings-app/` is the Tauri Settings app. `settings-app/ui/` is the React frontend, `settings-app/src/` is the Rust backend, and `settings-app/tests/` contains browser and frontend behavior tests.
- `browser-extension/` is the Blob-Pages Manifest V3 browser extension for Chromium and Firefox. It applies BlobUI theme preferences to public Anytype pages and communicates with the BlobUI native host.
- `mcp-server/` is the Rust Anyblob MCP server and tool catalog.
- `codex-plugin/` is the Anyblob Codex plugin package, including metadata, skills, and package tests.
- `installer/` is the native Windows installer.
- `scripts/` contains build and validation scripts.
- `docs/` contains maintainer references for releases, signing, validation, and feature design.

## Blob-Pages browser extension

- `browser-extension/src/content.js` and `content.css` run at document start on `https://any.coop/*`. They theme public Anytype pages, apply local overrides, hide the watermark when enabled, and expose the compact settings menu.
- `browser-extension/src/background.js` owns native messaging to `com.blobui.blobpages`, browser preference storage, Firefox consent handling, version reporting, and bookmark synchronization.
- Respect Firefox data collection consent. If a required grant is missing, keep data local and do not send settings or bookmark information to the native host for that category.
- `manifest.chromium.json` and `manifest.firefox.json` are the extension manifest templates. `build.mjs` substitutes the version, validates icons and metadata, derives install metadata, and writes `dist/blob-pages`.
- The Settings build copies the Settings executable as the Blob-Pages native host. Changes to native messaging therefore span both `browser-extension/` and `settings-app/src/`.
- Read `docs/amo-signing-setup.md` before touching Firefox signing or publishing automation. Mozilla submission is maintainer-only and must never be run as a local validation step.
- The public Firefox store listing is [Blob-Pages on addons.mozilla.org](https://addons.mozilla.org/en-US/firefox/addon/blob-pages/).

## UI requirements

- Before UI work, read `./settings-app/UI_REFERENCE.md` and follow Anytype's UI philosophy, measurements, spacing, control behavior, and dark theme.
- Use the shared Settings controls, tabs, dialogs, select pickers, scrollbars, native-service boundary, and Save or Undo draft patterns already present in `settings-app/ui/`.
- Preserve keyboard access, focus behavior, reduced motion, draft state, and narrow layouts. Do not navigate the Settings webview to external websites.
- Keep browser extension controls visually consistent with Anytype publications while remaining lightweight enough to run at document start.

## Build and validation

- Batch changes, run focused checks first, then build once before handoff. Rebuild only for a compile failure or a material change that requires it.
- After implementing a feature, run the relevant tests and compile or build the affected app once before handoff.
- Build the Settings app with `scripts/Build-App.ps1 -s -c`. For agent validation, set the `BLOBUI_BUILD_ONLY` environment variable to `1` first so the script does not close or launch Settings.
- Build the installer with `scripts/Build-Installer.ps1`. Add `-PackageRelease` only when release package validation is requested.
- From `settings-app`, use `npm run build` for the frontend, `npm run test:ui` for component tests, and `npm test` for behavior tests. The behavior suite requires Chrome or Chromium.
- For Blob-Pages content or popup changes, run `node --test settings-app/tests/blob-pages-extension.test.cjs`. For background, consent, native messaging, or bookmark sync changes, also run `node --test settings-app/tests/blob-pages-background.test.cjs`. Build packages with `scripts/Build-BlobPages.ps1`.
- For Firefox signing or publishing script changes, run `node --test settings-app/tests/amo-signing.test.cjs`. These tests use offline fixtures.
- For Anyblob MCP changes, run `cargo test --locked --manifest-path mcp-server/Cargo.toml` and the focused Settings native tests for the changed area. Validate plugin packaging with `scripts/Build-Codex.ps1` when plugin metadata, skills, or launcher behavior changes.
- Do not run live Anytype validation scripts without explicit permission. Isolated HTTP fixtures and workspace copies are the default.

## Versions and releases

- Do not create tags, publish releases, submit browser store updates, or bump app or headless release versions unless explicitly requested.
- App release metadata lives in `blobui-release.json`. Headless metadata lives in `blobui-headless-release.json`.
- When modifying Anyblob behavior or its MCP/API integration, bump the final digit of the Anyblob `x.y.z` version in the last edit, even when no exact version was specified. If the user specifies an exact version, use that version. Settings UI changes that only expose existing Anyblob behavior do not require a bump.
- Keep Anyblob versions synchronized in `mcp-server/Cargo.toml`, `mcp-server/Cargo.lock`, `settings-app/Cargo.lock`, `codex-plugin/src/plugin.json`, and `codex-plugin/src/.codex-plugin/plugin.json`.
- When changing Blob-Pages extension behavior, manifests, permissions, consent, native messaging, bookmark sync, or packaging, bump the final digit in `browser-extension/version.json` unless the user specifies an exact version. Documentation-only and test-only changes do not require this bump.
- Firefox add-on versions cannot be reused on AMO. Never reserve a store-bound version by signing it as unlisted.

## Branch synchronization

- `dev` must contain every feature and bugfix on `main`, plus ongoing development work.
- Target feature and bugfix pull requests at `dev`. Release `main` from `dev`.
- If a fix lands directly on `main`, merge `main` into `dev` before continuing development, then merge `dev` into active feature branches.
- Before handoff, verify that `origin/main` is an ancestor of `dev` and that `dev` is an ancestor of the active feature branch. Preserve both branches' features when resolving conflicts.

## Reference documents

- `README.md` covers installation, source builds, and the Anyblob integration overview.
- `settings-app/markdowns/dev-guide.md` covers contributor setup and build commands. Read it as needed, but do not edit it without explicit permission.
- `settings-app/markdowns/anyblob-guide.md` and `codex-plugin/src/README.md` document the user-facing Anyblob setup and tools.
- `docs/` contains feature validation notes. Treat old validation counts as historical context, not as a substitute for current checks.
