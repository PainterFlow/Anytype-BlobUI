#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
workspaceRoot=$(cd -- "$script_dir/.." && pwd -P)
project="$workspaceRoot/settings-app"
mcp_project="$workspaceRoot/mcp-server"
target=${TAURI_ENV_TARGET_TRIPLE:-$(rustc -vV | sed -n 's/^host: //p')}
[[ $target == *apple-darwin ]] || { printf 'Prepare-MacOS-Bundle requires an Apple Darwin target: %s\n' "$target" >&2; exit 1; }
export CARGO_TARGET_DIR="$mcp_project/target"
cargo build --locked --release --quiet --target "$target" --manifest-path "$mcp_project/Cargo.toml"
main_binary="$CARGO_TARGET_DIR/$target/release/blobui-mcp"
[[ -f $main_binary ]] || { printf 'The compiled MCP executable is missing: %s\n' "$main_binary" >&2; exit 1; }
mkdir -p "$project/bin"
sidecar="$project/bin/blob-ui-$target"
cp -f -- "$main_binary" "$sidecar"
chmod 755 "$sidecar"
printf 'Prepared Anyblob MCP sidecar: %s\n' "$sidecar"
