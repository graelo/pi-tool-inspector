# Changelog

## [Unreleased]

- Display long, simple Bash commands with readable line continuations while preserving the original arguments, including ANSI-C quoted strings.

- Configure tools that use compact native views in formatted mode with `excludedTools`. Plain mode still exposes their arguments.

## [0.1.0]

- Format and syntax-highlight direct tool arguments and codemode scripts.
- Keep Pi's compact `read`, `edit`, and `grep` views, and show the destination in the `write` header.
- Inspect nested codemode calls from live events and Pi's saved session records.
- Add a plain view, an inspector-only theme picker, and 16-color Solarized presets.
