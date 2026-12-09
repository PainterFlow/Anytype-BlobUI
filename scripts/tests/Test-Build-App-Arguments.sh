#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
workspaceRoot=$(cd -- "$script_dir/../.." && pwd -P)
mkdir -p "$workspaceRoot/.test-run"
fixture=$(mktemp -d "$workspaceRoot/.test-run/build-app-arguments.XXXXXX")
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture/scripts" "$fixture/settings-app/markdowns" "$fixture/bin" "$fixture/.test-run" "$fixture/codex-plugin/src"
cp "$workspaceRoot/scripts/Build-App.sh" "$workspaceRoot/scripts/Build-MacOS-Bundle.sh" "$workspaceRoot/scripts/Build-Codex.sh" "$workspaceRoot/scripts/Restore-ProcessEnvironment.sh" "$workspaceRoot/scripts/Workspace-Build-Paths.sh" "$workspaceRoot/scripts/Rust-Toolchain.sh" "$fixture/scripts/"
echo fixture > "$fixture/settings-app/Cargo.toml"
echo guide > "$fixture/settings-app/markdowns/dev-guide.md"
echo headless guide > "$fixture/settings-app/markdowns/anyblob-guide.md"
echo kanban guide > "$fixture/settings-app/markdowns/kanban-calc-guide.md"
echo notes > "$fixture/settings-app/markdowns/changelogs.md"
echo 'images: []' > "$fixture/settings-app/markdowns/md-images.yaml"
echo '{"name":"anyblob"}' > "$fixture/codex-plugin/src/plugin.json"

host_target=x86_64-unknown-linux-gnu
cat > "$fixture/bin/git" <<'SH'
#!/usr/bin/env bash
echo testcommit
SH
cat > "$fixture/bin/node" <<'SH'
#!/usr/bin/env bash
exit 0
SH
cat > "$fixture/bin/rustc" <<'SH'
#!/usr/bin/env bash
echo "host: $BLOBUI_BUILD_TARGET"
SH
cat > "$fixture/bin/npm" <<'SH'
#!/usr/bin/env bash
if [[ $1 == run && $2 == build ]]; then
    mkdir -p frontend-dist
    cp "$BLOBUI_TEST_ROOT/settings-app/markdowns/dev-guide.md" frontend-dist/dev-guide.md
    cp "$BLOBUI_TEST_ROOT/settings-app/markdowns/anyblob-guide.md" frontend-dist/anyblob-guide.md
    cp "$BLOBUI_TEST_ROOT/settings-app/markdowns/kanban-calc-guide.md" frontend-dist/kanban-calc-guide.md
fi
SH
cat > "$fixture/bin/cargo" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$BLOBUI_CARGO_LOG"
target=${BLOBUI_BUILD_TARGET:-unknown}
previous=
for arg in "$@"; do
    if [[ $previous == --target ]]; then target=$arg; fi
    previous=$arg
done
release="$CARGO_TARGET_DIR/$target/release"
mkdir -p "$release"
settings_name=blobui-settings
headless_name=blob-ui
if [[ $target == *windows* ]]; then
    settings_name=blobui-settings.exe
    headless_name=blob-ui.exe
fi
cat > "$release/$settings_name" <<'APP'
#!/usr/bin/env bash
echo "$*" > "$BLOBUI_LAUNCH_LOG"
APP
chmod +x "$release/$settings_name"
if [[ " $* " == *' --bins '* && " $* " == *' headless-cli '* ]]; then
    cat > "$release/$headless_name" <<'APP'
#!/usr/bin/env bash
echo headless
APP
    chmod +x "$release/$headless_name"
fi
SH
cat > "$fixture/bin/zip" <<'SH'
#!/usr/bin/env bash
output=
for arg in "$@"; do
    case "$arg" in
        -*) ;;
        *) if [[ -z $output ]]; then output=$arg; fi ;;
    esac
done
[[ -n $output ]] || exit 1
printf 'fixture zip\n' > "$output"
SH
cat > "$fixture/bin/macos-tool" <<'SH'
#!/usr/bin/env bash
exit 0
SH
for tool in ditto hdiutil codesign plutil xcrun; do
    cp "$fixture/bin/macos-tool" "$fixture/bin/$tool"
done
rm "$fixture/bin/macos-tool"
cat > "$fixture/scripts/Prepare-MacOS-Bundle.sh" <<'SH'
target=${TAURI_ENV_TARGET_TRIPLE:?target is required}
root=${BLOBUI_TEST_ROOT:?fixture root is required}
source="$root/mcp-server/target/$target/release"
mkdir -p "$source" "$root/settings-app/bin"
printf 'macos sidecar\n' > "$source/blobui-mcp"
cp -f "$source/blobui-mcp" "$root/settings-app/bin/blob-ui-$target"
chmod 755 "$root/settings-app/bin/blob-ui-$target"
SH
mkdir -p "$fixture/settings-app/node_modules/.bin"
cat > "$fixture/settings-app/node_modules/.bin/tauri" <<'SH'
#!/usr/bin/env bash
target=aarch64-apple-darwin
previous=
for arg in "$@"; do
    if [[ $previous == --target ]]; then target=$arg; fi
    previous=$arg
done
bundle="$BLOBUI_TEST_ROOT/settings-app/target/$target/release/bundle"
app="$bundle/macos/BlobUI Settings.app/Contents/MacOS"
mkdir -p "$app" "$bundle/dmg"
printf '#!/usr/bin/env bash\nexit 0\n' > "$app/blobui-settings"
printf '#!/usr/bin/env bash\nexit 0\n' > "$app/blob-ui"
chmod +x "$app/blobui-settings" "$app/blob-ui"
printf 'dmg\n' > "$bundle/dmg/BlobUI Settings_$target.dmg"
SH
chmod +x "$fixture/bin/"* "$fixture/settings-app/node_modules/.bin/tauri"

export PATH="$fixture/bin:$PATH"
export BLOBUI_BUILD_TARGET="$host_target"
export BLOBUI_BUILD_ONLY=0
export BLOBUI_TEST_ROOT="$fixture"
export BLOBUI_LAUNCH_LOG="$fixture/launch.log"
export BLOBUI_CARGO_LOG="$fixture/cargo.log"
: > "$BLOBUI_CARGO_LOG"
archive="$fixture/codex-plugin/dist/anyblob.zip"
run_build() { "$fixture/scripts/Build-App.sh" "$@" >/dev/null; }

run_build --silent
[[ -f $fixture/settings-app/dist/.blobui-background-next && ! -e $BLOBUI_LAUNCH_LOG ]] || { echo '--silent did not queue background mode without launching.' >&2; exit 1; }
[[ $(cat "$fixture/settings-app/dist/kanban-calc-guide.md") == 'kanban guide' ]] || { echo 'The Kanban calculation guide was not copied beside the Settings executable.' >&2; exit 1; }
[[ ! -e $archive ]] || { echo 'The default Build-App build packaged Anyblob.' >&2; exit 1; }
run_build -n
[[ -f $fixture/settings-app/dist/.blobui-onboarding-next ]] || { echo '-n did not queue onboarding.' >&2; exit 1; }
run_build -b -n
[[ -f $fixture/settings-app/dist/.blobui-background-next && -f $fixture/settings-app/dist/.blobui-onboarding-next ]] || { echo 'Combined deferred settings were not queued.' >&2; exit 1; }
rm -f "$BLOBUI_LAUNCH_LOG"
run_build -s -n
for _ in {1..50}; do [[ -f $BLOBUI_LAUNCH_LOG ]] && break; sleep 0.02; done
[[ $(cat "$BLOBUI_LAUNCH_LOG") == --onboarding ]] || { echo '-s -n did not launch with onboarding.' >&2; exit 1; }
rm -f "$BLOBUI_LAUNCH_LOG"
run_build -s -b -n
for _ in {1..50}; do [[ -f $BLOBUI_LAUNCH_LOG ]] && break; sleep 0.02; done
[[ $(cat "$BLOBUI_LAUNCH_LOG") == '--onboarding --background' ]] || { echo 'Silent launch arguments differ.' >&2; exit 1; }
if "$fixture/scripts/Build-App.sh" --invalid >/dev/null 2>&1; then
    echo 'Unknown Build-App options were accepted.' >&2
    exit 1
fi

linux_target=x86_64-unknown-linux-gnu
cargo_calls_before=$(wc -l < "$BLOBUI_CARGO_LOG")
run_build --target "$linux_target" --anyblob
cargo_calls_after=$(wc -l < "$BLOBUI_CARGO_LOG")
((cargo_calls_after == cargo_calls_before + 1)) || { echo '--anyblob duplicated the Linux Rust build.' >&2; exit 1; }
last_cargo=$(tail -n 1 "$BLOBUI_CARGO_LOG")
[[ $last_cargo == *'--features headless-cli'* && $last_cargo == *'--bins'* ]] || { echo '--anyblob did not build the Linux launcher in the same Cargo invocation.' >&2; exit 1; }
linux_launcher="$fixture/settings-app/dist/headless-cli/blob-ui"
[[ -x $linux_launcher ]] || { echo '--anyblob did not stage the Linux MCP launcher.' >&2; exit 1; }
cmp -s "$fixture/settings-app/target/$linux_target/release/blob-ui" "$linux_launcher" || { echo 'The staged Linux launcher differs from the newly built executable.' >&2; exit 1; }
[[ -f $archive ]] || { echo '--anyblob did not package Anyblob for Linux.' >&2; exit 1; }

mac_target=aarch64-apple-darwin
rm -f "$archive"
run_build --target "$mac_target" --anyblob
mac_sidecar="$fixture/settings-app/bin/blob-ui-$mac_target"
[[ -f $mac_sidecar ]] || { echo '--anyblob did not prepare the macOS MCP sidecar.' >&2; exit 1; }
cmp -s "$fixture/mcp-server/target/$mac_target/release/blobui-mcp" "$mac_sidecar" || { echo 'The macOS MCP sidecar differs from the newly built executable.' >&2; exit 1; }
[[ -f $archive ]] || { echo '--anyblob did not package Anyblob for macOS.' >&2; exit 1; }

rm -f "$archive"
"$fixture/scripts/Build-MacOS-Bundle.sh" --target "$mac_target" >/dev/null
[[ ! -e $archive ]] || { echo 'The default macOS bundle build packaged Anyblob.' >&2; exit 1; }
"$fixture/scripts/Build-MacOS-Bundle.sh" --target "$mac_target" --anyblob >/dev/null
[[ -f "$fixture/settings-app/target/$mac_target/release/bundle/macos/BlobUI Settings.app/Contents/MacOS/blob-ui" ]] || { echo 'The macOS bundle is missing its Anyblob MCP sidecar.' >&2; exit 1; }
[[ -f $archive ]] || { echo 'The macOS bundle --anyblob build did not package Anyblob.' >&2; exit 1; }
if "$fixture/scripts/Build-MacOS-Bundle.sh" --invalid >/dev/null 2>&1; then
    echo 'Unknown Build-MacOS-Bundle options were accepted.' >&2
    exit 1
fi

echo 'Build-App silent, onboarding, and Anyblob argument checks passed.'
