#!/usr/bin/env bash
set -euo pipefail

# Copy the published WASM build, never install the grammar's native bindings.
version=0.25.1
sha256=8292919c88a0f7d3fb31d0cd0253ca5a9531bc1ede82b0537f2c63dd8abe6a7a
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/inspector-bash-grammar.XXXXXX")
trap 'rm -rf "$work"' EXIT
npm pack "tree-sitter-bash@$version" --registry=https://registry.npmjs.org --ignore-scripts --pack-destination "$work" --silent
tar -xf "$work/tree-sitter-bash-$version.tgz" -C "$work" package/tree-sitter-bash.wasm package/LICENSE
node --input-type=module - "$work/package/tree-sitter-bash.wasm" "$sha256" <<'JS'
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const actual = createHash('sha256').update(readFileSync(process.argv[2])).digest('hex');
if (actual !== process.argv[3]) throw new Error(`Unexpected Bash grammar checksum: ${actual}`);
JS
mkdir -p "$root/src/vendor"
cp "$work/package/tree-sitter-bash.wasm" "$root/src/vendor/tree-sitter-bash.wasm"
cp "$work/package/LICENSE" "$root/src/vendor/tree-sitter-bash.LICENSE"
