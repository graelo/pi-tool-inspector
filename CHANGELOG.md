# Changelog

## [Unreleased]

## [0.5.1] - 2026-12-15

### Changed

- Bump @earendil-works/pi-coding-agent and pi-tui dev dependencies to ^1.10.0, resolving critical cross-spawn and high minimatch audit findings in the dev environment.

## [0.5.0] - 2026-12-13

### Changed

- Display supported top-level Bash `for` loops with indented bodies and replace command-separating semicolons with line breaks. Unsupported and source-sensitive inputs retain the visual-wrap fallback; tool arguments and plain mode remain unchanged.

## [0.4.0] - 2026-12-11

### Changed

- Use a WASM Bash parser to show pipeline stages and chained commands on separate lines in direct and nested codemode calls, including commands with redirects, globs, and braced expansions. When shell continuations aren't safe, long lines get indented visual wraps. Other languages and plain mode are unchanged.

## [0.3.1] - 2026-12-01

### Fixed

- Show the exit code and a short final diagnostic for failed nested Bash calls when Pi provides structured output, instead of mistaking the start of combined command output for the error.

## [0.3.0] - 2026-12-01

### Added

- Format long, simple Bash pipelines and semicolon-separated commands, including simple quoted variables. Display-only continuations adapt to terminal width in direct and nested calls. Compound commands, line-sensitive expansions such as `$LINENO`, and multiline input are left unchanged.

## [0.2.0] - 2026-12-01

### Added

- Configure tools that use compact native views in formatted mode with `excludedTools`. Plain mode still exposes their arguments.
- Display long, simple Bash commands with readable line continuations while preserving the original arguments, including ANSI-C quoted strings.

## [0.1.0]

- Format and syntax-highlight direct tool arguments and codemode scripts.
- Keep Pi's compact `read`, `edit`, and `grep` views, and show the destination in the `write` header.
- Inspect nested codemode calls from live events and Pi's saved session records.
- Add a plain view, an inspector-only theme picker, and 16-color Solarized presets.
