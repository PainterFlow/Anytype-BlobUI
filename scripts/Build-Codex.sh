#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
workspaceRoot=$(cd -- "$script_dir/.." && pwd -P)
source "$script_dir/Workspace-Build-Paths.sh"

if (($#)); then
    printf 'Unknown Build-Codex argument: %s\n' "$1" >&2
    exit 2
fi

for tool in node zip; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        printf 'Cannot package Anyblob. Install Node.js and zip, then retry. Missing command: %s\n' "$tool" >&2
        exit 127
    fi
done

plugin="$workspaceRoot/codex-plugin/src"
archive="$workspaceRoot/codex-plugin/dist/anyblob.zip"
assert_workspace_build_path "$archive" >/dev/null
node "$workspaceRoot/codex-plugin/tests/skills.cjs" "$plugin"
node "$workspaceRoot/codex-plugin/tests/validate.cjs" "$plugin"
mkdir -p -- "$(dirname -- "$archive")"

temporary="${archive%.zip}-$$.zip"
trap 'rm -f -- "$temporary"' EXIT
(cd "$plugin" && zip -q -r -X "$temporary" .)
mv -f -- "$temporary" "$archive"
printf 'Packaged Anyblob at %s\n' "$archive"
