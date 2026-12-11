// Reproductions of the two reported display issues. These commands are data,
// never executed by tests.
export const diagnosticPipeline = String.raw`timeout 300 cargo deny --locked check 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -E "^(error|warning|advisories)|ID: RUSTSEC|Solution:|announc|-{5,}" | head -40; echo "EXIT=` + '${PIPESTATUS[0]}"';

export const licenseLookup = 'cd /workspace/rust/gcode-language-server && grep -rn "license" ~/.cargo/registry/src/*/toml_edit-*/Cargo.toml 2>/dev/null | head -3; echo "=== licenses present in vendored deps of the lock ==="; find ~/.cargo/registry/src -maxdepth 2 -name Cargo.toml 2>/dev/null | head -1; echo "--- fallback: use deny to print license info ---"; timeout 300 cargo deny --locked license text -a 2>&1 | head -5';
