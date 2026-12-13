# Bash formatting with Tree-sitter

## Follow-up: structural command layout

The formatter also recognizes top-level `for ...; do ...; done` loops and
renders command-separating semicolons as physical newlines. Loop bodies are
indented without adding blank-line groups. Nested or redirected loops, other
unsupported compound syntax, parse-sensitive builtins, and source-sensitive
inputs fall back to visual wrapping. The transformed layout is for display;
plain mode and tool execution retain the original arguments.

## Goal

Keep short, simple Bash commands inline. Give pipelines and chains a structured layout even on wide terminals. If explicit Bash continuations are unsafe, use indented display wraps instead of an unformatted wall of text. Never change tool arguments, execution, or plain mode.

**Scope:** only the `command` field of the `bash` tool, in direct calls and captured codemode calls. Codemode JavaScript, Python and TypeScript in `write` content, PowerShell, and other tool arguments retain their current highlighting and layout.

## Implementation

1. **Ship a WASM parser.** Pin the `web-tree-sitter` runtime and include the upstream `tree-sitter-bash` WASM artifact and its license. Refresh the pinned, checksum-verified artifact with `bash scripts/update-bash-grammar.sh`. Initialize once outside rendering. If it is unavailable, the inspector must still work without explicit continuations. Test the packed artifact without native build scripts or external executables.
2. **Find safe breakpoints, not execution structure.** Replace the handwritten lexer with a Tree-sitter pass over the original source. Find separators and argument boundaries without splitting literals, expansions, redirects, comments, or heredocs. Don't use AST nesting to infer operator precedence. Preserve word spelling and order. Leave complex or incomplete syntax, original physical lines, and line-sensitive expansions out of synthetic continuation insertion. Bound parse work and cache source-derived breakpoints, not width-specific layout.
3. **Share layout between direct and codemode Bash.** Keep `formatArguments()` as the common entry point; the two renderers provide their own width and indentation. Show pipeline stages and chained commands on separate lines, then fit arguments to 80 columns or the narrower viewport. Preserve existing line breaks. When structure is uncertain or an indivisible span exceeds the viewport, hang the wrap and mark it with a dim gutter indicator, not a misleading `\`. Saved codemode previews remain previews.
4. **Verify and document.** Use both reported commands as fixtures in direct and nested renders at multiple widths. Cover streaming input, Unicode, heredocs, `$LINENO`, parser load failure, and oversized arguments. Check that plain mode exposes the original arguments exactly. Validate synthetic continuations with `bash -n` and harmless behavior tests; never execute the reported commands.
