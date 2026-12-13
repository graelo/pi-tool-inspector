# pi-tool-inspector

A display-only Pi extension for inspecting tool arguments. It highlights complex
calls and leaves Pi's compact rendering in place where it's already readable.

- **Direct calls:** `read`, `edit`, and `grep` keep their native Pi views by
  default, including inline read ranges. Other calls show their arguments in
  order: shell commands, codemode JavaScript, and write content are highlighted
  as source, and other values use highlighted JSON. `write` shows its path in
  the header above the content. Supported Bash command chains and top-level
  `for` loops get structural line breaks and indentation; pipelines and long
  argument lists wrap where possible. Command-separating semicolons may be
  displayed as newlines. The layout targets 80 columns or the narrower viewport.
  A `\` indicates a shell continuation; an indented `↳` indicates a visual
  wrap. Unsupported or incomplete syntax, parse-sensitive builtins, and commands
  using `$LINENO` fall back to visual wrapping. Existing line breaks are
  preserved. Formatted output is a display representation, not a guarantee of
  equivalent execution in every shell environment; plain mode shows the
  original arguments.
- **Codemode:** the script and the calls it actually made are shown separately.
  Nested arguments and status are matched by call ID, including parallel
  calls. Captured Bash commands use the same layout as direct Bash calls;
  the codemode JavaScript and other languages are only highlighted. Pi still
  renders script output and its usual output controls.
- **Native results:** existing tool result renderers stay in place, including
  diffs and images. Pi's edit diff is still visible in plain view.

![Pi Tool Inspector showing a codemode script and its nested write call, with the file content highlighted as Python](docs/images/codemode.png)

Requires Pi 1.7+ and Node.js 24+.

## Installation

Once the package is published to npm:

```sh
pi install npm:@graelo/pi-tool-inspector
```

To try it from a checkout instead, run `npm ci`, then:

```sh
pi -e ./src/index.ts
```

`/tool-inspector` toggles between formatted and plain arguments for the current
session. You can also use `/tool-inspector formatted` or `/tool-inspector plain`.
Plain mode shows all available arguments as unhighlighted, indented JSON,
including for `read`, `edit`, and `grep`. Line breaks and control characters
are escaped within strings.

## Syntax theme

`/tool-inspector theme` opens a picker. You can also specify a theme directly:

```text
/tool-inspector theme solarized-light
```

- **`pi`** (default) inherits the active Pi theme.
- **`solarized-dark`** and **`solarized-light`** use only classic 16-color ANSI
  foreground codes (`30–37`, `90–97`). They use your terminal's actual palette
  slots, without RGB or extended 256-color escapes, even on a truecolor terminal.
  Configure your terminal's base palette for Solarized first. The presets change
  inspector foregrounds only, not Pi's backgrounds or native result renderers.
- Any registered **Pi theme name** can also supply the inspector's colors without
  changing Pi's active theme.

To persist the choice, use an optional `config.json` resolved by
[`@graelo/pi-ext-config`](https://github.com/graelo/pi-ext-config):

```json
{
  "theme": "solarized-light"
}
```

Save it at `<agent-dir>/extensions/pi-tool-inspector/config.json` globally, or
at `<repo-root>/.pi/extensions/pi-tool-inspector/config.json` in a trusted
project. A readable trusted project config takes precedence. Run `/reload`
after editing it. The picker only changes the current session.

## Excluding tools

The same optional config can exclude tools from inspector formatting:

```json
{
  "theme": "pi",
  "excludedTools": ["read", "edit", "grep", "todo_read", "todo_edit", "todo_write", "my_tool"]
}
```

By default the list contains `read`, `edit`, and `grep`. Specify exact,
case-sensitive tool names; the configured array
**replaces** the defaults, so include those names to keep them excluded. Use
`[]` to format all tools.

In formatted mode, direct excluded calls use their native renderer, or a compact
name-only header if they have no call renderer. Nested excluded calls retain
their status row without expanding arguments. Plain mode shows all available
arguments, including for excluded tools. Excluding `codemode` also restores its
native result view in formatted mode. No tool execution or saved data is changed.

## Scope and limits

The extension doesn't register or run tools, change model context, or write
captured arguments to disk. It keeps live codemode arguments in memory for
review and uses Pi's own bounded nested-call record for resumed history. If Pi
only retained a preview, the inspector labels it as a preview. Control
characters are escaped in the display rather than emitted to the terminal.
Large payloads are shown in full without tokenization.

Pi also uses call renderers for HTML presentation. The inspector does not
supply its live nested-call cache to that export.

## Development

```sh
npm run check
npm test
npm pack --dry-run
```

To inspect a reproducible transcript without calling a model or executing the
tools, run `node test/fixtures/make-replay.mjs <new-session.jsonl>`, then open
it with `pi --offline -e ./src/index.ts --session <new-session.jsonl>`.

Bash analysis uses a shipped Tree-sitter WASM grammar; users do not need a
native compiler or a shell formatter. See the [Bash formatting plan](docs/bash-formatting-plan.md)
for the design and `bash scripts/update-bash-grammar.sh` to refresh the pinned
grammar artifact.
