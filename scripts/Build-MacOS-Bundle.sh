#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
workspaceRoot=$(cd -- "$script_dir/.." && pwd -P)
project="$workspaceRoot/settings-app"
target=${BLOBUI_BUILD_TARGET:-aarch64-apple-darwin}
anyblob=0
while (($#)); do
    case "$1" in
        --target) shift; (($#)) || { echo 'Missing value for --target.' >&2; exit 2; }; target=$1 ;;
        --target=*) target=${1#--target=} ;;
        -anyblob|--anyblob) anyblob=1 ;;
        -h|--help) printf 'Usage: %s [--anyblob] [--target aarch64-apple-darwin]\n' "$0"; exit 0 ;;
        *) printf 'Unknown Build-MacOS-Bundle argument: %s\n' "$1" >&2; exit 2 ;;
    esac
    shift
done
[[ $target == *apple-darwin ]] || { printf 'macOS bundles require an Apple Darwin target: %s\n' "$target" >&2; exit 1; }
for tool in node npm cargo rustc ditto hdiutil codesign plutil xcrun; do
    command -v "$tool" >/dev/null 2>&1 || { printf 'Required macOS build tool is missing: %s\n' "$tool" >&2; exit 1; }
done
if ((anyblob)); then
    command -v zip >/dev/null 2>&1 || { printf '%s\n' 'zip is required to package Anyblob.' >&2; exit 1; }
fi
[[ -x $project/node_modules/.bin/tauri ]] || { printf '%s\n' 'The Tauri CLI is missing. Run npm ci in settings-app first.' >&2; exit 1; }
(
    cd "$project"
    args=(build --target "$target" --bundles app dmg)
    if [[ ${BLOBUI_MACOS_NO_SIGN:-0} == 1 ]]; then args+=(--no-sign); fi
    "./node_modules/.bin/tauri" "${args[@]}"
)
bundle="$project/target/$target/release/bundle"
app="$bundle/macos/BlobUI Settings.app"
dmg="$bundle/dmg/BlobUI Settings_"*".dmg"
[[ -d $app ]] || { printf 'The macOS app bundle was not created under %s\n' "$bundle/macos" >&2; exit 1; }
plutil -lint "$app/Contents/Info.plist" >/dev/null
[[ -x $app/Contents/MacOS/blobui-settings ]] || { printf '%s\n' 'The app bundle is missing its Settings executable.' >&2; exit 1; }
[[ -x $app/Contents/MacOS/blob-ui ]] || { printf '%s\n' 'The app bundle is missing its Anyblob MCP sidecar.' >&2; exit 1; }
if [[ ${BLOBUI_MACOS_NO_SIGN:-0} != 1 ]]; then
    codesign --verify --deep --strict "$app"
fi
compgen -G "$bundle/dmg/*.dmg" >/dev/null || { printf 'The DMG was not created under %s\n' "$bundle/dmg" >&2; exit 1; }
if ((anyblob)); then
    "$script_dir/Build-Codex.sh"
    printf 'Anyblob development package is ready at %s. The flag did not install Anyblob, register a marketplace, or write Codex cache or settings.\n' "$workspaceRoot/codex-plugin/dist/anyblob.zip"
fi
printf 'macOS bundle created: %s\n' "$app"
printf 'macOS DMG created under: %s\n' "$bundle/dmg"
