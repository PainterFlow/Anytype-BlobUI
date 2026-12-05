#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
workspaceRoot=$(cd -- "$script_dir/.." && pwd -P)
source "$script_dir/Restore-ProcessEnvironment.sh"
source "$script_dir/Workspace-Build-Paths.sh"

development=0
package_release=0
build_channel=main
platform=windows
requested_target=
while (($#)); do
    case "$1" in
        -d|--dev|--development) development=1 ;;
        -PackageRelease|--package-release) package_release=1 ;;
        --platform)
            shift
            (($#)) || { printf '%s\n' 'Missing value for --platform.' >&2; exit 2; }
            platform=$1
            [[ $platform == windows || $platform == macos ]] || { printf '%s\n' 'Platform must be windows or macos.' >&2; exit 2; }
            ;;
        --platform=*) platform=${1#--platform=} ;;
        --target)
            shift
            (($#)) || { printf '%s\n' 'Missing value for --target.' >&2; exit 2; }
            requested_target=$1
            ;;
        --target=*) requested_target=${1#--target=} ;;
        --build-channel)
            shift
            (($#)) || { printf '%s\n' 'Missing value for --build-channel.' >&2; exit 2; }
            build_channel=$1
            [[ $build_channel == main || $build_channel == dev ]] || { printf '%s\n' 'Build channel must be main or dev.' >&2; exit 2; }
            ;;
        -h|--help) printf 'Usage: %s [-d|--development] [--package-release] [--platform windows|macos] [--target TRIPLE] [--build-channel main|dev]\n' "$0"; exit 0 ;;
        *) printf 'Unknown Build-Installer argument: %s\n' "$1" >&2; exit 2 ;;
    esac
    shift
done
[[ $platform == windows || $platform == macos ]] || { printf '%s\n' 'Platform must be windows or macos.' >&2; exit 2; }

manifestPath="$workspaceRoot/installer/Cargo.toml"
versionSource="$workspaceRoot/blobui-release.json"
markdownDirectory="$workspaceRoot/settings-app/markdowns"
changelogSource="$markdownDirectory/changelogs.md"
imageManifest="$markdownDirectory/md-images.yaml"
[[ -f $manifestPath ]] || { printf 'Installer Cargo manifest was not found: %s\n' "$manifestPath" >&2; exit 1; }
[[ -f $versionSource ]] || { printf 'Release version source was not found: %s\n' "$versionSource" >&2; exit 1; }
command -v cargo >/dev/null 2>&1 || { printf '%s\n' 'Cargo is required to build the installer.' >&2; exit 1; }
command -v rustc >/dev/null 2>&1 || { printf '%s\n' 'rustc is required to build the installer.' >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { printf '%s\n' 'Python 3 is required to validate release metadata.' >&2; exit 1; }

settings_exe=blobui-settings.exe
installer_exe=blobui-installer.exe
settings_package_path=settings-app/dist/blobui-settings.exe
mcp_package_path=bin/blob-ui.exe
if [[ $platform == macos ]]; then
    settings_exe=blobui-settings
    installer_exe=blobui-installer
    settings_package_path=settings-app/dist/blobui-settings
    mcp_package_path=bin/blob-ui
fi

if ((package_release)); then
    [[ -f $changelogSource && -f $imageManifest ]] || { printf '%s\n' 'Release notes must include changelogs.md and md-images.yaml.' >&2; exit 1; }
    [[ -f $workspaceRoot/settings-app/dist/$settings_exe ]] || { printf 'Build BlobUI Settings before packaging a %s release.\n' "$platform" >&2; exit 1; }
    command -v zip >/dev/null 2>&1 || { printf '%s\n' 'The zip command is required to create the release package.' >&2; exit 1; }
    if [[ $platform == windows ]]; then
        command -v wine >/dev/null 2>&1 && command -v winepath >/dev/null 2>&1 || { printf '%s\n' 'Wine and winepath are required to validate the Windows release package on Linux.' >&2; exit 1; }
    fi
fi

releaseVersion=$(python3 - "$versionSource" "$build_channel" <<'PY'
import json
import re
import sys

data = json.load(open(sys.argv[1], encoding="utf-8"))
channel = sys.argv[2]
version = data.get("devVersion" if channel == "dev" else "version", "")
pattern = r"dev-[0-9]+\.[0-9]+\.[0-9]+" if channel == "dev" else r"[0-9]+\.[0-9]+\.[0-9]+"
if data.get("formatVersion") != 1 or not re.fullmatch(pattern, version):
    raise SystemExit("Invalid release metadata in blobui-release.json.")
print(version)
PY
)
buildCommit=$(git -C "$workspaceRoot" rev-parse --short HEAD)
if [[ $platform == windows ]]; then
    target=${requested_target:-${BLOBUI_WINDOWS_TARGET:-x86_64-pc-windows-gnu}}
    [[ $target == *windows-gnu ]] || { printf 'Windows shell builds must use a Windows GNU target: %s\n' "$target" >&2; exit 1; }
    mingw_compiler="${target%%-pc-windows-gnu}-w64-mingw32-gcc"
    command -v "$mingw_compiler" >/dev/null 2>&1 || command -v x86_64-w64-mingw32-gcc >/dev/null 2>&1 || {
        printf '%s\n' 'A MinGW-w64 cross-compiler is required. Install the compiler for the selected Windows GNU target.' >&2
        exit 1
    }
else
    target=${requested_target:-${BLOBUI_BUILD_TARGET:-$(rustc -vV | sed -n 's/^host: //p')}}
    [[ $target == *apple-darwin ]] || { printf 'macOS builds must use an Apple Darwin target: %s\n' "$target" >&2; exit 1; }
fi
printf 'Building installer for BlobUI %s channel at Dev+%s (%s)\n' "$build_channel" "$buildCommit" "$target"

blobui_save_environment BUILD_INSTALLER_ENV PATH CARGO_HOME RUSTUP_HOME TMPDIR CARGO_TARGET_DIR RUSTFLAGS CARGO_ENCODED_RUSTFLAGS
trap 'blobui_restore_environment BUILD_INSTALLER_ENV PATH CARGO_HOME RUSTUP_HOME TMPDIR CARGO_TARGET_DIR RUSTFLAGS CARGO_ENCODED_RUSTFLAGS' EXIT
source "$script_dir/Rust-Toolchain.sh"
export CARGO_TARGET_DIR="$workspaceRoot/installer/target"
if [[ $platform == windows ]]; then
    export RUSTFLAGS='-C target-feature=+crt-static'
fi
unset CARGO_ENCODED_RUSTFLAGS
cargo_args=(build --locked --release --quiet --target "$target" --manifest-path "$manifestPath")
if ((development)); then cargo_args+=(--features development); fi
cargo "${cargo_args[@]}"

distributionDirectory="$workspaceRoot/dist"
if [[ $platform == windows ]]; then
    targetName=blobui-installer.exe
    if ((development)) || [[ $build_channel == dev ]]; then targetName=blobui-installer-dev.exe; fi
else
    targetName="blobui-installer-macos-${target%%-*}"
    if ((development)) || [[ $build_channel == dev ]]; then targetName="blobui-installer-dev-macos-${target%%-*}"; fi
fi
sourceExecutable="$CARGO_TARGET_DIR/$target/release/$installer_exe"
destinationExecutable="$distributionDirectory/$targetName"
assert_workspace_build_path "$destinationExecutable" >/dev/null
[[ -f $sourceExecutable ]] || { printf 'Cargo did not create the installer executable: %s\n' "$sourceExecutable" >&2; exit 1; }
mkdir -p "$distributionDirectory"
cp -f -- "$sourceExecutable" "$destinationExecutable"
chmod +x "$destinationExecutable" 2>/dev/null || true
printf 'Native installer built: %s\n' "$destinationExecutable"

if ((package_release)); then
    packageRoot=$(mktemp -d "$distributionDirectory/.blobui-package.XXXXXX")
    if [[ $platform == windows ]]; then
        tempArchive="$distributionDirectory/.blobui-windows-$$.zip"
        packagePath="$distributionDirectory/blobui-windows.zip"
    else
        tempArchive="$distributionDirectory/.blobui-macos-$$.zip"
        packagePath="$distributionDirectory/blobui-macos-${target%%-*}.zip"
    fi
    [[ ! -L $packagePath ]] || { printf 'Refusing to replace a symbolic link: %s\n' "$packagePath" >&2; exit 1; }
    cleanup_package() { rm -rf -- "$packageRoot"; rm -f -- "$tempArchive"; }
    trap 'cleanup_package; blobui_restore_environment BUILD_INSTALLER_ENV PATH CARGO_HOME RUSTUP_HOME TMPDIR CARGO_TARGET_DIR RUSTFLAGS CARGO_ENCODED_RUSTFLAGS' EXIT
    for required in "$workspaceRoot/Dev" "$workspaceRoot/assets"; do
        [[ -d $required ]] || { printf 'Release package source folder is missing: %s\n' "$required" >&2; exit 1; }
        if find "$required" -type l -print -quit | grep -q .; then
            printf 'Refusing to package symbolic links under %s\n' "$required" >&2
            exit 1
        fi
    done
    mkdir -p "$packageRoot/Dev" "$packageRoot/assets" "$packageRoot/settings-app/dist" "$packageRoot/bin"
    copy_tree() {
        local src=$1 dst=$2 item name
        if [[ -d $src ]]; then
            mkdir -p "$dst"
            while IFS= read -r -d '' item; do
                name=${item##*/}
                [[ ${name,,} == .blobui* ]] && continue
                [[ ! -L $item ]] || { printf 'Refusing to package a symbolic link: %s\n' "$item" >&2; return 1; }
                copy_tree "$item" "$dst/$name"
            done < <(find "$src" -mindepth 1 -maxdepth 1 -print0)
        else
            cp -p -- "$src" "$dst"
        fi
    }
    copy_tree "$workspaceRoot/Dev" "$packageRoot/Dev"
    copy_tree "$workspaceRoot/assets" "$packageRoot/assets"
    cp -f -- "$changelogSource" "$packageRoot/changelogs.md"
    cp -f -- "$imageManifest" "$packageRoot/md-images.yaml"
    cp -f -- "$workspaceRoot/settings-app/dist/$settings_exe" "$packageRoot/$settings_package_path"
    if [[ $platform == macos ]]; then
        sidecar="$workspaceRoot/settings-app/bin/blob-ui-$target"
        [[ -f $sidecar ]] || { printf 'Build the macOS MCP sidecar before packaging: %s
' "$sidecar" >&2; exit 1; }
        cp -f -- "$sidecar" "$packageRoot/$mcp_package_path"
    else
        cp -f -- "$workspaceRoot/settings-app/dist/$settings_exe" "$packageRoot/$mcp_package_path"
    fi
    chmod +x "$packageRoot/$settings_package_path" "$packageRoot/$mcp_package_path" 2>/dev/null || true
    python3 - "$releaseVersion" "$packageRoot/blobui-release.json" <<'PY'
import json
import pathlib
import sys
pathlib.Path(sys.argv[2]).write_text(json.dumps({"formatVersion": 1, "version": sys.argv[1]}, separators=(",", ":")) + "\n", encoding="utf-8")
PY
    if [[ $platform == windows ]]; then
        windowsPackageRoot=$(winepath -w "$packageRoot")
        WINEDEBUG=-all wine "$destinationExecutable" --no-pause --validate-package "$windowsPackageRoot"
    else
        "$destinationExecutable" --no-pause --validate-package "$packageRoot"
    fi
    (cd "$packageRoot" && zip -q -r -X "$tempArchive" .)
    mv -f -- "$tempArchive" "$packagePath"
    printf 'Native installer release package created: %s\n' "$packagePath"
fi
