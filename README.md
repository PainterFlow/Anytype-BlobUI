# Anytype BlobUI

BlobUI is a custom CSS theme and companion app for Anytype. Customize accents, fonts, space banners, calendar colors, Kanban calculations, text effects, hover previews, web embeds, and quality-of-life interface options without editing CSS by hand.

The repository also contains Blob-Pages, a browser extension for public Anytype pages, and Anyblob, a Codex integration for permitted Anytype content.

Made by @PainterFlow11.

## Included components

- BlobUI Settings is the Windows app that writes and manages the Anytype custom CSS.
- Blob-Pages is a Manifest V3 extension for Firefox and Chromium browsers. It themes public Anytype publications, adds compact appearance controls, and can sync browser bookmarks with a selected Anytype space through the local BlobUI host.
- Anyblob connects Codex to Anytype through MCP. BlobUI enforces space permissions, file access, approvals, and Anytype API v2 usage.
- BlobUI Headless provides the `blob-ui` command for Linux and headless Anyblob installations.

## Install BlobUI on Windows

1. Install Anytype and open it once.
2. Download and run `blobui-installer.exe` from the [latest published release](https://github.com/PainterFlow/Anytype-BlobUI/releases/latest).
3. Select the Anytype data folder and a separate empty folder for the BlobUI app.
4. Open BlobUI from the Start menu and complete onboarding. The API key is optional for appearance features.
5. In Anytype, enable File > Apply Custom CSS. Save your appearance choices in BlobUI, then reload Anytype with Ctrl+R.

## Install Blob-Pages

Blob-Pages works with the BlobUI Settings app. Install BlobUI first if you want synchronized settings or bookmark sync.

### Firefox

Install the extension from [Blob-Pages on addons.mozilla.org](https://addons.mozilla.org/en-US/firefox/addon/blob-pages/).

### Chromium browsers

Blob-Pages is not currently published to the Chrome Web Store.

1. Download `blob-pages-chromium.zip` from [GitHub Releases](https://github.com/PainterFlow/Anytype-BlobUI/releases).
2. Extract the ZIP to a permanent folder.
3. Open `chrome://extensions` and enable Developer mode.
4. Choose Load unpacked and select the extracted folder.

After installation, open Integrations > Blob-Pages in BlobUI Settings and enable the integration. The Settings page shows the extension connection and version. Bookmark sync can be enabled there with a sync direction and default space. Firefox also requires the matching extension data-sharing permission before settings or bookmarks can be shared with the local BlobUI host.

## Documentation

| Guide | Covers |
| --- | --- |
| [Blob-Pages installation](settings-app/markdowns/blob-pages-guide.md) | Browser installation, update, and consent troubleshooting |
| [Anyblob setup](settings-app/markdowns/anyblob-guide.md) | Codex setup, permissions, headless use, and troubleshooting |
| [Anyblob tool reference](codex-plugin/src/README.md) | Complete MCP tool and skill reference |
| [Kanban calculations](settings-app/markdowns/kanban-calc-guide.md) | Formula syntax, aggregation, display, and publication |
| [Custom themes](settings-app/markdowns/custom-themes-guide.md) | Creating and sharing custom themes |
| [Developer guide](settings-app/markdowns/dev-guide.md) | Local setup, build commands, versions, and GitHub workflow |
| [Mozilla signing setup](docs/amo-signing-setup.md) | Maintainer-only Firefox release and signing infrastructure |

Additional feature and validation notes live in [docs/](docs/). These notes are maintainer references and do not replace current validation.

## Privacy and integration boundaries

- Saved Anytype API keys remain in BlobUI's native backend and are not exposed to browser extension code.
- Anytype API v1 is not used. Anyblob and metadata features use API v2.
- Blob-Pages runs its content script only on public `https://any.coop/` pages. It uses native messaging to the local BlobUI host.
- Bookmark sync is optional. Firefox consent and the BlobUI bookmark switch both control whether bookmark data is read or synchronized.
- Live Anytype validation is not part of normal development. Default automated tests use isolated fixtures.

## Build from source

Windows development requires Git, Node.js LTS, Rust stable for `x86_64-pc-windows-msvc`, and Visual Studio Build Tools with the Desktop development with C++ workload and a Windows SDK.

From the repository root, build the Settings app and installer with these commands.

```powershell
.\scripts\Build-App.ps1 -s -c
.\scripts\Build-Installer.ps1
```

`Build-App` installs pinned frontend dependencies, builds the React frontend, compiles the Rust app, packages Blob-Pages, and prepares the native messaging and MCP launchers. Set the `BLOBUI_BUILD_ONLY` environment variable to `1` when validation must compile without closing or starting Settings.

Useful focused commands include these.

```powershell
# Build both browser extension packages
.\scripts\Build-BlobPages.ps1

# Build one browser package
.\scripts\Build-BlobPages.ps1 -Target chromium
.\scripts\Build-BlobPages.ps1 -Target firefox

# Validate and package the Anyblob plugin
.\scripts\Build-Codex.ps1
```

Frontend and browser tests run from `settings-app` after `npm ci`.

```powershell
npm run build
npm run test:ui
npm test
node --test tests/blob-pages-extension.test.cjs
node --test tests/blob-pages-background.test.cjs
```

The behavior suite requires Chrome or Chromium. Rust MCP tests use this command.

```powershell
cargo test --locked --manifest-path mcp-server/Cargo.toml
```

## Repository layout

- `Dev/` contains the source CSS modules for the Anytype theme.
- `settings-app/` contains the Tauri backend, React frontend, guides, and tests.
- `browser-extension/` contains the Blob-Pages extension source, manifests, build script, and fixtures.
- `mcp-server/` contains the Rust Anyblob MCP server.
- `codex-plugin/` contains the Anyblob plugin metadata, skills, and package tests.
- `installer/` contains the native Windows installer.
- `scripts/` contains build and validation scripts.
- `docs/` contains maintainer design, validation, signing, and release notes.

## Anyblob integration

Anyblob connects Codex to Anytype through the `blob-ui mcp` command. On Windows, the regular Settings app executable provides this entrypoint and uses its running app bridge. Linux uses the separate BlobUI Headless executable, which connects to Anytype CLI and starts `anytype serve` in the background when the API is unavailable. This repository supplies the Codex plugin marketplace. BlobUI applies access, file, and approval rules globally per space. Read the [setup guide](settings-app/markdowns/anyblob-guide.md) and [plugin reference](codex-plugin/src/README.md) for setup steps and the complete tool list.

To rebuild the platform launcher and package the current checkout as `codex-plugin/dist/anyblob.zip` for a local development marketplace, use the opt-in flag.

```powershell
# Windows
.\scripts\Build-App.ps1 -anyblob
```

```bash
# Linux
./scripts/Build-App.sh --anyblob

# macOS unbundled development build
./scripts/Build-App.sh --anyblob

# macOS app and DMG
./scripts/Build-MacOS-Bundle.sh --anyblob
```

The flag itself writes only workspace build outputs and the Anyblob ZIP. It does not install the plugin, register a marketplace, change Codex cache or settings, or restart an app. Launcher outputs are `settings-app/dist/bin/blob-ui.exe` on Windows, `settings-app/dist/headless-cli/blob-ui` on Linux, and the macOS sidecar `settings-app/bin/blob-ui-<rust-target>` or bundled `blob-ui` executable.

## Background development launches

Build with `scripts/Build-App.ps1 -s -c -b` to launch Settings in the background after compilation. Without `-s`, `-b` queues background mode for the next launch without starting the app. The `--silent` spelling is also accepted. Add `-n` to show onboarding on the first foreground reveal. A normal second launch restores the existing window. A second launch with `--background` preserves its current visibility.

## License

Copyright (C) 2026 Adrian Orlik. Original BlobUI material is licensed under
GNU GPL v3 only with an additional author attribution term under section 7(b).
See [LICENSE](LICENSE) for the grant and attribution term and [COPYING](COPYING)
for the full GPL v3 text. Preserve the credit "BlobUI - original author Adrian Orlik"
in the covered material or its displayed legal notices when redistributing it.
Redistribution and commercial use are allowed under these terms; distributed
derivative works must comply with GPL v3, including its corresponding-source
requirements. Third-party material retains its own license terms.

Unless explicitly agreed otherwise, contributions submitted for inclusion in
BlobUI must be licensed under these same terms. Contributors retain copyright
in their contributions and must have permission to submit them.
