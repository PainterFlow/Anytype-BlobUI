#!/usr/bin/env bash

blobui_normalize_path() {
    local input=$1 part normalized=""
    local -a parts=()
    IFS=/ read -r -a parts <<< "$input"
    for part in "${parts[@]}"; do
        case "$part" in
            ""|.) ;;
            ..)
                if [[ -z $normalized || $normalized == "/" ]]; then
                    printf 'Build path escapes its root: %s\n' "$input" >&2
                    return 1
                fi
                normalized=${normalized%/*}
                [[ -n $normalized ]] || normalized=/
                ;;
            *)
                if [[ $normalized == / ]]; then
                    normalized="/$part"
                else
                    normalized="$normalized/$part"
                fi
                ;;
        esac
    done
    [[ -n $normalized ]] || normalized=/
    printf '%s\n' "$normalized"
}

assert_workspace_build_path() {
    local requested=$1 root=${workspaceRoot:?workspaceRoot must be set}
    local root_real requested_path full_path relative part cursor
    root_real=$(cd -- "$root" 2>/dev/null && pwd -P) || return
    if [[ $requested = /* ]]; then requested_path=$requested; else requested_path="$root/$requested"; fi
    full_path=$(blobui_normalize_path "$requested_path") || return
    if [[ $full_path != "$root_real"/* ]]; then
        printf 'Build output must stay inside the workspace: %s\n' "$full_path" >&2
        return 1
    fi
    if [[ -L $root ]]; then
        printf 'Build output cannot use a symbolic link workspace: %s\n' "$root" >&2
        return 1
    fi
    relative=${requested_path#"$root"/}
    cursor=$root
    IFS=/ read -r -a parts <<< "$relative"
    for part in "${parts[@]}"; do
        [[ -n $part && $part != . ]] || continue
        cursor="$cursor/$part"
        if [[ -L $cursor ]]; then
            printf 'Build output cannot use a symbolic link: %s\n' "$cursor" >&2
            return 1
        fi
    done
    printf '%s\n' "$full_path"
}
