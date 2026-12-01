import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { formatBashCommand } from "../src/shell-format.js";

function assertPreserved(command: string): string {
  const formatted = formatBashCommand(command);
  assert.notEqual(formatted, command);
  assert.equal(formatted.replace(/\\\n {2}(?: {2})?/g, ""), command);
  assert.equal(spawnSync("bash", ["-n"], { input: formatted }).status, 0);
  return formatted;
}

test("formats semicolon-separated commands, pipelines, and quoted variables", () => {
  const command = 'p="$HOME/.dotai/pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent"; rg -n --glob \'!*.map\' \'totalFromProvider|sumUsage|addUsage\' "$p/dist/extensions/codemode" | head -30; rg -n --glob \'!*.map\' \'executeTool:|parentToolCallId|nested tool depth\' "$p/dist/core/agent-session.js" "$p/dist/core/extensions" | head -30; npm view @earendil-works/pi-coding-agent@1.7.0 engines --json; ls -la "$HOME/.config/pi/agent/git/code.bosr.cc/bosr/pi-model-discovery"';
  const formatted = assertPreserved(command);
  assert.match(formatted, /; \\\n    rg/);
  assert.match(formatted, /\\\n  \| head/);
  assert.match(formatted, /; \\\n    npm/);
  for (const quoted of ['"$HOME/.dotai/pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent"', "'totalFromProvider|sumUsage|addUsage'", '"$p/dist/extensions/codemode"']) {
    assert.ok(formatted.includes(quoted));
  }
});

test("formatted pipelines and assignments have the same Bash behavior", () => {
  const command = `p='alpha beta'; printf '%s\\n' "$p" 'literal ; | && $HOME' | tr a-z A-Z; printf '%s\\n' "$HOME/$p" 'more text to make this command longer than eighty characters' && printf '%s\\n' done`;
  const formatted = assertPreserved(command);
  const original = spawnSync("bash", ["-c", command], { encoding: "utf8" });
  const display = spawnSync("bash", ["-c", formatted], { encoding: "utf8" });
  assert.equal(original.status, 0);
  assert.deepEqual([display.status, display.stdout, display.stderr], [original.status, original.stdout, original.stderr]);
});

test("recognizes quoted simple variable names without touching quoted text", () => {
  for (const quoted of ['"$HOME/path"', '"$p/file"', '"$_private123/$OTHER"', "'$HOME | ;'", String.raw`$'a\'b;|\\c'`]) {
    const command = `printf '%s' ${quoted} ${"word ".repeat(18)}end`;
    assert.ok(assertPreserved(command).includes(quoted), quoted);
  }
});

test("unsupported expansions, operators and malformed quoting fall back unchanged", () => {
  const suffix = " word".repeat(20);
  const cases = [
    '"$(printf value)"', '"${HOME}"', '"${HOME:-fallback}"', '"$?"', '"$1"', '"$"',
    '"`printf value`"', String.raw`"escaped \" quote"`, '"unterminated', "$'unterminated\\'",
    '$HOME', 'foo\\ bar', 'foo || bar', 'foo |& bar', 'foo &&& bar', 'foo ;; bar',
    'foo;bar', 'foo|bar', 'foo&&bar', 'foo > file', 'foo # comment', 'foo $(echo x)',
    'foo ; | bar', 'foo | ; bar', 'foo && ; bar',
  ];
  for (const value of cases) {
    const command = `echo ${value}${suffix}`;
    assert.equal(formatBashCommand(command), command, value);
  }
  for (const command of [`echo foo\necho${suffix}`, `echo\tfoo${suffix}`, `echo foo\r${suffix}`]) {
    assert.equal(formatBashCommand(command), command);
  }
});

test("does not insert physical lines around source-sensitive variable expansions", () => {
  const suffix = " word".repeat(20);
  const command = `:; printf '%s\\n' "$LINENO"; :${suffix}`;
  const formatted = formatBashCommand(command, { width: 60, indent: 4 });
  assert.equal(formatted, command);
  assert.equal(spawnSync("bash", ["-c", formatted], { encoding: "utf8" }).stdout, "1\n");
  for (const name of ["BASH_LINENO", "BASH_COMMAND"]) {
    const source = `printf '%s' "$${name}"${suffix}`;
    assert.equal(formatBashCommand(source), source);
  }
  assertPreserved(`printf '%s' '$LINENO' "$LINENO_SUFFIX"${suffix}`);
});

test("compound commands fall back even after a separator, but keyword arguments still wrap", () => {
  const text = "long argument ".repeat(7).trimEnd();
  for (const command of [
    `if true; then printf '%s' '${text}'; fi`,
    `:; for i in '${text}'; do printf '%s' "$i"; done`,
    `true && while false; do printf '%s' '${text}'; done`,
    `: | time printf '%s' '${text}'`,
  ]) {
    assert.equal(spawnSync("bash", ["-n"], { input: command }).status, 0);
    assert.equal(formatBashCommand(command), command);
  }
  assertPreserved(`printf '%s' if then fi for do done '${text}'`);
});

test("keeps operators with neighboring words even at a narrow width", () => {
  const command = `echo alpha ; printf '%s' 'a b c d e f g h' | cat && printf '%s' last`;
  const formatted = formatBashCommand(command, { width: 20, indent: 4 });
  assert.notEqual(formatted, command);
  assert.equal(formatted.replace(/\\\n {2}(?: {2})?/g, ""), command);
  assert.match(formatted, /alpha ; \\\n/);
  assert.match(formatted, /\\\n  \| cat/);
  assert.match(formatted, /\\\n  && printf/);
});

test("quoted operators are not parsed as command separators", () => {
  const command = `printf '%s' 'first ; second | third && fourth' "literal ; | &&" ${"argument ".repeat(12)}done`;
  const formatted = assertPreserved(command);
  assert.ok(formatted.includes("'first ; second | third && fourth'"));
  assert.ok(formatted.includes('"literal ; | &&"'));
  assert.doesNotMatch(formatted, /\\\n  (?:\||&&)/);
});
