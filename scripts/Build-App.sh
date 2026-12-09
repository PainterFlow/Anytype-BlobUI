#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
workspaceRoot=$(cd -- "$script_dir/.." && pwd -P)
source "$script_dir/Restore-ProcessEnvironment.sh"
source "$script_dir/Workspace-Build-Paths.sh"

start_app=0
close_app=0
onboarding=0
background=0
anyblob=0
requested_target=${BLOBUI_BUILD_TARGET:-}
while (($#)); do
    case "$1" in
        -s|--start) start_app=1 ;;
        -c|--close) close_app=1 ;;
        -n|--onboarding) onboarding=1 ;;
        -b|--background|--silent) background=1 ;;
        -anyblob|--anyblob) anyblob=1 ;;
        --target)
            shift
            (($#)) || { printf '%s\n' 'Missing value for --target.' >&2; exit 2; }
            requested_target=$1
            ;;
        --target=*) requested_target=${1#--target=} ;;
        -h|--help) printf 'Usage: %s [-s] [-c] [-n|--onboarding] [-b|--silent] [--anyblob] [--target TRIPLE]\n' "$0"; exit 0 ;;
        *) printf 'Unknown Build-App argument: %s\n' "$1" >&2; exit 2 ;;
    esac
    shift
done

projectDirectory="$workspaceRoot/settings-app"
manifestPath="$projectDirectory/Cargo.toml"
[[ -f $manifestPath ]] || { printf 'The BlobUI Settings Rust project was not found: %s\n' "$manifestPath" >&2; exit 1; }
command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || { printf '%s\n' 'Node.js and npm are required to build the Settings frontend.' >&2; exit 1; }
command -v cargo >/dev/null 2>&1 || { printf '%s\n' 'Cargo is required to build BlobUI Settings.' >&2; exit 1; }
command -v rustc >/dev/null 2>&1 || { printf '%s\n' 'rustc is required to identify the Settings build target.' >&2; exit 1; }
target=${requested_target:-$(rustc -vV | sed -n 's/^host: //p')}
[[ -n $target ]] || { printf '%s\n' 'Could not identify the Rust build target.' >&2; exit 1; }
if ((anyblob)) && [[ $target != *apple-darwin && $target != *windows* && $target != *linux* ]]; then
    printf 'The --anyblob build does not know the MCP launcher for Rust target: %s\n' "$target" >&2
    exit 1
fi
buildCommit=$(git -C "$workspaceRoot" rev-parse --short HEAD)
printf 'Building blobui-app Dev+%s for %s\n' "$buildCommit" "$target"

if ((close_app)) && [[ ${BLOBUI_BUILD_ONLY:-0} != 1 ]]; then
    closed=0
    while read -r pid; do
        [[ -n $pid ]] || continue
        if [[ -e /proc/$pid/exe ]]; then
            instance_path=$(readlink -f "/proc/$pid/exe" 2>/dev/null || true)
        else
            instance_path=$(ps -p "$pid" -o comm= 2>/dev/null | sed 's/^ *//;s/ *$//' || true)
        fi
        if [[ -z $instance_path ]]; then
            printf 'Skipped Settings process %s because its executable path could not be verified.\n' "$pid"
        elif [[ $instance_path == "$workspaceRoot"/* ]]; then
            kill -TERM "$pid"
            closed=$((closed + 1))
        else
            printf 'Skipped Settings process %s outside this workspace.\n' "$pid"
        fi
    done < <(pgrep -x blobui-settings 2>/dev/null || true)
    if ((closed > 0)); then printf 'Closed %s existing workspace BlobUI Settings instance(s).\n' "$closed"; fi
fi

npm_cache="$workspaceRoot/.test-run/npm-cache"
mkdir -p "$npm_cache"
(
    cd "$projectDirectory"
    npm ci --prefer-offline --no-audit --no-fund --cache "$npm_cache"
    npm run build
)

blobui_save_environment BUILD_APP_ENV PATH CARGO_HOME RUSTUP_HOME TMPDIR CARGO_TARGET_DIR RUSTFLAGS CARGO_ENCODED_RUSTFLAGS
trap 'blobui_restore_environment BUILD_APP_ENV PATH CARGO_HOME RUSTUP_HOME TMPDIR CARGO_TARGET_DIR RUSTFLAGS CARGO_ENCODED_RUSTFLAGS' EXIT
source "$script_dir/Rust-Toolchain.sh"
export CARGO_TARGET_DIR="$projectDirectory/target"
if [[ $target == *apple-darwin ]]; then
    TAURI_ENV_TARGET_TRIPLE="$target" sh "$script_dir/Prepare-MacOS-Bundle.sh"
fi
cargo_args=(build --locked --release --quiet --target "$target" --manifest-path "$manifestPath")
if ((anyblob)) && [[ $target == *linux* ]]; then
    cargo_args+=(--features headless-cli --bins)
fi
cargo "${cargo_args[@]}"

case "$target" in
    *windows*) executable_name=blobui-settings.exe ;;
    *) executable_name=blobui-settings ;;
esac
releaseExecutable="$CARGO_TARGET_DIR/$target/release/$executable_name"
[[ -f $releaseExecutable ]] || { printf 'Cargo did not create the Settings executable: %s\n' "$releaseExecutable" >&2; exit 1; }
frontendOutputDirectory="$projectDirectory/frontend-dist"
distributionDirectory="$projectDirectory/dist"
distributionExecutable="$distributionDirectory/$executable_name"
markdownDirectory="$projectDirectory/markdowns"
assert_workspace_build_path "$distributionDirectory" >/dev/null
assert_workspace_build_path "$distributionExecutable" >/dev/null
mkdir -p "$distributionDirectory"
[[ -f $markdownDirectory/dev-guide.md && -f $frontendOutputDirectory/dev-guide.md ]] || { printf '%s\n' 'The Settings frontend did not bundle settings-app/markdowns/dev-guide.md.' >&2; exit 1; }

docsPath="$distributionDirectory/docs"
if [[ -e $docsPath || -L $docsPath ]]; then
    assert_workspace_build_path "$docsPath" >/dev/null
    [[ ! -L $docsPath ]] || { printf 'The obsolete Settings documentation folder is a symbolic link: %s\n' "$docsPath" >&2; exit 1; }
    rm -rf "$docsPath"
fi
cp -f "$frontendOutputDirectory/dev-guide.md" "$distributionDirectory/dev-guide.md"
[[ -f $markdownDirectory/anyblob-guide.md && -f $frontendOutputDirectory/anyblob-guide.md ]] || { printf '%s\n' 'The Settings frontend did not bundle settings-app/markdowns/anyblob-guide.md.' >&2; exit 1; }
assert_workspace_build_path "$frontendOutputDirectory/anyblob-guide.md" >/dev/null
assert_workspace_build_path "$distributionDirectory/anyblob-guide.md" >/dev/null
cp -f "$frontendOutputDirectory/anyblob-guide.md" "$distributionDirectory/anyblob-guide.md"
[[ -f $markdownDirectory/kanban-calc-guide.md && -f $frontendOutputDirectory/kanban-calc-guide.md ]] || { printf '%s\n' 'The Settings frontend did not bundle settings-app/markdowns/kanban-calc-guide.md.' >&2; exit 1; }
assert_workspace_build_path "$frontendOutputDirectory/kanban-calc-guide.md" >/dev/null
assert_workspace_build_path "$distributionDirectory/kanban-calc-guide.md" >/dev/null
cp -f "$frontendOutputDirectory/kanban-calc-guide.md" "$distributionDirectory/kanban-calc-guide.md"
for releaseNotesFile in changelogs.md md-images.yaml; do
    source_file="$markdownDirectory/$releaseNotesFile"
    [[ -f $source_file ]] || { printf 'The Settings app build is missing its release notes file: %s\n' "$source_file" >&2; exit 1; }
    assert_workspace_build_path "$frontendOutputDirectory/$releaseNotesFile" >/dev/null
    assert_workspace_build_path "$distributionDirectory/$releaseNotesFile" >/dev/null
    cp -f "$source_file" "$frontendOutputDirectory/$releaseNotesFile"
    cp -f "$source_file" "$distributionDirectory/$releaseNotesFile"
done
for directory in "$frontendOutputDirectory" "$distributionDirectory"; do
    legacy="$directory/Changelogs.yaml"
    if [[ -e $legacy || -L $legacy ]]; then
        assert_workspace_build_path "$legacy" >/dev/null
        [[ ! -L $legacy && ! -d $legacy ]] || { printf 'Refusing unsafe legacy image manifest: %s\n' "$legacy" >&2; exit 1; }
        rm -f "$legacy"
    fi
done
cp -f "$releaseExecutable" "$distributionExecutable"
chmod +x "$distributionExecutable"
printf 'BlobUI Settings was built at %s\n' "$distributionExecutable"

copy_anyblob_launcher() {
    local source=$1 destination=$2 platform=$3
    assert_workspace_build_path "$source" >/dev/null
    assert_workspace_build_path "$destination" >/dev/null
    [[ -f $source ]] || { printf 'The Anyblob %s launcher build is missing: %s\n' "$platform" "$source" >&2; return 1; }
    [[ ! -d $destination ]] || { printf 'The Anyblob %s launcher path is a directory: %s\n' "$platform" "$destination" >&2; return 1; }
    mkdir -p -- "$(dirname -- "$destination")"
    if ! cp -f -- "$source" "$destination"; then
        printf 'The Anyblob development package requires a fresh %s launcher, but the existing launcher could not be replaced at %s. The newly built executable is available at %s. After the process using the launcher exits, rerun this script with --anyblob.\n' "$platform" "$destination" "$source" >&2
        return 1
    fi
    chmod 755 "$destination"
    if ! cmp -s "$source" "$destination"; then
        printf 'The Anyblob development package requires a fresh %s launcher, but %s does not match the newly built executable.\n' "$platform" "$destination" >&2
        return 1
    fi
    printf 'Staged the fresh Anyblob %s launcher at %s\n' "$platform" "$destination"
}

if ((anyblob)); then
    case "$target" in
        *windows*)
            copy_anyblob_launcher "$distributionExecutable" "$distributionDirectory/bin/blob-ui.exe" Windows
            ;;
        *linux*)
            copy_anyblob_launcher "$CARGO_TARGET_DIR/$target/release/blob-ui" "$distributionDirectory/headless-cli/blob-ui" Linux
            ;;
        *apple-darwin*)
            sidecarSource="$workspaceRoot/mcp-server/target/$target/release/blobui-mcp"
            sidecar="$projectDirectory/bin/blob-ui-$target"
            assert_workspace_build_path "$sidecarSource" >/dev/null
            assert_workspace_build_path "$sidecar" >/dev/null
            [[ -f $sidecarSource && -f $sidecar ]] || { printf 'The macOS Anyblob MCP sidecar build is incomplete: %s\n' "$sidecar" >&2; exit 1; }
            if ! cmp -s "$sidecarSource" "$sidecar"; then
                printf 'The Anyblob development package requires a fresh macOS launcher, but %s does not match the newly built MCP sidecar.\n' "$sidecar" >&2
                exit 1
            fi
            printf 'Using the fresh Anyblob macOS MCP sidecar at %s\n' "$sidecar"
            ;;
    esac
    "$script_dir/Build-Codex.sh"
    printf 'Anyblob development package is ready at %s. The flag did not install Anyblob, register a marketplace, or write Codex cache or settings.\n' "$workspaceRoot/codex-plugin/dist/anyblob.zip"
fi

write_request_marker() {
    local path=$1
    assert_workspace_build_path "$path" >/dev/null
    [[ ! -L $path && ! -d $path ]] || { printf 'Refusing unsafe Settings request marker: %s\n' "$path" >&2; return 1; }
    [[ -e $path ]] || : > "$path"
}
if ((background && !start_app)); then
    write_request_marker "$distributionDirectory/.blobui-background-next"
    printf '%s\n' 'The next BlobUI Settings launch will start in the background.'
fi
if ((onboarding && !start_app)); then
    write_request_marker "$distributionDirectory/.blobui-onboarding-next"
    printf '%s\n' 'The next BlobUI Settings launch will open onboarding.'
fi

if ((start_app)) && [[ ${BLOBUI_BUILD_ONLY:-0} != 1 ]]; then
    app_args=()
    if ((onboarding)); then app_args+=(--onboarding); fi
    if ((background)); then app_args+=(--background); fi
    host_target=$(rustc -vV | sed -n 's/^host: //p')
    if [[ $target == "$host_target" ]]; then
        if [[ $executable_name == *.exe ]]; then
            command -v wine >/dev/null 2>&1 || { printf '%s\n' 'Wine is required to launch a Windows build from this Unix host.' >&2; exit 1; }
            launch=(wine "$distributionExecutable")
        else
            launch=("$distributionExecutable")
        fi
    elif [[ $target == *windows* ]]; then
        command -v wine >/dev/null 2>&1 || { printf '%s\n' 'Wine is required to launch a Windows build from this Unix host.' >&2; exit 1; }
        launch=(wine "$distributionExecutable")
    else
        printf 'Cannot launch a cross-compiled target from this host: %s\n' "$target" >&2
        exit 1
    fi
    nohup "${launch[@]}" "${app_args[@]}" >/dev/null 2>&1 </dev/null &
fi
