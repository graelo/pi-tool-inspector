import assert from "node:assert/strict";
import { before, test } from "node:test";
import { spawnSync } from "node:child_process";
import { createGrepToolDefinition, createReadToolDefinition, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { formatArguments, formatCall } from "../src/format.js";
import { syntaxColors, syntaxHighlight, type Colorize } from "../src/highlight.js";
import { InspectorView, withInspectorCall } from "../src/render.js";
import { formatBashCommand, initializeBashFormatter } from "../src/shell-format.js";
import { diagnosticPipeline, licenseLookup } from "./fixtures/bash-formatting.js";
import { ghosttyLoop, gitLoop, simpleChain } from "./fixtures/bash-loops.js";

before(initializeBashFormatter);

const plain: Colorize = (_token, value) => value;
const theme = {
  fg: plain,
  bold: (value: string) => value,
  getColorMode: () => "256color",
} as unknown as Theme;

function context(): Parameters<NonNullable<ReturnType<typeof withInspectorCall>["renderCall"]>>[2] {
  return {
    args: {}, argsComplete: true, cwd: process.cwd(), durationMs: undefined,
    executionStarted: false, expanded: false, invalidate() {}, isError: false, isPartial: false,
    keyText: () => "", keyHint: () => "", lastComponent: undefined, outputPad: 1,
    showImages: false, state: {}, toolCallId: "test-call",
  };
}

test("bash is shown as source, with every field, including a long heredoc", () => {
  const command = `cat <<'EOF'\n  a < b && c > d\n${"word ".repeat(150)}final\nEOF\n`;
  const args = Object.freeze({ command, timeout: 0 });
  const display = formatArguments("bash", args, "formatted", plain);
  assert.equal(display, `command:\n${command.split("\n").map((line) => `  ${line}`).join("\n")}\ntimeout: 0`);
  assert.deepEqual(JSON.parse(formatArguments("bash", args, "plain", plain)), args);
});

test("long simple bash commands use display-only continuations with leading operators", () => {
  const command = 'git status --short --branch && git add -- CHANGELOG.md README.md src/codemode.ts src/config.ts src/index.ts src/render.ts test/codemode.test.ts test/config.test.ts && git commit -m "feat: configure tool formatting exclusions" && git log -1 --format=\'%h %s\'';
  const formatted = formatBashCommand(command);
  assert.match(formatted, /\\\n  && git add/);
  assert.match(formatted, /\\\n  && git commit/);
  assert.match(formatted, /\\\n    /);
  assert.equal(formatted.replace(/\\\n {2}(?: {2})?/g, ""), command);
  assert.equal(spawnSync("bash", ["-n"], { input: formatted }).status, 0);
  const args = Object.freeze({ command, timeout: 60 });
  const display = formatArguments("bash", args, "formatted", syntaxColors(theme, "solarized-light"));
  assert.match(stripTerminalSequences(display), /\\\n    && git add/);
  assert.match(display, /\x1b\[3[0-7]m/);
  assert.deepEqual(JSON.parse(formatArguments("bash", args, "plain", plain)), args);
  assert.equal(args.command, command);
});

test("bash continuations preserve ANSI-C strings and escaped characters inside quotes", () => {
  const quoted = String.raw`$'### Added\n\n- It\'s a quoted \\ path and && more'`;
  const command = `printf '%s\\n' --alpha --beta --gamma --delta --epsilon --zeta --eta --theta --iota --changelog ${quoted} --checks-json '["npm","test"]'`;
  const formatted = formatBashCommand(command);
  assert.notEqual(formatted, command);
  assert.ok(formatted.includes(quoted));
  assert.equal(formatted.replace(/\\\n {2}(?: {2})?/g, ""), command);
  const originalResult = spawnSync("bash", ["-c", command], { encoding: "utf8" });
  const formattedResult = spawnSync("bash", ["-c", formatted], { encoding: "utf8" });
  assert.equal(originalResult.status, 0);
  assert.equal(formattedResult.status, 0);
  assert.equal(formattedResult.stdout, originalResult.stdout);
  const args = { command };
  assert.deepEqual(JSON.parse(formatArguments("bash", args, "plain", plain)), args);
  assert.ok(formatArguments("bash", args, "formatted", plain).includes(quoted));
});

test("bash continuations avoid complex or ambiguous shell syntax", () => {
  const suffix = " x".repeat(45);
  const cases = [
    `echo foo # comment && echo${suffix}`,
    `cat <<'EOF'\nhello && world\nEOF\n${suffix}`,
    `echo "unterminated${suffix}`,
    `echo $'unterminated\\'${suffix}`,
    `if true; then echo${suffix}; fi`,
  ];
  for (const command of cases) assert.equal(formatBashCommand(command), command);
  assert.equal(formatBashCommand("echo short"), "echo short");
  assert.equal(formatBashCommand("echo short && echo done"), "echo short \\\n  && echo done");
});

test("formatted write lifts the path into the header and still highlights content by file type", () => {
  const args = { content: "def fibonacci():\n    pass", path: "fibonacci.py" };
  const syntax = syntaxColors(theme, "solarized-light");
  const rendered = formatCall("write", args, "formatted", theme, syntax);
  assert.equal(stripTerminalSequences(rendered), "write fibonacci.py\n  content:\n    def fibonacci():\n        pass");
  assert.match(rendered, /\x1b\[32mdef/);
  assert.equal(formatCall("write", args, "plain", theme, plain),
    'write\n  {\n    "content": "def fibonacci():\\n    pass",\n    "path": "fibonacci.py"\n  }');
});

test("formatted write quotes a legacy path when needed and keeps a path-only call on one line", () => {
  assert.equal(formatCall("write", { file_path: "two words\nfile.txt" }, "formatted", theme, plain),
    'write "two words\\nfile.txt"');
});

test("structured MCP arguments are not guessed to be code", () => {
  const args = { code: "line 1\nline 2", options: { nested: ["雪", null, false] }, "": "value" };
  const display = formatArguments("mcp__test__search", args, "formatted", plain);
  assert.match(display, /code: "line 1\\nline 2"/);
  assert.match(display, /options:\n  \{\n    "nested": \[/);
  assert.match(display, /"": "value"/);
  assert.deepEqual(JSON.parse(formatArguments("test", args, "plain", plain)), args);
});

test("syntax rendering reconstructs source containing entities and neutralizes terminal controls", () => {
  const source = `const obj = { a: '<span> & \"', b: '&lt;' };\n// 👋\n`;
  const syntax = syntaxColors(theme, "solarized-dark");
  const colored = syntaxHighlight(source, "javascript", syntax);
  assert.equal(stripTerminalSequences(colored), source);
  assert.match(colored, /\x1b\[32mconst/);
  assert.match(colored, /\x1b\[36m/);
  const codes = [...colored.matchAll(/\x1b\[([^m]+)m/g)].map((match) => match[1]);
  assert.ok(codes.length > 1 && codes.every((code) => /^(?:3[0-79]|9[0-7])$/.test(code)));
  assert.doesNotMatch(colored, /\x1b\[38;[25];/);
  assert.equal(syntax("text", "hi"), "\x1b[96mhi\x1b[39m");
  assert.equal(syntaxColors(theme, "solarized-light")("text", "hi"), "\x1b[92mhi\x1b[39m");
  const truecolor = { ...theme, getColorMode: () => "truecolor" } as Theme;
  assert.equal(syntaxColors(truecolor, "solarized-dark")("syntaxComment", "hi"), "\x1b[94mhi\x1b[39m");
  assert.equal(syntaxHighlight("printf '\x1b[2J'\t\r", "bash", plain), "printf '\\u001b[2J'\\t\\r");
});

test("large payloads skip the grammar but keep all source text", () => {
  const source = "x".repeat(70 * 1024) + "\nfinal";
  assert.equal(syntaxHighlight(source, "javascript", plain), source);
});

test("long formatted lines fit a narrow terminal without ellipses", () => {
  const args = { command: `printf '%s' '${"界".repeat(50)} END_MARKER'` };
  const row = withInspectorCall("bash", undefined, new InspectorView()).renderCall!(args, theme, context());
  const lines = row.render(16);
  assert.ok(lines.length > 6);
  assert.ok(lines.every((line) => visibleWidth(line) <= 16));
  assert.equal((lines.join("").match(/界/g) ?? []).length, 50);
  assert.match(lines.join(""), /↳/);
  assert.match(lines.map((line) => line.replace(/^\s*↳ /, "").trim()).join(""), /END_MARKER/);
  assert.doesNotMatch(lines.join(""), /\.\.\.|…/);
});

test("Bash continuations stay attached to their text as the terminal resizes", () => {
  const word = "x".repeat(71);
  const args = Object.freeze({ command: `echo ${word} | cat` });
  const view = new InspectorView();
  view.theme = "solarized-light";
  const render = withInspectorCall("bash", undefined, view).renderCall!;
  const ctx = context();
  const row = render(args, theme, ctx);
  const lines = (width: number) => row.render(width).map((line) => stripTerminalSequences(line).trim());
  assert.deepEqual(lines(100).slice(2), [`echo ${word} \\`, "| cat"]);
  assert.deepEqual(lines(80).slice(2), ["echo \\", `${word} \\`, "| cat"]);
  assert.deepEqual(lines(100).slice(2), [`echo ${word} \\`, "| cat"]);
  view.view = "plain";
  assert.equal(render(args, theme, { ...ctx, lastComponent: row }), row);
  assert.deepEqual(JSON.parse(lines(140).slice(1).join("\n")), args);
});

test("Bash layout reserves renderer padding and measures wide characters in cells", () => {
  const word = "界".repeat(33);
  const args = { command: `echo ${word} | cat` };
  const row = withInspectorCall("bash", { renderShell: "self" }, new InspectorView())
    .renderCall!(args, theme, { ...context(), outputPad: 2 });
  const raw = row.render(80);
  assert.ok(raw.every((line) => visibleWidth(line) <= 80));
  assert.deepEqual(raw.slice(2).map((line) => stripTerminalSequences(line).trim()), ["echo \\", `${word} \\`, "| cat"]);
});

test("soft wrapping of an indivisible Bash word never orphans a synthetic backslash", () => {
  const render = withInspectorCall("bash", undefined, new InspectorView()).renderCall!;
  const args = { command: `echo ${"x".repeat(80)} | cat` };
  for (const width of [16, 80, 160]) {
    const lines = render(args, theme, context()).render(width).map((line) => stripTerminalSequences(line).trim());
    assert.ok(lines.every((line) => !/^(?:↳\s*)?\\$/.test(line)));
    assert.ok(lines.slice(2).every(Boolean));
    assert.equal((lines.join("").match(/x/g) ?? []).length, 80);
    assert.match(lines.join(" "), /\| cat/);
    assert.match(lines.join(" "), /↳/);
  }
});

test("reported Bash commands get structural continuations in direct rows at multiple widths", () => {
  const view = new InspectorView();
  view.theme = "solarized-light";
  const render = withInspectorCall("bash", undefined, view).renderCall!;
  for (const [command, stage] of [[diagnosticPipeline, "| head -40"], [licenseLookup, "| head -5"]]) {
    const args = Object.freeze({ command });
    const row = render(args, theme, context());
    for (const width of [60, 80, 160]) {
      const lines = row.render(width);
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
      const content = lines.slice(2).map((line) => stripTerminalSequences(line).trim());
      assert.ok(content[0].endsWith("\\"));
      assert.ok(content.some((line) => line.startsWith(stage)));
      assert.ok(content.some((line) => line.includes("2>&1")));
    }
    assert.deepEqual(JSON.parse(formatArguments("bash", args, "plain", plain)), args);
  }
});

test("reported loops and semicolon chains render structurally without changing plain arguments", () => {
  const render = withInspectorCall("bash", undefined, new InspectorView()).renderCall!;
  for (const command of [ghosttyLoop, gitLoop, simpleChain]) {
    const args = Object.freeze({ command, timeout: 8 });
    const row = render(args, theme, context());
    for (const width of [60, 80, 160]) {
      const lines = row.render(width);
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
      const contents = lines.map((line) => stripTerminalSequences(line).trim());
      if (command !== simpleChain) {
        assert.ok(contents.includes("done"));
        assert.ok(contents.some((line) => line.startsWith("for ")));
      } else {
        assert.ok(contents.includes("which node"));
        assert.ok(contents.includes("node --version"));
      }
    }
    assert.deepEqual(JSON.parse(formatArguments("bash", args, "plain", plain)), args);
  }
});

test("streaming Bash and line-sensitive commands get visual, not shell, continuations", () => {
  const render = withInspectorCall("bash", undefined, new InspectorView()).renderCall!;
  const ctx = context();
  const command = 'printf "%s" ' + "argument ".repeat(12) + "| cat";
  const pending = render({ command }, theme, { ...ctx, argsComplete: false, isPartial: true });
  const lines = pending.render(160).map((line) => line.trimEnd());
  assert.match(lines.join("\n"), /arguments streaming/);
  assert.ok(lines.some((line) => line.includes("↳")));
  assert.ok(lines.every((line) => !line.endsWith("\\")));
  const ready = render({ command }, theme, { ...ctx, lastComponent: pending });
  assert.match(ready.render(160).join("\n"), /\\ *\n +\| cat/);
  const sensitive = render({ command: command.replace('"%s"', '"$LINENO"') }, theme, ctx).render(60);
  assert.match(sensitive.join("\n"), /↳/);
  assert.ok(sensitive.every((line) => !line.trimEnd().endsWith("\\")));
});

test("only Bash uses structural and visual argument formatting", () => {
  const code = "word ".repeat(30) + "end";
  for (const [tool, args] of [
    ["write", { path: "test.py", content: code }], ["write", { path: "test.ts", content: code }],
    ["codemode", { code }], ["powershell", { command: code }],
  ] as const) {
    const original = formatArguments(tool, args, "formatted", plain);
    assert.equal(formatArguments(tool, args, "formatted", plain, { width: 20, indent: 2 }), original);
    assert.match(original, /\n +word word word/);
    assert.doesNotMatch(original, /↳|\\\n/);
  }
});

test("settled replay rows don't claim their arguments are still streaming", () => {
  const render = withInspectorCall("bash", undefined, new InspectorView()).renderCall!;
  const args = { command: "echo saved" };
  const ctx = { ...context(), argsComplete: false };
  assert.doesNotMatch(render(args, theme, ctx).render(60).join("\n"), /arguments streaming/);
  assert.match(render(args, theme, { ...ctx, isPartial: true }).render(60).join("\n"), /arguments streaming/);
});

test("read and grep use native one-line calls, with full arguments available in plain view", () => {
  const ctx = context();
  const cases = [
    {
      name: "read",
      native: createReadToolDefinition(ctx.cwd),
      args: { path: "CHANGELOG.md", offset: 4, limit: 3 },
      header: "read CHANGELOG.md:4-6",
      rawField: /"offset": 4/,
    },
    {
      name: "grep",
      native: createGrepToolDefinition(ctx.cwd),
      args: { pattern: "TODO", path: "src", glob: "*.ts", limit: 5 },
      header: "grep /TODO/ in src (*.ts) limit 5",
      rawField: /"glob": "\*\.ts"/,
    },
  ];
  for (const { name, native, args, header, rawField } of cases) {
    const view = new InspectorView();
    // Pi erases the definition's schema type when it passes renderers to the resolver.
    const render = withInspectorCall(name, native as unknown as ToolRenderers, view).renderCall!;
    const row = render(args, theme, ctx);
    const lines = () => row.render(80).map((line) => stripTerminalSequences(line).trimEnd());
    assert.deepEqual(lines(), [header]);
    view.view = "plain";
    render(args, theme, { ...ctx, lastComponent: row });
    assert.match(row.render(80).join("\n"), rawField);
    view.view = "formatted";
    render(args, theme, { ...ctx, lastComponent: row });
    assert.deepEqual(lines(), [header]);
  }
});

test("configured exclusions switch between compact fallback and full plain arguments", () => {
  const view = new InspectorView();
  view.excludedTools.add("todo_write");
  const render = withInspectorCall("todo_write", undefined, view).renderCall!;
  const args = { todos: [{ content: "test marker" }] };
  const ctx = context();
  const row = render(args, theme, ctx);
  assert.deepEqual(row.render(80).map((line) => line.trimEnd()), ["todo_write"]);
  view.view = "plain";
  render(args, theme, { ...ctx, lastComponent: row });
  assert.match(row.render(80).join("\n"), /test marker/);
  view.view = "formatted";
  render(args, theme, { ...ctx, lastComponent: row });
  assert.deepEqual(row.render(80).map((line) => line.trimEnd()), ["todo_write"]);
});

test("native calls keep their own lastComponent and state across inspector redraws", () => {
  const ctx = context();
  const view = new InspectorView();
  const nativeCall = { render: () => ["native edit diff"], invalidate() {} };
  const nativeResult = () => ({ render: () => ["native result"], invalidate() {} });
  let first = true;
  const inspector = withInspectorCall("edit", {
    renderCall(_args, _theme, { state, lastComponent }) {
      assert.equal(lastComponent, first ? undefined : nativeCall);
      assert.equal(state, ctx.state);
      first = false;
      return nativeCall;
    },
    renderResult: nativeResult,
  }, view);
  const args = { path: "test.txt", edits: [{ oldText: "old", newText: "new" }] };
  const row = inspector.renderCall!(args, theme, ctx);
  assert.deepEqual(row.render(60), ["native edit diff"]);
  assert.equal(inspector.renderResult, nativeResult);
  view.view = "plain";
  assert.equal(inspector.renderCall!(args, theme, { ...ctx, lastComponent: row }), row);
  assert.match(row.render(60).join("\n"), /"newText": "new"/);
  assert.match(row.render(60).join("\n"), /native edit diff/);
});
