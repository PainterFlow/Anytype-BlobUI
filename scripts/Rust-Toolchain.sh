#!/usr/bin/env bash

if ! command -v cargo >/dev/null 2>&1; then
    toolchain_root="${workspaceRoot:?workspaceRoot must be set}/.test-run/toolchain"
    case "$(uname -s 2>/dev/null)-$(uname -m 2>/dev/null)" in
        Darwin-arm64) host_triple=aarch64-apple-darwin ;;
        Darwin-x86_64) host_triple=x86_64-apple-darwin ;;
        Linux-aarch64|Linux-arm64) host_triple=aarch64-unknown-linux-gnu ;;
        *) host_triple=x86_64-unknown-linux-gnu ;;
    esac
    rust_root="$toolchain_root/rustup/toolchains/stable-$host_triple"
    rust_bin="$rust_root/bin"
    if [[ ! -x $rust_bin/cargo ]]; then
        printf '%s\n' 'Cargo was not found on PATH or in the workspace Unix toolchain. Install Rust or add its cargo bin folder to PATH.' >&2
        return 1 2>/dev/null || exit 1
    fi
    export CARGO_HOME="$toolchain_root/cargo"
    export RUSTUP_HOME="$toolchain_root/rustup"
    export TMPDIR="$toolchain_root/temp"
    mkdir -p "$TMPDIR"
    export PATH="$rust_bin:$PATH"
    printf '%s\n' 'Using the workspace Unix Rust toolchain.'
fi
