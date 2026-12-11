import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before, test } from "node:test";
import { formatBashCommand, initializeBashFormatter } from "../src/shell-format.js";
import { diagnosticPipeline, licenseLookup } from "./fixtures/bash-formatting.js";

before(initializeBashFormatter);

function assertPreserved(command: string): string {
  const formatted = formatBashCommand(command);
  assert.notEqual(formatted, command);
  assert.equal(formatted.replace(/\\\n(?: {2}){0,2}/g, ""), command);
  assert.equal(spawnSync("bash", ["-n"], { input: formatted }).status, 0);
  return formatted;
}

test("formats semicolon-separated commands, pipelines, and quoted variables", () => {
  const command = 'p="$HOME/.dotai/pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent"; rg -n --glob \'!*.map\' \'totalFromProvider|sumUsage|addUsage\' "$p/dist/extensions/codemode" | head -30; rg -n --glob \'!*.map\' \'executeTool:|parentToolCallId|nested tool depth\' "$p/dist/core/agent-session.js" "$p/dist/core/extensions" | head -30; npm view @earendil-works/pi-coding-agent@1.7.0 engines --json; ls -la "$HOME/.config/pi/agent/git/github.com/graelo/pi-model-discovery"';
  const formatted = assertPreserved(command);
  assert.match(formatted, /; \\\nrg/);
  assert.match(formatted, /\\\n  \| head/);
  assert.match(formatted, /; \\\nnpm/);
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

test("formatted redirects, short-circuiting, and pipeline status match Bash behavior", () => {
  const command = 'false && printf x 2>/dev/null | wc -c; printf \'%s\\n\' \'é|not a pipe\' 2>&1 | tr a-z A-Z; printf \'right=%s\\n\' "${PIPESTATUS[1]}"';
  const run = (input: string) => {
    const { status, stdout, stderr } = spawnSync("bash", ["-c", input], { encoding: "utf8" });
    return { status, stdout, stderr };
  };
  assert.deepEqual(run(assertPreserved(command)), run(command));
});

test("recognizes quoted simple variable names without touching quoted text", () => {
  for (const quoted of ['"$HOME/path"', '"$p/file"', '"$_private123/$OTHER"', "'$HOME | ;'", String.raw`$'a\'b;|\\c'`]) {
    const command = `printf '%s' ${quoted} ${"word ".repeat(18)}end`;
    assert.ok(assertPreserved(command).includes(quoted), quoted);
  }
});

test("format real commands without splitting protected Bash text", () => {
  const suffix = " word".repeat(20);
  for (const value of ['"$(printf value)"', '"${HOME:-fallback}"', '"$?"', '"$1"',
    '"`printf value`"', String.raw`"escaped \" quote"`, '$HOME', 'foo\\ bar', 'foo>file', '2> file']) {
    const source = `echo ${value}${suffix}`;
    assert.ok(assertPreserved(source).includes(value), value);
  }
  assert.match(assertPreserved('printf a|cat;printf b&&printf c||printf d'), /\\\n  \|cat;\\\nprintf b\\\n  &&printf c\\\n  \|\|printf d/);
  assert.match(formatBashCommand('echo foo |& cat'), /\\\n  \|& cat/);
});

test("ambiguous, malformed, or line-sensitive layout falls back unchanged", () => {
  const suffix = " word".repeat(20);
  const cases = [
    '"unterminated', "$'unterminated\\'", 'foo &&& bar', 'foo ;; bar', 'foo # comment',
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
  for (const value of ['"$BASH_LINENO"', '"$BASH_COMMAND"', '"$((LINENO+1))"', '"${arr[LINENO+1]}"']) {
    const source = `printf '%s' ${value}${suffix}`;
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
  assert.equal(formatted.replace(/\\\n(?: {2}){0,2}/g, ""), command);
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
