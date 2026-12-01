import assert from "node:assert/strict";
import { test } from "node:test";
import { createGrepToolDefinition, createReadToolDefinition, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { formatArguments, formatCall } from "../src/format.js";
import { syntaxColors, syntaxHighlight, type Colorize } from "../src/highlight.js";
import { InspectorView, withInspectorCall } from "../src/render.js";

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
  assert.match(lines.join(""), /END_MARKER/);
  assert.doesNotMatch(lines.join(""), /\.\.\.|…/);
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
