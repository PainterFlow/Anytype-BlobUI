# Anytype BlobUI

BlobUI is a custom CSS theme for Anytype with a Windows Settings app. Customize accents, fonts, space banners, calendar colors, text effects, and hover previews without editing CSS by hand.

Made by @PainterFlow11.

## Install on Windows

1. Install Anytype and open it once.
2. Download and run `blobui-installer.exe` from the [latest published release](https://github.com/PainterFlow/Anytype-BlobUI/releases/latest).
3. Select the Anytype data folder and a separate empty folder for the BlobUI app.
4. Open BlobUI from the Start menu and complete onboarding. The API key is optional.
5. In Anytype, enable File > Apply Custom CSS. Save your appearance choices in BlobUI, then reload Anytype with Ctrl+R.

## Developer guide

The in-app [Dev Guide](settings-app/markdowns/dev-guide.md) covers local setup, build commands, release notes, and the GitHub workflow. Maintainer-only Mozilla signing setup is documented in [docs/amo-signing-setup.md](docs/amo-signing-setup.md).

## Build from source

On Windows with Rust and the Windows C++ build tools installed, run these commands from the repository root.

```powershell
.\scripts\Build-App.ps1 -s -c
.\scripts\Build-Installer.ps1
```

See the [Dev Guide](settings-app/markdowns/dev-guide.md) for local setup, build commands, and the GitHub workflow.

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

## Anyblob integration

Anyblob connects Codex to Anytype through the `blob-ui mcp` command. On Windows, the regular Settings app executable provides this entrypoint and uses its running app bridge. Linux uses the separate BlobUI Headless executable, which connects to Anytype CLI and starts `anytype serve` in the background when the API is unavailable. This repository supplies the Codex plugin marketplace. BlobUI applies access, file, and approval rules globally per space. Read the [setup guide](settings-app/markdowns/anyblob-guide.md) and [plugin reference](codex-plugin/src/README.md) for setup steps and the complete tool list.

To rebuild the platform launcher and package the current checkout as `codex-plugin/dist/anyblob.zip` for a local development marketplace, use the opt-in flag:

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
